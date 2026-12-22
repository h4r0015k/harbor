package connectors

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"harbor/internal/model"
	"harbor/internal/secrets"
)

func TestExecuteHTTPBlocksRedirectsAndMultilineSecrets(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	t.Setenv("HARBOR_VAULT_KEY", "test-vault-key")

	vault, err := secrets.NewVault(t.TempDir())
	if err != nil {
		t.Fatalf("NewVault: %v", err)
	}
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:   "CLEAN_SECRET",
		Value: "top-secret-token-value",
		Env:   "work",
	}); err != nil {
		t.Fatalf("Create clean secret: %v", err)
	}
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:   "MULTILINE_SECRET",
		Value: "line1\nX-Injected: evil-secret",
		Env:   "work",
	}); err != nil {
		t.Fatalf("Create multiline secret: %v", err)
	}

	var redirectHit atomic.Bool
	targetSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		redirectHit.Store(true)
		_, _ = w.Write([]byte("redirected"))
	}))
	defer targetSrv.Close()

	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, targetSrv.URL, http.StatusFound)
	}))
	defer redirector.Close()

	_, code, err := ExecuteOutbound(context.Background(), model.ConnectorHook{
		ID:             "gchat",
		OutboundType:   "http",
		OutboundTarget: redirector.URL,
		SecretKeys:     []string{"CLEAN_SECRET"},
	}, vault, OutboundRequest{Action: "reply"})
	if err == nil || code != http.StatusFound {
		t.Fatalf("expected HTTP 302 refusal without following redirect, got code=%d err=%v", code, err)
	}
	if redirectHit.Load() {
		t.Fatal("HTTP redirect target was unexpectedly contacted (potential secret leak)")
	}

	_, _, err = ExecuteOutbound(context.Background(), model.ConnectorHook{
		ID:             "gchat",
		OutboundType:   "http",
		OutboundTarget: redirector.URL,
		SecretKeys:     []string{"MULTILINE_SECRET"},
	}, vault, OutboundRequest{Action: "reply"})
	if err == nil || !strings.Contains(err.Error(), "newline") || strings.Contains(err.Error(), "evil-secret") {
		t.Fatalf("expected safe newline rejection error without secret value leak, got: %v", err)
	}
}
