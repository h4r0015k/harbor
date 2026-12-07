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

	// Longest-first replacement; skips URLs and short strings (<6).
	redacted := v.Redact("long=1234$AaG00_ext short=1234$AaG00 url=https://api.dev3.example/v1 pin=1234")
	want := "long=[REDACTED:ADMIN_PASS_LONG] short=[REDACTED:ADMIN_PASS] url=https://api.dev3.example/v1 pin=1234"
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
