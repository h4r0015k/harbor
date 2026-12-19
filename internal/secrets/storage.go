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
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"golang.org/x/crypto/argon2"

	"harbor/internal/model"
)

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
