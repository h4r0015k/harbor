package secrets

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"

	"harbor/internal/model"
)

const (
	vaultVersion           = 1
	vaultVersionPassphrase = 2
	kdfArgon2id            = "argon2id"
	argon2SaltLen          = 16
	argon2Time             = uint32(3)
	argon2MemoryKiB        = uint32(64 * 1024)
	argon2Threads          = uint8(4)
	argon2KeyLen           = uint32(32)
	minPassphraseLen       = 8
	keyringServiceName     = "harbor-vault"
	keyringAccountName     = "master-key"
	keyringTimeout         = 2 * time.Second
)

var (
	ErrNotFound          = errors.New("secret not found")
	ErrDuplicateKey      = errors.New("secret key already exists")
	ErrInvalidInput      = errors.New("invalid secret input")
	ErrMCPDenied         = errors.New("mcp access disabled for secret")
	ErrVaultLocked       = errors.New("secrets vault is locked")
	ErrInvalidPassphrase = errors.New("invalid vault passphrase")
	ErrProxyOnly         = errors.New("secret is restricted to placeholder proxy mode")
)

// IsValidHTTPURL reports whether raw is an http:// or https:// URL with a non-empty host.
func IsValidHTTPURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	return (scheme == "http" || scheme == "https") && u.Hostname() != ""
}

type encryptedEnvelope struct {
	V          int    `json:"v"`
	KDF        string `json:"kdf,omitempty"`
	Salt       string `json:"salt,omitempty"`
	Time       uint32 `json:"time,omitempty"`
	MemoryKiB  uint32 `json:"memoryKiB,omitempty"`
	Threads    uint8  `json:"threads,omitempty"`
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
	mu             sync.RWMutex
	filePath       string
	keyPath        string
	keyBackend     string
	key            []byte
	records        []vaultRecord
	locked         bool
	passphraseMode bool
	kdfSalt        []byte
	kdfTime        uint32
	kdfMemoryKiB   uint32
	kdfThreads     uint8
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
	_ = os.Chmod(dir, 0o700)

	v := &Vault{
		filePath: filepath.Join(dir, "secrets.enc"),
		keyPath:  filepath.Join(dir, "secrets.key"),
		records:  []vaultRecord{},
	}

	env, hasEnv, err := readEnvelopeFile(v.filePath)
	if err != nil {
		return nil, err
	}
	if hasEnv && env.V == vaultVersionPassphrase {
		salt, err := validateV2EnvelopeParams(env)
		if err != nil {
			return nil, err
		}
		v.passphraseMode = true
		v.locked = true
		v.keyBackend = "passphrase"
		v.kdfSalt = salt
		v.kdfTime = env.Time
		v.kdfMemoryKiB = env.MemoryKiB
		v.kdfThreads = env.Threads
		_ = os.Chmod(v.filePath, 0o600)
		return v, nil
	}

	if key, ok := loadKeyFromEnv(); ok {
		v.key = key
		v.keyBackend = "env"
	} else {
		key, backend, err := loadOrCreateMasterKey(v.keyPath)
		if err != nil {
			return nil, err
		}
		v.key = key
		v.keyBackend = backend
	}

	if err := v.loadFromDisk(); err != nil {
		return nil, err
	}
	return v, nil
}

// KeyBackend reports where the 32-byte AES master key lives ("passphrase", "env", "keyring", "keyfile", or "memory").
func (v *Vault) KeyBackend() string {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.keyBackend
}

// IsLocked reports whether a passphrase-protected vault is currently locked.
func (v *Vault) IsLocked() bool {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.locked
}

// PassphraseProtected reports whether the vault uses an Argon2id master passphrase.
func (v *Vault) PassphraseProtected() bool {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.passphraseMode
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

func classifySecretValueKind(val string) string {
	s := strings.TrimSpace(val)
	if s == "" {
		return ""
	}
	if !strings.ContainsAny(s, " \t\r\n") {
		if idx := strings.Index(s, "://"); idx >= 2 && idx <= 24 {
			scheme := s[:idx]
			if isValidURIScheme(scheme) {
				return "uri"
			}
		}
	}
	return "secret"
}

func isValidURIScheme(scheme string) bool {
	if len(scheme) == 0 {
		return false
	}
	c0 := scheme[0]
	if !((c0 >= 'a' && c0 <= 'z') || (c0 >= 'A' && c0 <= 'Z')) {
		return false
	}
	for i := 1; i < len(scheme); i++ {
		c := scheme[i]
		isAlpha := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
		isDigit := c >= '0' && c <= '9'
		if !isAlpha && !isDigit && c != '+' && c != '.' && c != '-' {
			return false
		}
	}
	return true
}

// List returns secret metadata without plaintext values.
func (v *Vault) List(envFilter string) []model.SecretEntry {
	filter := strings.ToLower(strings.TrimSpace(envFilter))
	v.mu.RLock()
	defer v.mu.RUnlock()
	if v.locked {
		return []model.SecretEntry{}
	}

	out := make([]model.SecretEntry, 0, len(v.records))
	for _, rec := range v.records {
		if filter != "" && filter != "all" && rec.Entry.Env != filter {
			continue
		}
		entry := rec.Entry
		entry.HasValue = rec.Value != ""
		entry.ValueKind = classifySecretValueKind(rec.Value)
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
	if v.locked {
		return "", ErrVaultLocked
	}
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
	if v.locked {
		return model.SecretEntry{}, "", ErrVaultLocked
	}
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
	requireApproval := false
	if in.RequireApproval != nil {
		requireApproval = *in.RequireApproval
	}
	proxyOnly := false
	rawURL := strings.TrimSpace(in.URL)
	if in.ProxyOnly != nil && *in.ProxyOnly {
		proxyOnly = true
	}
	now := time.Now().UTC().Format(time.RFC3339)

	v.mu.Lock()
	defer v.mu.Unlock()
	if v.locked {
		return model.SecretEntry{}, ErrVaultLocked
	}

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
		ID:              id,
		Key:             key,
		Env:             normalizeEnv(in.Env),
		URL:             rawURL,
		Username:        strings.TrimSpace(in.Username),
		Description:     strings.TrimSpace(in.Description),
		AllowMCP:        allowMCP,
		RequireApproval: requireApproval,
		ProxyOnly:       proxyOnly,
		HasValue:        true,
		UpdatedAt:       now,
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
	if v.locked {
		return model.SecretEntry{}, ErrVaultLocked
	}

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
	if in.RequireApproval != nil {
		rec.Entry.RequireApproval = *in.RequireApproval
	}
	if in.ProxyOnly != nil {
		rec.Entry.ProxyOnly = *in.ProxyOnly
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
	if v.locked {
		return ErrVaultLocked
	}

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
	if v.locked {
		return "", model.SecretEntry{}, ErrVaultLocked
	}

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
	if rec.Entry.ProxyOnly {
		return "", rec.Entry, ErrProxyOnly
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
	if v.locked {
		return nil, nil, ErrVaultLocked
	}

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

// CheckMCPApproval validates that all requested keys exist and are MCP-enabled,
// returning the subset of normalized keys configured to ask for user approval.
func (v *Vault) CheckMCPApproval(keys []string, forRawRead bool) ([]string, error) {
	if len(keys) == 0 {
		return nil, fmt.Errorf("%w: secretKeys must contain at least one key", ErrInvalidInput)
	}

	seen := make(map[string]struct{}, len(keys))
	normKeys := make([]string, 0, len(keys))
	for _, raw := range keys {
		norm := NormalizeKey(raw)
		if norm == "" {
			return nil, fmt.Errorf("%w: invalid secret key %q", ErrInvalidInput, raw)
		}
		if _, ok := seen[norm]; ok {
			continue
		}
		seen[norm] = struct{}{}
		normKeys = append(normKeys, norm)
	}

	v.mu.RLock()
	defer v.mu.RUnlock()
	if v.locked {
		return nil, ErrVaultLocked
	}

	byKey := make(map[string]model.SecretEntry, len(v.records))
	for _, rec := range v.records {
		byKey[rec.Entry.Key] = rec.Entry
	}

	var needs []string
	for _, k := range normKeys {
		entry, ok := byKey[k]
		if !ok {
			return nil, fmt.Errorf("%w: %s", ErrNotFound, k)
		}
		if !entry.AllowMCP {
			return nil, fmt.Errorf("%w: %s", ErrMCPDenied, entry.Key)
		}
		if forRawRead && entry.ProxyOnly {
			return nil, fmt.Errorf("%w: %s", ErrProxyOnly, entry.Key)
		}
		if entry.RequireApproval {
			needs = append(needs, entry.Key)
		}
	}
	return needs, nil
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
	if v.locked {
		v.mu.RUnlock()
		return text
	}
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

// Unlock decrypts a passphrase-protected vault into memory using Argon2id.
func (v *Vault) Unlock(passphrase string) error {
	if passphrase == "" {
		return ErrInvalidPassphrase
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	if !v.passphraseMode || !v.locked {
		return nil
	}
	return v.unlockLocked(passphrase)
}

// Lock wipes the master key and decrypted secrets from memory while keeping secrets.enc encrypted on disk.
func (v *Vault) Lock() error {
	v.mu.Lock()
	defer v.mu.Unlock()

	if !v.passphraseMode {
		return fmt.Errorf("%w: set a vault passphrase before locking", ErrInvalidInput)
	}
	clear(v.key)
	v.key = nil
	for i := range v.records {
		v.records[i].Value = ""
	}
	v.records = []vaultRecord{}
	v.locked = true
	return nil
}

// SetPassphrase enables or rotates the Argon2id master passphrase and removes any on-disk secrets.key file.
func (v *Vault) SetPassphrase(currentPassphrase, newPassphrase string) error {
	if len(newPassphrase) < minPassphraseLen || strings.TrimSpace(newPassphrase) == "" {
		return fmt.Errorf("%w: passphrase must be at least %d characters", ErrInvalidInput, minPassphraseLen)
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	if v.filePath == "" {
		return fmt.Errorf("%w: passphrase protection requires persistent vault", ErrInvalidInput)
	}

	if v.passphraseMode {
		if err := v.verifyAndUnlockLocked(currentPassphrase); err != nil {
			return err
		}
	}

	salt := make([]byte, argon2SaltLen)
	if _, err := rand.Read(salt); err != nil {
		return fmt.Errorf("generate kdf salt: %w", err)
	}
	newKey := argon2.IDKey([]byte(newPassphrase), salt, argon2Time, argon2MemoryKiB, argon2Threads, argon2KeyLen)

	prevKey := v.key
	prevBackend := v.keyBackend
	prevPassMode := v.passphraseMode
	prevLocked := v.locked
	prevSalt := v.kdfSalt
	prevTime := v.kdfTime
	prevMem := v.kdfMemoryKiB
	prevThreads := v.kdfThreads

	v.key = newKey
	v.keyBackend = "passphrase"
	v.passphraseMode = true
	v.locked = false
	v.kdfSalt = salt
	v.kdfTime = argon2Time
	v.kdfMemoryKiB = argon2MemoryKiB
	v.kdfThreads = argon2Threads

	if err := v.saveLocked(); err != nil {
		clear(newKey)
		v.key = prevKey
		v.keyBackend = prevBackend
		v.passphraseMode = prevPassMode
		v.locked = prevLocked
		v.kdfSalt = prevSalt
		v.kdfTime = prevTime
		v.kdfMemoryKiB = prevMem
		v.kdfThreads = prevThreads
		return err
	}

	clear(prevKey)
	shredAndRemoveFile(v.keyPath)
	return nil
}

// RemovePassphrase switches a passphrase-protected vault back to master-key (env/keyring/keyfile) mode.
func (v *Vault) RemovePassphrase(currentPassphrase string) error {
	v.mu.Lock()
	defer v.mu.Unlock()

	if !v.passphraseMode {
		return fmt.Errorf("%w: vault does not use a passphrase", ErrInvalidInput)
	}
	if err := v.verifyAndUnlockLocked(currentPassphrase); err != nil {
		return err
	}

	var nextKey []byte
	var nextBackend string
	if key, ok := loadKeyFromEnv(); ok {
		nextKey = key
		nextBackend = "env"
	} else {
		key, backend, err := loadOrCreateMasterKey(v.keyPath)
		if err != nil {
			return err
		}
		nextKey = key
		nextBackend = backend
	}

	prevKey := v.key
	prevBackend := v.keyBackend
	prevPassMode := v.passphraseMode
	prevSalt := v.kdfSalt
	prevTime := v.kdfTime
	prevMem := v.kdfMemoryKiB
	prevThreads := v.kdfThreads

	v.key = nextKey
	v.keyBackend = nextBackend
	v.passphraseMode = false
	v.locked = false
	v.kdfSalt = nil
	v.kdfTime = 0
	v.kdfMemoryKiB = 0
	v.kdfThreads = 0

	if err := v.saveLocked(); err != nil {
		clear(nextKey)
		v.key = prevKey
		v.keyBackend = prevBackend
		v.passphraseMode = prevPassMode
		v.kdfSalt = prevSalt
		v.kdfTime = prevTime
		v.kdfMemoryKiB = prevMem
		v.kdfThreads = prevThreads
		return err
	}

	clear(prevKey)
	return nil
}

func (v *Vault) verifyAndUnlockLocked(passphrase string) error {
	if passphrase == "" {
		return ErrInvalidPassphrase
	}
	if v.locked {
		return v.unlockLocked(passphrase)
	}
	candidate := argon2.IDKey([]byte(passphrase), v.kdfSalt, v.kdfTime, v.kdfMemoryKiB, v.kdfThreads, argon2KeyLen)
	match := subtle.ConstantTimeCompare(candidate, v.key) == 1
	clear(candidate)
	if !match {
		return ErrInvalidPassphrase
	}
	return nil
}

func (v *Vault) unlockLocked(passphrase string) error {
	env, ok, err := readEnvelopeFile(v.filePath)
	if err != nil {
		return err
	}
	if !ok {
		return fmt.Errorf("secrets vault file missing")
	}
	if env.V != vaultVersionPassphrase {
		return fmt.Errorf("secrets vault is not passphrase-encrypted (v=%d)", env.V)
	}
	salt, err := validateV2EnvelopeParams(env)
	if err != nil {
		return err
	}
	derived := argon2.IDKey([]byte(passphrase), salt, env.Time, env.MemoryKiB, env.Threads, argon2KeyLen)
	records, err := decryptEnvelopeRecords(derived, env)
	if err != nil {
		clear(derived)
		return ErrInvalidPassphrase
	}

	clear(v.key)
	v.key = derived
	v.kdfSalt = salt
	v.kdfTime = env.Time
	v.kdfMemoryKiB = env.MemoryKiB
	v.kdfThreads = env.Threads
	v.records = records
	v.locked = false
	return nil
}

func readEnvelopeFile(filePath string) (encryptedEnvelope, bool, error) {
	if filePath == "" {
		return encryptedEnvelope{}, false, nil
	}
	raw, err := os.ReadFile(filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return encryptedEnvelope{}, false, nil
		}
		return encryptedEnvelope{}, false, fmt.Errorf("read secrets vault: %w", err)
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return encryptedEnvelope{}, false, nil
	}
	var env encryptedEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return encryptedEnvelope{}, false, fmt.Errorf("decode secrets envelope: %w", err)
	}
	return env, true, nil
}

func validateV2EnvelopeParams(env encryptedEnvelope) ([]byte, error) {
	if env.KDF != kdfArgon2id {
		return nil, fmt.Errorf("unsupported vault kdf: %q", env.KDF)
	}
	salt, err := base64.StdEncoding.DecodeString(env.Salt)
	if err != nil || len(salt) < 8 {
		return nil, fmt.Errorf("invalid vault kdf salt")
	}
	if env.Time < 1 || env.Time > 20 || env.MemoryKiB < 8192 || env.MemoryKiB > 1048576 || env.Threads < 1 || env.Threads > 32 {
		return nil, fmt.Errorf("invalid vault argon2id parameters")
	}
	return salt, nil
}

func decryptEnvelopeRecords(key []byte, env encryptedEnvelope) ([]vaultRecord, error) {
	nonce, err := base64.StdEncoding.DecodeString(env.Nonce)
	if err != nil {
		return nil, fmt.Errorf("decode secrets nonce: %w", err)
	}
	ciphertext, err := base64.StdEncoding.DecodeString(env.Ciphertext)
	if err != nil {
		return nil, fmt.Errorf("decode secrets ciphertext: %w", err)
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("init cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("init gcm: %w", err)
	}
	plaintext, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return nil, fmt.Errorf("decrypt secrets vault: %w", err)
	}

	var data vaultData
	if err := json.Unmarshal(plaintext, &data); err != nil {
		return nil, fmt.Errorf("decode secrets payload: %w", err)
	}
	if data.Records == nil {
		return []vaultRecord{}, nil
	}
	return data.Records, nil
}

func (v *Vault) loadFromDisk() error {
	env, ok, err := readEnvelopeFile(v.filePath)
	if err != nil {
		return err
	}
	if !ok {
		return nil
	}
	_ = os.Chmod(v.filePath, 0o600)
	if env.V != vaultVersion {
		return fmt.Errorf("unsupported secrets vault version: %d", env.V)
	}
	records, err := decryptEnvelopeRecords(v.key, env)
	if err != nil {
		return err
	}
	v.records = records
	return nil
}

func (v *Vault) saveLocked() error {
	if v.filePath == "" {
		return nil
	}
	if v.locked || len(v.key) != 32 {
		return ErrVaultLocked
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

	env := encryptedEnvelope{
		V:          vaultVersion,
		Nonce:      base64.StdEncoding.EncodeToString(nonce),
		Ciphertext: base64.StdEncoding.EncodeToString(ciphertext),
	}
	if v.passphraseMode {
		env.V = vaultVersionPassphrase
		env.KDF = kdfArgon2id
		env.Salt = base64.StdEncoding.EncodeToString(v.kdfSalt)
		env.Time = v.kdfTime
		env.MemoryKiB = v.kdfMemoryKiB
		env.Threads = v.kdfThreads
	}

	envBytes, err := json.MarshalIndent(env, "", "  ")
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

func loadKeyFromEnv() ([]byte, bool) {
	raw := strings.TrimSpace(os.Getenv("HARBOR_VAULT_KEY"))
	if raw == "" {
		return nil, false
	}
	decoded, err := hex.DecodeString(raw)
	if err != nil || len(decoded) != 32 {
		return nil, false
	}
	return decoded, true
}

func shredAndRemoveFile(path string) {
	if strings.TrimSpace(path) == "" {
		return
	}
	info, err := os.Stat(path)
	if err == nil && info.Mode().IsRegular() && info.Size() > 0 && info.Size() <= 4096 {
		if f, oErr := os.OpenFile(path, os.O_WRONLY, 0o600); oErr == nil {
			zeros := make([]byte, info.Size())
			_, _ = f.Write(zeros)
			_ = f.Sync()
			_ = f.Close()
		}
	}
	_ = os.Remove(path)
}

func loadOrCreateMasterKey(keyPath string) ([]byte, string, error) {
	if raw, err := os.ReadFile(keyPath); err == nil {
		_ = os.Chmod(keyPath, 0o600)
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
