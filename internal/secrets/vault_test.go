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
