package secrets

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"harbor/internal/model"
)

func boolPtr(b bool) *bool { return &b }
func strPtr(s string) *string {
	return &s
}

func TestVaultEncryptsPersistsAndAuditsMCP(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	dir := t.TempDir()

	v, err := NewVault(dir)
	if err != nil {
		t.Fatalf("NewVault() error = %v", err)
	}
	if v.KeyBackend() != "keyfile" {
		t.Fatalf("KeyBackend() = %q, want keyfile", v.KeyBackend())
	}

	const rawPassword = "SuperSecret-Dev3-Password!"
	created, err := v.Create(model.UpsertSecretInput{
		Key:         "dev3 test-password",
		Value:       rawPassword,
		Env:         "DEV3",
		URL:         "https://app.dev3.acme-test.example/login",
		Username:    "qa.reset+dev3@acme-test.example",
		Description: "QA reset login",
		AllowMCP:    boolPtr(true),
	})
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	if created.Key != "DEV3_TEST_PASSWORD" {
		t.Fatalf("normalized Key = %q, want DEV3_TEST_PASSWORD", created.Key)
	}
	if created.Env != "dev3" {
		t.Fatalf("normalized Env = %q, want dev3", created.Env)
	}
	if created.URL != "https://app.dev3.acme-test.example/login" || created.Username != "qa.reset+dev3@acme-test.example" {
		t.Fatalf("unexpected URL/Username: %+v", created)
	}
	if !created.HasValue || !created.AllowMCP {
		t.Fatalf("expected HasValue and AllowMCP true, got %+v", created)
	}

	// Ensure duplicate key is rejected.
	if _, err := v.Create(model.UpsertSecretInput{
		Key:   "DEV3_TEST_PASSWORD",
		Value: "other",
	}); !errors.Is(err, ErrDuplicateKey) {
		t.Fatalf("duplicate Create error = %v, want ErrDuplicateKey", err)
	}

	// Verify ciphertext file on disk does not contain plaintext value.
	encBytes, err := os.ReadFile(filepath.Join(dir, "secrets.enc"))
	if err != nil {
		t.Fatalf("ReadFile(secrets.enc) error = %v", err)
	}
	if strings.Contains(string(encBytes), rawPassword) || strings.Contains(string(encBytes), "DEV3_TEST_PASSWORD") {
		t.Fatalf("secrets.enc leaked plaintext content")
	}

	// Reload vault from disk and verify decrypt + reveal + partial update.
	reloaded, err := NewVault(dir)
	if err != nil {
		t.Fatalf("reload NewVault() error = %v", err)
	}
	list := reloaded.List("")
	if len(list) != 1 || list[0].Key != "DEV3_TEST_PASSWORD" {
		t.Fatalf("reloaded List() = %+v", list)
	}
	revealed, err := reloaded.Reveal(created.ID)
	if err != nil || revealed != rawPassword {
		t.Fatalf("Reveal() = %q, %v; want %q", revealed, err, rawPassword)
	}

	// Partial update toggling AllowMCP off without modifying value.
	updated, err := reloaded.Update(created.ID, model.UpdateSecretInput{
		AllowMCP: boolPtr(false),
	})
	if err != nil {
		t.Fatalf("Update(AllowMCP=false) error = %v", err)
	}
	if updated.AllowMCP {
		t.Fatalf("expected AllowMCP false after update")
	}
	if _, _, err := reloaded.GetForMCP("DEV3_TEST_PASSWORD", "JUNO-3444"); !errors.Is(err, ErrMCPDenied) {
		t.Fatalf("GetForMCP while disabled = %v, want ErrMCPDenied", err)
	}
	revealedAfterToggle, err := reloaded.Reveal(created.ID)
	if err != nil || revealedAfterToggle != rawPassword {
		t.Fatalf("Reveal after partial update = %q, %v; want %q", revealedAfterToggle, err, rawPassword)
	}

	// Re-enable MCP, pull via GetForMCP, verify audit persisted across reload.
	if _, err := reloaded.Update(created.ID, model.UpdateSecretInput{
		AllowMCP:    boolPtr(true),
		URL:         strPtr("https://admin.dev3.acme-test.example"),
		Username:    strPtr("qa.admin+dev3@acme-test.example"),
		Description: strPtr("Updated QA note"),
	}); err != nil {
		t.Fatalf("Update(AllowMCP=true) error = %v", err)
	}
	val, meta, err := reloaded.GetForMCP("dev3_test_password", "JUNO-3444")
	if err != nil {
		t.Fatalf("GetForMCP() error = %v", err)
	}
	if val != rawPassword || meta.LastUsedBy != "JUNO-3444" || meta.LastUsedAt == "" {
		t.Fatalf("unexpected GetForMCP result: val=%q meta=%+v", val, meta)
	}

	reloaded2, err := NewVault(dir)
	if err != nil {
		t.Fatalf("second reload error = %v", err)
	}
	entries := reloaded2.List("dev3")
	if len(entries) != 1 || entries[0].LastUsedBy != "JUNO-3444" || entries[0].Description != "Updated QA note" || entries[0].URL != "https://admin.dev3.acme-test.example" || entries[0].Username != "qa.admin+dev3@acme-test.example" {
		t.Fatalf("persisted entries mismatch: %+v", entries)
	}

	if err := reloaded2.Delete(created.ID); err != nil {
		t.Fatalf("Delete() error = %v", err)
	}
	if len(reloaded2.List("")) != 0 {
		t.Fatalf("expected empty vault after Delete")
	}
}

func TestVaultRedactAndResolveForMCP(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	v, err := NewVault(t.TempDir())
	if err != nil {
		t.Fatalf("NewVault: %v", err)
	}

	if _, err := v.Create(model.UpsertSecretInput{
		Key:      "ADMIN_PASS",
		Value:    "1234$AaG00",
		Env:      "dev3",
		URL:      "https://admin.dev3.example",
		Username: "nikhil@acme.example",
		AllowMCP: boolPtr(true),
	}); err != nil {
		t.Fatalf("Create ADMIN_PASS: %v", err)
	}
	if _, err := v.Create(model.UpsertSecretInput{
		Key:      "ADMIN_PASS_LONG",
		Value:    "1234$AaG00_ext",
		Env:      "dev3",
		AllowMCP: boolPtr(true),
	}); err != nil {
		t.Fatalf("Create ADMIN_PASS_LONG: %v", err)
	}
	if _, err := v.Create(model.UpsertSecretInput{
		Key:      "API_URL",
		Value:    "https://api.dev3.example/v1",
		Env:      "dev3",
		AllowMCP: boolPtr(true),
	}); err != nil {
		t.Fatalf("Create API_URL: %v", err)
	}
	if _, err := v.Create(model.UpsertSecretInput{
		Key:      "SHORT_PIN",
		Value:    "1234",
		Env:      "dev3",
		AllowMCP: boolPtr(true),
	}); err != nil {
		t.Fatalf("Create SHORT_PIN: %v", err)
	}
	if _, err := v.Create(model.UpsertSecretInput{
		Key:      "DISABLED_KEY",
		Value:    "never-allow-me",
		Env:      "staging",
		AllowMCP: boolPtr(false),
	}); err != nil {
		t.Fatalf("Create DISABLED_KEY: %v", err)
	}

	// Longest-first replacement; skips plain public URLs and short strings (<6), but redacts webhooks and credentialed URLs.
	if _, err := v.Create(model.UpsertSecretInput{
		Key:      "WEBHOOK_URL",
		Value:    "https://hooks.slack.com/services/T11111/B22222/SecretTokenXYZ123",
		Env:      "dev3",
		AllowMCP: boolPtr(true),
	}); err != nil {
		t.Fatalf("Create WEBHOOK_URL: %v", err)
	}
	if _, err := v.Create(model.UpsertSecretInput{
		Key:      "CRED_URL",
		Value:    "https://user:superpass@db.dev3.example/v1",
		Env:      "dev3",
		AllowMCP: boolPtr(true),
	}); err != nil {
		t.Fatalf("Create CRED_URL: %v", err)
	}
	redacted := v.Redact("long=1234$AaG00_ext short=1234$AaG00 url=https://api.dev3.example/v1 hook=https://hooks.slack.com/services/T11111/B22222/SecretTokenXYZ123 cred=https://user:superpass@db.dev3.example/v1 pin=1234")
	want := "long=[REDACTED:ADMIN_PASS_LONG] short=[REDACTED:ADMIN_PASS] url=https://api.dev3.example/v1 hook=[REDACTED:WEBHOOK_URL] cred=[REDACTED:CRED_URL] pin=1234"
	if redacted != want {
		t.Fatalf("Redact() = %q, want %q", redacted, want)
	}

	// If any key is disabled, ResolveForMCP fails atomically without recording LastUsedBy.
	if _, _, err := v.ResolveForMCP([]string{"ADMIN_PASS", "DISABLED_KEY"}, "agent-1"); !errors.Is(err, ErrMCPDenied) {
		t.Fatalf("ResolveForMCP denied = %v, want ErrMCPDenied", err)
	}
	for _, e := range v.List("dev3") {
		if e.Key == "ADMIN_PASS" && e.LastUsedBy != "" {
			t.Fatalf("expected atomic denial not to record LastUsedBy, got %+v", e)
		}
	}

	// Resolving enabled keys injects value, _USERNAME, and _URL, and records audit.
	envMap, entries, err := v.ResolveForMCP([]string{"admin_pass", "ADMIN_PASS", "API_URL"}, "JUNO-3454")
	if err != nil {
		t.Fatalf("ResolveForMCP() error = %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("len(entries) = %d, want 2 (deduplicated)", len(entries))
	}
	if envMap["ADMIN_PASS"] != "1234$AaG00" || envMap["ADMIN_PASS_USERNAME"] != "nikhil@acme.example" || envMap["ADMIN_PASS_URL"] != "https://admin.dev3.example" {
		t.Fatalf("unexpected envMap: %+v", envMap)
	}
	if envMap["API_URL"] != "https://api.dev3.example/v1" {
		t.Fatalf("missing API_URL in envMap: %+v", envMap)
	}
	for _, e := range v.List("dev3") {
		if e.Key == "ADMIN_PASS" && e.LastUsedBy != "JUNO-3454" {
			t.Fatalf("expected LastUsedBy=JUNO-3454, got %+v", e)
		}
	}
}

func TestVaultPassphraseLifecycleAndMigration(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	dir := t.TempDir()

	// 1. Start with a v1 keyfile vault containing a secret.
	v, err := NewVault(dir)
	if err != nil {
		t.Fatalf("NewVault(v1) error = %v", err)
	}
	if v.KeyBackend() != "keyfile" {
		t.Fatalf("KeyBackend = %q, want keyfile", v.KeyBackend())
	}
	created, err := v.Create(model.UpsertSecretInput{
		Key:      "STAGING_PASSWORD",
		Value:    "s3cr3t-pass-99",
		Env:      "staging",
		AllowMCP: boolPtr(true),
	})
	if err != nil {
		t.Fatalf("Create error = %v", err)
	}
	keyPath := filepath.Join(dir, "secrets.key")
	if _, err := os.Stat(keyPath); err != nil {
		t.Fatalf("expected v1 secrets.key on disk: %v", err)
	}

	// 2. Migrate to Argon2id passphrase: keyfile is removed, backend becomes passphrase.
	if err := v.SetPassphrase("", "short"); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for short passphrase, got %v", err)
	}
	if err := v.SetPassphrase("", "correct horse battery staple"); err != nil {
		t.Fatalf("SetPassphrase error = %v", err)
	}
	if _, err := os.Stat(keyPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected secrets.key to be shredded/removed, stat err = %v", err)
	}
	if !v.PassphraseProtected() || v.IsLocked() || v.KeyBackend() != "passphrase" {
		t.Fatalf("unexpected vault state after SetPassphrase: protected=%v locked=%v backend=%q", v.PassphraseProtected(), v.IsLocked(), v.KeyBackend())
	}

	// 3. Reopening starts locked, returns empty list, blocks reads/writes, and does not recreate keyfile.
	v2, err := NewVault(dir)
	if err != nil {
		t.Fatalf("NewVault(v2) error = %v", err)
	}
	if !v2.IsLocked() || !v2.PassphraseProtected() || v2.KeyBackend() != "passphrase" {
		t.Fatalf("reopened v2 should start locked: locked=%v protected=%v backend=%q", v2.IsLocked(), v2.PassphraseProtected(), v2.KeyBackend())
	}
	if _, err := os.Stat(keyPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected no secrets.key on locked reopen, stat err = %v", err)
	}
	if len(v2.List("all")) != 0 {
		t.Fatalf("locked List() should be empty")
	}
	if _, err := v2.Reveal(created.ID); !errors.Is(err, ErrVaultLocked) {
		t.Fatalf("Reveal while locked = %v, want ErrVaultLocked", err)
	}
	if _, _, err := v2.GetForMCP("STAGING_PASSWORD", "agent"); !errors.Is(err, ErrVaultLocked) {
		t.Fatalf("GetForMCP while locked = %v, want ErrVaultLocked", err)
	}
	if _, err := v2.Create(model.UpsertSecretInput{Key: "NEW_KEY", Value: "val123456"}); !errors.Is(err, ErrVaultLocked) {
		t.Fatalf("Create while locked = %v, want ErrVaultLocked", err)
	}

	// 4. Wrong passphrase fails without unlocking; right passphrase decrypts intact.
	if err := v2.Unlock("wrong passphrase"); !errors.Is(err, ErrInvalidPassphrase) {
		t.Fatalf("Unlock(wrong) = %v, want ErrInvalidPassphrase", err)
	}
	if !v2.IsLocked() {
		t.Fatalf("vault should remain locked after wrong passphrase")
	}
	if err := v2.Unlock("correct horse battery staple"); err != nil {
		t.Fatalf("Unlock(valid) error = %v", err)
	}
	val, err := v2.Reveal(created.ID)
	if err != nil || val != "s3cr3t-pass-99" {
		t.Fatalf("Reveal after unlock = %q, err = %v", val, err)
	}

	// 5. Lock wipes memory and blocks reads again; rotating passphrase works.
	if err := v2.Lock(); err != nil {
		t.Fatalf("Lock error = %v", err)
	}
	if !v2.IsLocked() {
		t.Fatalf("expected vault locked after Lock()")
	}
	if err := v2.SetPassphrase("wrong", "new stronger passphrase"); !errors.Is(err, ErrInvalidPassphrase) {
		t.Fatalf("SetPassphrase with wrong current = %v, want ErrInvalidPassphrase", err)
	}
	if err := v2.SetPassphrase("correct horse battery staple", "new stronger passphrase"); err != nil {
		t.Fatalf("SetPassphrase rotate error = %v", err)
	}
	if err := v2.Lock(); err != nil {
		t.Fatalf("Lock after rotate error = %v", err)
	}
	if err := v2.Unlock("correct horse battery staple"); !errors.Is(err, ErrInvalidPassphrase) {
		t.Fatalf("old passphrase should fail after rotation, got %v", err)
	}
	if err := v2.Unlock("new stronger passphrase"); err != nil {
		t.Fatalf("new passphrase unlock failed: %v", err)
	}

	// 6. RemovePassphrase reverts cleanly to v1.
	if err := v2.RemovePassphrase("new stronger passphrase"); err != nil {
		t.Fatalf("RemovePassphrase error = %v", err)
	}
	if v2.PassphraseProtected() || v2.IsLocked() {
		t.Fatalf("expected unprotected unlocked vault after RemovePassphrase")
	}
	v3, err := NewVault(dir)
	if err != nil || v3.IsLocked() || v3.PassphraseProtected() {
		t.Fatalf("reopened v1 vault invalid: err=%v locked=%v protected=%v", err, v3.IsLocked(), v3.PassphraseProtected())
	}
	if got, err := v3.Reveal(created.ID); err != nil || got != "s3cr3t-pass-99" {
		t.Fatalf("secret lost after RemovePassphrase: got=%q err=%v", got, err)
	}
}

func TestVaultListClassifiesValueKind(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	v, err := NewVault(t.TempDir())
	if err != nil {
		t.Fatalf("NewVault() error = %v", err)
	}

	cases := []struct {
		key  string
		val  string
		want string
	}{
		{key: "MONGO_URI", val: "mongodb+srv://user:p%40ss@cluster.example.net/prod", want: "uri"},
		{key: "API_HOST", val: "https://api.example.com/v1", want: "uri"},
		{key: "DB_PASS", val: "p@ss:w0rd/with#chars", want: "secret"},
		{key: "NOTE_LIKE", val: "not a uri://with spaces", want: "secret"},
		{key: "BAD_SCHEME", val: "1http://starts-with-digit", want: "secret"},
	}
	for _, tc := range cases {
		if _, err := v.Create(model.UpsertSecretInput{
			Key:   tc.key,
			Value: tc.val,
			Env:   "dev",
		}); err != nil {
			t.Fatalf("Create(%s) error = %v", tc.key, err)
		}
	}

	listed := v.List("dev")
	byKey := make(map[string]model.SecretEntry, len(listed))
	for _, e := range listed {
		byKey[e.Key] = e
	}
	for _, tc := range cases {
		got := byKey[tc.key]
		if got.ValueKind != tc.want {
			t.Fatalf("%s ValueKind = %q, want %q", tc.key, got.ValueKind, tc.want)
		}
		if !got.HasValue {
			t.Fatalf("%s HasValue = false, want true", tc.key)
		}
	}
}
