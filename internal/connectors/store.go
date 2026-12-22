package connectors

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"harbor/internal/model"
)

var (
	ErrNotFound     = errors.New("connector not found")
	ErrInvalidInput = errors.New("invalid connector input")
	ErrConflict     = errors.New("connector conflict")
)

const (
	maxInboxItems  = 200
	maxOutboxItems = 200
)

var slugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

type PushResolution struct {
	Item model.ConnectorOutboxItem
	Err  error
}

type snapshot struct {
	Hooks  []model.ConnectorHook       `json:"hooks"`
	Inbox  []model.ConnectorInboxItem  `json:"inbox"`
	Outbox []model.ConnectorOutboxItem `json:"outbox"`
}

// Manager persists registered external hooks, inbound items, and outbound push requests.
type Manager struct {
	mu       sync.Mutex
	path     string
	snap     snapshot
	waiterMu sync.Mutex
	waiters  map[string]chan PushResolution
}

// NewManager loads persisted connectors from dataDir (or uses memory if dataDir is empty).
func NewManager(dataDir string) (*Manager, error) {
	p := ""
	if strings.TrimSpace(dataDir) != "" {
		p = filepath.Join(dataDir, "connectors.json")
	}
	m := &Manager{
		path:    p,
		waiters: make(map[string]chan PushResolution),
		snap: snapshot{
			Hooks:  []model.ConnectorHook{},
			Inbox:  []model.ConnectorInboxItem{},
			Outbox: []model.ConnectorOutboxItem{},
		},
	}
	if p != "" {
		if err := m.load(); err != nil {
			return nil, err
		}
	}
	if m.snap.Hooks == nil {
		m.snap.Hooks = []model.ConnectorHook{}
	}
	if m.snap.Inbox == nil {
		m.snap.Inbox = []model.ConnectorInboxItem{}
	}
	if m.snap.Outbox == nil {
		m.snap.Outbox = []model.ConnectorOutboxItem{}
	}
	return m, nil
}

func (m *Manager) load() error {
	raw, err := os.ReadFile(m.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if len(raw) == 0 {
		return nil
	}
	var loaded snapshot
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return err
	}
	m.snap = loaded
	return nil
}

func (m *Manager) saveLocked() error {
	if m.path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(m.path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(m.snap, "", "  ")
	if err != nil {
		return err
	}
	tmp := m.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, m.path)
}

func newID(prefix string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return fmt.Sprintf("%s-%x", prefix, b)
}

func newToken() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func maskToken(tok string) string {
	t := strings.TrimSpace(tok)
	if len(t) <= 8 {
		return "****"
	}
	return t[:4] + "..." + t[len(t)-4:]
}

func sanitizeHookPublic(h model.ConnectorHook) model.ConnectorHook {
	out := h
	out.TokenPreview = maskToken(h.Token)
	out.Token = ""
	out.AutoDispatchMatch = slices.Clone(h.AutoDispatchMatch)
	out.SecretKeys = slices.Clone(h.SecretKeys)
	return out
}

func normalizeStringList(items []string) []string {
	out := make([]string, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for _, raw := range items {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func validateMode(mode string) (string, error) {
	clean := strings.ToLower(strings.TrimSpace(mode))
	if clean == "" {
		return "inbox", nil
	}
	if clean != "inbox" && clean != "dispatch" {
		return "", fmt.Errorf("%w: defaultMode must be inbox or dispatch", ErrInvalidInput)
	}
	return clean, nil
}

func validateOutbound(t, target string) (string, string, error) {
	cleanType := strings.ToLower(strings.TrimSpace(t))
	if cleanType == "" {
		cleanType = "none"
	}
	cleanTarget := strings.TrimSpace(target)
	switch cleanType {
	case "none":
		return "none", "", nil
	case "cli":
		if cleanTarget == "" {
			return "", "", fmt.Errorf("%w: CLI command is required", ErrInvalidInput)
		}
		return "cli", cleanTarget, nil
	case "http":
		if !strings.HasPrefix(cleanTarget, "http://") && !strings.HasPrefix(cleanTarget, "https://") {
			return "", "", fmt.Errorf("%w: outbound URL must start with http:// or https://", ErrInvalidInput)
		}
		return "http", cleanTarget, nil
	default:
		return "", "", fmt.Errorf("%w: invalid outboundType %q", ErrInvalidInput, t)
	}
}

func (m *Manager) ListHooks() []model.ConnectorHook {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]model.ConnectorHook, 0, len(m.snap.Hooks))
	for _, h := range m.snap.Hooks {
		out = append(out, sanitizeHookPublic(h))
	}
	return out
}

func (m *Manager) GetHook(id string) (model.ConnectorHook, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	cleanID := strings.ToLower(strings.TrimSpace(id))
	for _, h := range m.snap.Hooks {
		if h.ID == cleanID {
			cp := h
			cp.TokenPreview = maskToken(h.Token)
			cp.AutoDispatchMatch = slices.Clone(h.AutoDispatchMatch)
			cp.SecretKeys = slices.Clone(h.SecretKeys)
			return cp, true
		}
	}
	return model.ConnectorHook{}, false
}

func (m *Manager) CreateHook(in model.CreateConnectorInput) (model.ConnectorHook, error) {
	cleanID := strings.ToLower(strings.TrimSpace(in.ID))
	if !slugRe.MatchString(cleanID) {
		return model.ConnectorHook{}, fmt.Errorf("%w: hook id must match ^[a-z0-9][a-z0-9_-]{0,31}$", ErrInvalidInput)
	}
	if cleanID == "inbox" || cleanID == "outbox" || cleanID == "inbound" || cleanID == "hooks" {
		return model.ConnectorHook{}, fmt.Errorf("%w: %q is a reserved hook id", ErrInvalidInput, cleanID)
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = cleanID
	}
	mode, err := validateMode(in.DefaultMode)
	if err != nil {
		return model.ConnectorHook{}, err
	}
	outType, outTarget, err := validateOutbound(in.OutboundType, in.OutboundTarget)
	if err != nil {
		return model.ConnectorHook{}, err
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	requireApproval := true
	if in.RequireApproval != nil {
		requireApproval = *in.RequireApproval
	}
	hook := model.ConnectorHook{
		ID:                cleanID,
		Name:              name,
		Enabled:           enabled,
		DefaultCwd:        strings.TrimSpace(in.DefaultCwd),
		DefaultMode:       mode,
		AutoDispatchMatch: normalizeStringList(in.AutoDispatchMatch),
		Token:             newToken(),
		OutboundType:      outType,
		OutboundTarget:    outTarget,
		SecretKeys:        normalizeStringList(in.SecretKeys),
		RequireApproval:   requireApproval,
		CreatedAt:         time.Now().UTC().Format(time.RFC3339),
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	for _, existing := range m.snap.Hooks {
		if existing.ID == cleanID {
			return model.ConnectorHook{}, fmt.Errorf("%w: hook %q already exists", ErrConflict, cleanID)
		}
	}
	m.snap.Hooks = append(m.snap.Hooks, hook)
	if err := m.saveLocked(); err != nil {
		m.snap.Hooks = m.snap.Hooks[:len(m.snap.Hooks)-1]
		return model.ConnectorHook{}, err
	}
	hook.TokenPreview = maskToken(hook.Token)
	hook.AutoDispatchMatch = slices.Clone(hook.AutoDispatchMatch)
	hook.SecretKeys = slices.Clone(hook.SecretKeys)
	return hook, nil
}

func (m *Manager) UpdateHook(id string, in model.UpdateConnectorInput) (model.ConnectorHook, error) {
	cleanID := strings.ToLower(strings.TrimSpace(id))
	m.mu.Lock()
	defer m.mu.Unlock()

	idx := -1
	for i := range m.snap.Hooks {
		if m.snap.Hooks[i].ID == cleanID {
			idx = i
			break
		}
	}
	if idx == -1 {
		return model.ConnectorHook{}, ErrNotFound
	}
	prev := m.snap.Hooks[idx]
	next := prev
	if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
		next.Name = strings.TrimSpace(*in.Name)
	}
	if in.Enabled != nil {
		next.Enabled = *in.Enabled
	}
	if in.DefaultCwd != nil {
		next.DefaultCwd = strings.TrimSpace(*in.DefaultCwd)
	}
	if in.DefaultMode != nil {
		mode, err := validateMode(*in.DefaultMode)
		if err != nil {
			return model.ConnectorHook{}, err
		}
		next.DefaultMode = mode
	}
	if in.AutoDispatchMatch != nil {
		next.AutoDispatchMatch = normalizeStringList(*in.AutoDispatchMatch)
	}
	if in.OutboundType != nil || in.OutboundTarget != nil {
		t := next.OutboundType
		target := next.OutboundTarget
		if in.OutboundType != nil {
			t = *in.OutboundType
		}
		if in.OutboundTarget != nil {
			target = *in.OutboundTarget
		}
		outType, outTarget, err := validateOutbound(t, target)
		if err != nil {
			return model.ConnectorHook{}, err
		}
		next.OutboundType = outType
		next.OutboundTarget = outTarget
	}
	if in.SecretKeys != nil {
		next.SecretKeys = normalizeStringList(*in.SecretKeys)
	}
	if in.RequireApproval != nil {
		next.RequireApproval = *in.RequireApproval
	}

	m.snap.Hooks[idx] = next
	if err := m.saveLocked(); err != nil {
		m.snap.Hooks[idx] = prev
		return model.ConnectorHook{}, err
	}
	return sanitizeHookPublic(next), nil
}

// DeleteHook removes a hook, fails any still-pending outbox pushes for it, and
// wakes blocked waiters immediately.
func (m *Manager) DeleteHook(id string) ([]model.ConnectorOutboxItem, error) {
	cleanID := strings.ToLower(strings.TrimSpace(id))
	m.mu.Lock()
	hookIdx := -1
	for i := range m.snap.Hooks {
		if m.snap.Hooks[i].ID == cleanID {
			hookIdx = i
			break
		}
	}
	if hookIdx == -1 {
		m.mu.Unlock()
		return nil, ErrNotFound
	}

	prevHooks := slices.Clone(m.snap.Hooks)
	prevOutbox := slices.Clone(m.snap.Outbox)
	m.snap.Hooks = append(m.snap.Hooks[:hookIdx], m.snap.Hooks[hookIdx+1:]...)

	now := time.Now().UTC().Format(time.RFC3339)
	var cancelled []model.ConnectorOutboxItem
	for i := range m.snap.Outbox {
		if m.snap.Outbox[i].HookID == cleanID && m.snap.Outbox[i].Status == "pending" {
			m.snap.Outbox[i].Status = "failed"
			m.snap.Outbox[i].Error = "Connector hook was deleted"
			m.snap.Outbox[i].ResolvedAt = now
			cancelled = append(cancelled, cloneOutboxItem(m.snap.Outbox[i]))
		}
	}
	if err := m.saveLocked(); err != nil {
		m.snap.Hooks = prevHooks
		m.snap.Outbox = prevOutbox
		m.mu.Unlock()
		return nil, err
	}
	m.mu.Unlock()

	for _, item := range cancelled {
		m.ResolveWaiter(item.ID, PushResolution{
			Item: item,
			Err:  errors.New(item.Error),
		})
	}
	return cancelled, nil
}

func (m *Manager) RotateToken(id string) (model.ConnectorHook, error) {
	cleanID := strings.ToLower(strings.TrimSpace(id))
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.snap.Hooks {
		if m.snap.Hooks[i].ID == cleanID {
			prev := m.snap.Hooks[i]
			m.snap.Hooks[i].Token = newToken()
			if err := m.saveLocked(); err != nil {
				m.snap.Hooks[i] = prev
				return model.ConnectorHook{}, err
			}
			cp := m.snap.Hooks[i]
			cp.TokenPreview = maskToken(cp.Token)
			cp.AutoDispatchMatch = slices.Clone(cp.AutoDispatchMatch)
			cp.SecretKeys = slices.Clone(cp.SecretKeys)
			return cp, nil
		}
	}
	return model.ConnectorHook{}, ErrNotFound
}

func (m *Manager) VerifyToken(id, candidate string) bool {
	cand := strings.TrimSpace(candidate)
	if cand == "" {
		return false
	}
	h, ok := m.GetHook(id)
	if !ok || strings.TrimSpace(h.Token) == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(cand), []byte(h.Token)) == 1
}

// ShouldAutoDispatch determines if an inbound payload should immediately dispatch to a session.
func ShouldAutoDispatch(hook model.ConnectorHook, in model.InboundHookInput) bool {
	override := strings.ToLower(strings.TrimSpace(in.Mode))
	if override == "dispatch" {
		return true
	}
	if override == "inbox" {
		return false
	}
	if hook.DefaultMode != "dispatch" {
		return false
	}
	if len(hook.AutoDispatchMatch) == 0 {
		return true
	}
	haystack := strings.ToLower(in.Title + "\n" + in.Sender + "\n" + in.Body)
	for _, needle := range hook.AutoDispatchMatch {
		n := strings.ToLower(strings.TrimSpace(needle))
		if n != "" && strings.Contains(haystack, n) {
			return true
		}
	}
	return false
}
