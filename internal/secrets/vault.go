package secrets

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"harbor/internal/model"
)

const (
	vaultVersion       = 1
	keyringServiceName = "harbor-vault"
	keyringAccountName = "master-key"
	keyringTimeout     = 2 * time.Second
)

var (
	ErrNotFound     = errors.New("secret not found")
	ErrDuplicateKey = errors.New("secret key already exists")
	ErrInvalidInput = errors.New("invalid secret input")
	ErrMCPDenied    = errors.New("mcp access disabled for secret")
)

type encryptedEnvelope struct {
	V          int    `json:"v"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
}

type vaultRecord struct {
	Entry model.SecretEntry `json:"entry"`
	Value string            `json:"value"`
}

type vaultData struct {
	Records []vaultRecord `json:"records"`
}

// Vault stores dev/staging credentials encrypted at rest with AES-256-GCM.
type Vault struct {
	mu         sync.RWMutex
	filePath   string
	keyPath    string
	keyBackend string
	key        []byte
	records    []vaultRecord
}

// NewVault opens or initializes an encrypted secret vault inside dataDir.
// Passing an empty dataDir creates an ephemeral in-memory vault.
func NewVault(dataDir string) (*Vault, error) {
	dir := strings.TrimSpace(dataDir)
	if dir == "" {
		key := make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, fmt.Errorf("generate memory key: %w", err)
		}
		return &Vault{
			keyBackend: "memory",
			key:        key,
			records:    []vaultRecord{},
		}, nil
	}

	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create vault dir: %w", err)
	}

	v := &Vault{
		filePath: filepath.Join(dir, "secrets.enc"),
		keyPath:  filepath.Join(dir, "secrets.key"),
		records:  []vaultRecord{},
	}

	key, backend, err := loadOrCreateMasterKey(v.keyPath)
	if err != nil {
		return nil, err
	}
	v.key = key
	v.keyBackend = backend

	if err := v.loadFromDisk(); err != nil {
		return nil, err
	}
	return v, nil
}

// KeyBackend reports where the 32-byte AES master key lives ("keyring", "keyfile", or "memory").
func (v *Vault) KeyBackend() string {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.keyBackend
}

// NormalizeKey coerces a secret name into uppercase A-Z0-9_ form.
func NormalizeKey(raw string) string {
	var b strings.Builder
	prevUnderscore := false
	for _, r := range strings.ToUpper(strings.TrimSpace(raw)) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevUnderscore = false
		} else if !prevUnderscore && b.Len() > 0 {
			b.WriteByte('_')
			prevUnderscore = true
		}
	}
	return strings.Trim(b.String(), "_")
}

func normalizeEnv(raw string) string {
	env := strings.ToLower(strings.TrimSpace(raw))
	if env == "" {
		return "dev"
	}
	return env
}

// List returns secret metadata without plaintext values.
func (v *Vault) List(envFilter string) []model.SecretEntry {
	filter := strings.ToLower(strings.TrimSpace(envFilter))
	v.mu.RLock()
	defer v.mu.RUnlock()

	out := make([]model.SecretEntry, 0, len(v.records))
	for _, rec := range v.records {
		if filter != "" && filter != "all" && rec.Entry.Env != filter {
			continue
		}
		entry := rec.Entry
		entry.HasValue = rec.Value != ""
		out = append(out, entry)
	}
	return out
}

// Reveal returns the decrypted plaintext secret value for UI reveal/copy.
func (v *Vault) Reveal(id string) (string, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return "", ErrInvalidInput
	}
	v.mu.RLock()
	defer v.mu.RUnlock()
	for _, rec := range v.records {
		if rec.Entry.ID == id {
			return rec.Value, nil
		}
	}
	return "", ErrNotFound
}

// GetByID returns secret metadata and decrypted value for trusted server-side integrations.
func (v *Vault) GetByID(id string) (model.SecretEntry, string, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return model.SecretEntry{}, "", ErrInvalidInput
	}
	v.mu.RLock()
	defer v.mu.RUnlock()
	for _, rec := range v.records {
		if rec.Entry.ID == id {
			entry := rec.Entry
			entry.HasValue = rec.Value != ""
			return entry, rec.Value, nil
		}
	}
	return model.SecretEntry{}, "", ErrNotFound
}

// Create inserts a new secret and persists the encrypted vault.
func (v *Vault) Create(in model.UpsertSecretInput) (model.SecretEntry, error) {
	key := NormalizeKey(in.Key)
	value := strings.TrimSpace(in.Value)
	if key == "" || value == "" {
		return model.SecretEntry{}, fmt.Errorf("%w: key and value are required", ErrInvalidInput)
	}

	allowMCP := true
	if in.AllowMCP != nil {
		allowMCP = *in.AllowMCP
	}
	now := time.Now().UTC().Format(time.RFC3339)

	v.mu.Lock()
	defer v.mu.Unlock()

	for _, rec := range v.records {
		if rec.Entry.Key == key {
			return model.SecretEntry{}, fmt.Errorf("%w: %s", ErrDuplicateKey, key)
		}
	}

	id, err := randomID("sec")
	if err != nil {
		return model.SecretEntry{}, err
	}

	entry := model.SecretEntry{
		ID:          id,
		Key:         key,
		Env:         normalizeEnv(in.Env),
		URL:         strings.TrimSpace(in.URL),
		Username:    strings.TrimSpace(in.Username),
		Description: strings.TrimSpace(in.Description),
		AllowMCP:    allowMCP,
		HasValue:    true,
		UpdatedAt:   now,
	}

	prev := slices.Clone(v.records)
	v.records = append([]vaultRecord{{Entry: entry, Value: value}}, v.records...)
	if err := v.saveLocked(); err != nil {
		v.records = prev
		return model.SecretEntry{}, err
	}
	return entry, nil
}

// Update modifies secret metadata and optionally replaces its plaintext value.
func (v *Vault) Update(id string, in model.UpdateSecretInput) (model.SecretEntry, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return model.SecretEntry{}, ErrInvalidInput
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	idx := -1
	for i := range v.records {
		if v.records[i].Entry.ID == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		return model.SecretEntry{}, ErrNotFound
	}

	rec := v.records[idx]
	if in.Key != nil {
		nextKey := NormalizeKey(*in.Key)
		if nextKey == "" {
			return model.SecretEntry{}, fmt.Errorf("%w: key cannot be empty", ErrInvalidInput)
		}
		for i, other := range v.records {
			if i != idx && other.Entry.Key == nextKey {
				return model.SecretEntry{}, fmt.Errorf("%w: %s", ErrDuplicateKey, nextKey)
			}
		}
		rec.Entry.Key = nextKey
	}
	if in.Env != nil {
		rec.Entry.Env = normalizeEnv(*in.Env)
	}
	if in.URL != nil {
		rec.Entry.URL = strings.TrimSpace(*in.URL)
	}
	if in.Username != nil {
		rec.Entry.Username = strings.TrimSpace(*in.Username)
	}
	if in.Description != nil {
		rec.Entry.Description = strings.TrimSpace(*in.Description)
	}
	if in.AllowMCP != nil {
		rec.Entry.AllowMCP = *in.AllowMCP
	}
	if in.Value != nil {
		trimmed := strings.TrimSpace(*in.Value)
		if trimmed != "" {
			rec.Value = trimmed
		}
	}
	rec.Entry.HasValue = rec.Value != ""
	rec.Entry.UpdatedAt = time.Now().UTC().Format(time.RFC3339)

	prev := v.records[idx]
	v.records[idx] = rec
	if err := v.saveLocked(); err != nil {
		v.records[idx] = prev
		return model.SecretEntry{}, err
	}
	return rec.Entry, nil
}

// Delete removes a secret permanently from the encrypted vault.
func (v *Vault) Delete(id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return ErrInvalidInput
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	idx := -1
	for i := range v.records {
		if v.records[i].Entry.ID == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		return ErrNotFound
	}

	prev := slices.Clone(v.records)
	v.records = append(v.records[:idx], v.records[idx+1:]...)
	if err := v.saveLocked(); err != nil {
		v.records = prev
		return err
	}
	return nil
}

// GetForMCP retrieves a secret's plaintext value for an MCP agent session when AllowMCP is true,
// and updates the audit timestamp and agent label.
func (v *Vault) GetForMCP(key, agentName string) (string, model.SecretEntry, error) {
	norm := NormalizeKey(key)
	if norm == "" {
		return "", model.SecretEntry{}, fmt.Errorf("%w: key is required", ErrInvalidInput)
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	idx := -1
	for i := range v.records {
		if v.records[i].Entry.Key == norm {
			idx = i
			break
		}
	}
	if idx == -1 {
		return "", model.SecretEntry{}, ErrNotFound
	}

	rec := v.records[idx]
	if !rec.Entry.AllowMCP {
		return "", rec.Entry, ErrMCPDenied
	}

	prev := rec
	rec.Entry.LastUsedAt = time.Now().UTC().Format(time.RFC3339)
	rec.Entry.LastUsedBy = strings.TrimSpace(agentName)
	v.records[idx] = rec
	if err := v.saveLocked(); err != nil {
		v.records[idx] = prev
		return "", model.SecretEntry{}, err
	}
	return rec.Value, rec.Entry, nil
}

// ResolveForMCP validates and resolves multiple MCP-enabled secrets for subprocess injection,
// updating audit timestamps atomically only if every requested key is allowed.
func (v *Vault) ResolveForMCP(keys []string, agentName string) (map[string]string, []model.SecretEntry, error) {
	if len(keys) == 0 {
		return nil, nil, fmt.Errorf("%w: secretKeys must contain at least one key", ErrInvalidInput)
	}

	seen := make(map[string]struct{}, len(keys))
	normKeys := make([]string, 0, len(keys))
	for _, raw := range keys {
		norm := NormalizeKey(raw)
		if norm == "" {
			return nil, nil, fmt.Errorf("%w: invalid secret key %q", ErrInvalidInput, raw)
		}
		if _, ok := seen[norm]; ok {
			continue
		}
		seen[norm] = struct{}{}
		normKeys = append(normKeys, norm)
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	byKey := make(map[string]int, len(v.records))
	for i := range v.records {
		byKey[v.records[i].Entry.Key] = i
	}

	indices := make([]int, 0, len(normKeys))
	for _, k := range normKeys {
		idx, ok := byKey[k]
		if !ok {
			return nil, nil, fmt.Errorf("%w: %s", ErrNotFound, k)
		}
		rec := v.records[idx]
		if !rec.Entry.AllowMCP {
			return nil, []model.SecretEntry{rec.Entry}, fmt.Errorf("%w: %s", ErrMCPDenied, rec.Entry.Key)
		}
		indices = append(indices, idx)
	}

	prev := slices.Clone(v.records)
	now := time.Now().UTC().Format(time.RFC3339)
	cleanAgent := strings.TrimSpace(agentName)

	envVars := make(map[string]string, len(indices)*3)
	entries := make([]model.SecretEntry, 0, len(indices))
	for _, idx := range indices {
		rec := v.records[idx]
		rec.Entry.LastUsedAt = now
		rec.Entry.LastUsedBy = cleanAgent
		v.records[idx] = rec

		envVars[rec.Entry.Key] = rec.Value
		if rec.Entry.Username != "" {
			envVars[rec.Entry.Key+"_USERNAME"] = rec.Entry.Username
		}
		if rec.Entry.URL != "" {
			envVars[rec.Entry.Key+"_URL"] = rec.Entry.URL
		}
		entries = append(entries, rec.Entry)
	}

	if err := v.saveLocked(); err != nil {
		v.records = prev
		return nil, nil, err
	}
	return envVars, entries, nil
}

// Redact replaces stored secret values (len >= 6, excluding http/https URLs) with [REDACTED:<KEY>].
func (v *Vault) Redact(text string) string {
	if v == nil || text == "" {
		return text
	}

	type pair struct {
		key string
		val string
	}

	v.mu.RLock()
	pairs := make([]pair, 0, len(v.records))
	for _, rec := range v.records {
		val := rec.Value
		if len(val) < 6 {
			continue
		}
		lower := strings.ToLower(val)
		if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
			continue
		}
		pairs = append(pairs, pair{key: rec.Entry.Key, val: val})
	}
	v.mu.RUnlock()

	if len(pairs) == 0 {
		return text
	}

	sort.Slice(pairs, func(i, j int) bool {
		if len(pairs[i].val) != len(pairs[j].val) {
			return len(pairs[i].val) > len(pairs[j].val)
		}
		return pairs[i].key < pairs[j].key
	})

	out := text
	for _, p := range pairs {
		if strings.Contains(out, p.val) {
			out = strings.ReplaceAll(out, p.val, "[REDACTED:"+p.key+"]")
		}
	}
	return out
}

func (v *Vault) loadFromDisk() error {
	raw, err := os.ReadFile(v.filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read secrets vault: %w", err)
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}

	var env encryptedEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("decode secrets envelope: %w", err)
	}
	if env.V != vaultVersion {
		return fmt.Errorf("unsupported secrets vault version: %d", env.V)
	}
	nonce, err := base64.StdEncoding.DecodeString(env.Nonce)
	if err != nil {
		return fmt.Errorf("decode secrets nonce: %w", err)
	}
	ciphertext, err := base64.StdEncoding.DecodeString(env.Ciphertext)
	if err != nil {
		return fmt.Errorf("decode secrets ciphertext: %w", err)
	}

	block, err := aes.NewCipher(v.key)
	if err != nil {
		return fmt.Errorf("init cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return fmt.Errorf("init gcm: %w", err)
	}
	plaintext, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return fmt.Errorf("decrypt secrets vault: %w", err)
	}

	var data vaultData
	if err := json.Unmarshal(plaintext, &data); err != nil {
		return fmt.Errorf("decode secrets payload: %w", err)
	}
	if data.Records != nil {
		v.records = data.Records
	}
	return nil
}

func (v *Vault) saveLocked() error {
	if v.filePath == "" {
		return nil
	}

	payload, err := json.Marshal(vaultData{Records: v.records})
	if err != nil {
		return fmt.Errorf("encode secrets payload: %w", err)
	}

	block, err := aes.NewCipher(v.key)
	if err != nil {
		return fmt.Errorf("init cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return fmt.Errorf("init gcm: %w", err)
	}

	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return fmt.Errorf("generate nonce: %w", err)
	}
	ciphertext := gcm.Seal(nil, nonce, payload, nil)

	envBytes, err := json.MarshalIndent(encryptedEnvelope{
		V:          vaultVersion,
		Nonce:      base64.StdEncoding.EncodeToString(nonce),
		Ciphertext: base64.StdEncoding.EncodeToString(ciphertext),
	}, "", "  ")
	if err != nil {
		return fmt.Errorf("encode secrets envelope: %w", err)
	}
	envBytes = append(envBytes, '\n')

	return writeAtomicSecretFile(v.filePath, ".secrets-*.tmp", envBytes)
}

func writeAtomicSecretFile(targetPath, tmpPattern string, data []byte) error {
	dir := filepath.Dir(targetPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create vault dir: %w", err)
	}
	tmp, err := os.CreateTemp(dir, tmpPattern)
	if err != nil {
		return fmt.Errorf("create temp file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if err := os.Chmod(tmpName, 0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("chmod temp file: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(tmpName, targetPath); err != nil {
		return fmt.Errorf("rename vault file: %w", err)
	}
	cleanup = false
	return nil
}

func loadOrCreateMasterKey(keyPath string) ([]byte, string, error) {
	if raw, err := os.ReadFile(keyPath); err == nil {
		decoded, decErr := hex.DecodeString(strings.TrimSpace(string(raw)))
		if decErr == nil && len(decoded) == 32 {
			return decoded, "keyfile", nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, "", fmt.Errorf("read secrets keyfile: %w", err)
	}

	keyringEnabled := os.Getenv("HARBOR_DISABLE_KEYRING") != "1"
	if keyringEnabled {
		if key, ok := loadKeyFromKeyring(); ok {
			return key, "keyring", nil
		}
	}

	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, "", fmt.Errorf("generate vault master key: %w", err)
	}

	if keyringEnabled && saveKeyToKeyring(key) {
		return key, "keyring", nil
	}

	encoded := []byte(hex.EncodeToString(key) + "\n")
	if err := writeAtomicSecretFile(keyPath, ".secrets-key-*.tmp", encoded); err != nil {
		return nil, "", err
	}
	return key, "keyfile", nil
}

func loadKeyFromKeyring() ([]byte, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), keyringTimeout)
	defer cancel()

	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "linux":
		if _, err := exec.LookPath("secret-tool"); err != nil {
			return nil, false
		}
		cmd = exec.CommandContext(ctx, "secret-tool", "lookup", "service", keyringServiceName, "account", keyringAccountName)
	case "darwin":
		if _, err := exec.LookPath("security"); err != nil {
			return nil, false
		}
		cmd = exec.CommandContext(ctx, "security", "find-generic-password", "-s", keyringServiceName, "-a", keyringAccountName, "-w")
	default:
		return nil, false
	}

	out, err := cmd.Output()
	if err != nil {
		return nil, false
	}
	decoded, err := hex.DecodeString(strings.TrimSpace(string(out)))
	if err != nil || len(decoded) != 32 {
		return nil, false
	}
	return decoded, true
}

func saveKeyToKeyring(key []byte) bool {
	ctx, cancel := context.WithTimeout(context.Background(), keyringTimeout)
	defer cancel()

	hexKey := hex.EncodeToString(key)
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "linux":
		if _, err := exec.LookPath("secret-tool"); err != nil {
			return false
		}
		cmd = exec.CommandContext(ctx, "secret-tool", "store", "--label", "Harbor Secrets Vault Master Key", "service", keyringServiceName, "account", keyringAccountName)
		cmd.Stdin = io.Reader(strings.NewReader(hexKey))
	case "darwin":
		if _, err := exec.LookPath("security"); err != nil {
			return false
		}
		cmd = exec.CommandContext(ctx, "security", "add-generic-password", "-U", "-s", keyringServiceName, "-a", keyringAccountName, "-w", hexKey)
	default:
		return false
	}

	return cmd.Run() == nil
}

func randomID(prefix string) (string, error) {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("generate secret id: %w", err)
	}
	return prefix + "-" + hex.EncodeToString(b[:]), nil
}
