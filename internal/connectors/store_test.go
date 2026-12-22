package connectors

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"harbor/internal/model"
	"harbor/internal/secrets"
)

func TestHookLifecycleRoutingAndWaiters(t *testing.T) {
	mgr, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	hook, err := mgr.CreateHook(model.CreateConnectorInput{
		ID:                "gchat",
		Name:              "Work Google Chat",
		DefaultCwd:        t.TempDir(),
		DefaultMode:       "dispatch",
		AutoDispatchMatch: []string{"/claude", "500"},
		OutboundType:      "cli",
		OutboundTarget:    "cat",
	})
	if err != nil {
		t.Fatalf("CreateHook: %v", err)
	}
	if hook.Token == "" || !mgr.VerifyToken("gchat", hook.Token) {
		t.Fatalf("expected generated token to verify cleanly")
	}
	if mgr.VerifyToken("gchat", "wrong-token") {
		t.Fatalf("wrong token unexpectedly verified")
	}

	// Token is masked on ListHooks, revealed once on RotateToken.
	list := mgr.ListHooks()
	if len(list) != 1 || list[0].Token != "" || list[0].TokenPreview == "" {
		t.Fatalf("unexpected public hook list: %+v", list)
	}
	rotated, err := mgr.RotateToken("gchat")
	if err != nil || rotated.Token == hook.Token {
		t.Fatalf("RotateToken failed or did not change token: err=%v", err)
	}
	if mgr.VerifyToken("gchat", hook.Token) || !mgr.VerifyToken("gchat", rotated.Token) {
		t.Fatalf("rotated token verification mismatch")
	}

	// Auto-dispatch matching + payload override rules.
	if !ShouldAutoDispatch(hook, model.InboundHookInput{Title: "Checkout 500 error", Body: "seeing errors"}) {
		t.Fatalf("expected matching keyword to auto-dispatch")
	}
	if ShouldAutoDispatch(hook, model.InboundHookInput{Title: "Lunch", Body: "burritos?"}) {
		t.Fatalf("did not expect non-matching message to auto-dispatch")
	}
	if !ShouldAutoDispatch(hook, model.InboundHookInput{Body: "lunch?", Mode: "dispatch"}) {
		t.Fatalf("expected explicit dispatch override to win")
	}
	if ShouldAutoDispatch(hook, model.InboundHookInput{Body: "/claude deploy", Mode: "inbox"}) {
		t.Fatalf("expected explicit inbox override to suppress auto-dispatch")
	}

	// Inbox persistence and thread-linked session lookup.
	item, err := mgr.AddInboxItem(hook, model.InboundHookInput{
		ExternalID: "thread-abc",
		Sender:     "Arjun",
		Body:       "Checkout 500",
	})
	if err != nil {
		t.Fatalf("AddInboxItem: %v", err)
	}
	if _, err := mgr.UpdateInboxItem(item.ID, "dispatched", "agent-123", "Checkout 500"); err != nil {
		t.Fatalf("UpdateInboxItem: %v", err)
	}
	if got := mgr.FindLinkedAgent("gchat", "thread-abc"); got != "agent-123" {
		t.Fatalf("FindLinkedAgent = %q, want agent-123", got)
	}

	// Outbox + waiter resolution.
	outItem, err := mgr.CreateOutboxItem(model.ConnectorOutboxItem{
		HookID: "gchat",
		Action: "reply",
	})
	if err != nil {
		t.Fatalf("CreateOutboxItem: %v", err)
	}
	ch := mgr.RegisterWaiter(outItem.ID)
	updated, err := mgr.UpdateOutboxItem(outItem.ID, "sent", "ok", "", nil)
	if err != nil {
		t.Fatalf("UpdateOutboxItem: %v", err)
	}
	mgr.ResolveWaiter(outItem.ID, PushResolution{Item: updated})
	select {
	case res := <-ch:
		if res.Item.Status != "sent" {
			t.Fatalf("waiter got %+v", res)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for outbox resolution")
	}
}

func TestExecuteOutboundCLIAndHTTPWithSecretRedaction(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	t.Setenv("HARBOR_VAULT_KEY", "vault-master-secret")

	vault, err := secrets.NewVault(t.TempDir())
	if err != nil {
		t.Fatalf("NewVault: %v", err)
	}
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:   "GCHAT_TOKEN",
		Value: "super-secret-gchat-xyz",
		Env:   "work",
	}); err != nil {
		t.Fatalf("Create secret: %v", err)
	}

	cliHook := model.ConnectorHook{
		ID:             "gchat",
		OutboundType:   "cli",
		OutboundTarget: `printf "tok=%s vault=%s payload=" "$HARBOR_SECRET_GCHAT_TOKEN" "$HARBOR_VAULT_KEY" && cat`,
		SecretKeys:     []string{"GCHAT_TOKEN"},
	}
	out, code, err := ExecuteOutbound(context.Background(), cliHook, vault, OutboundRequest{
		Action:  "reply",
		Payload: map[string]any{"body": "Fixed on dev1"},
	})
	if err != nil || code != 0 {
		t.Fatalf("ExecuteOutbound CLI failed: code=%d err=%v out=%q", code, err, out)
	}
	if want := "tok=[REDACTED] vault="; !containsAll(out, want, "Fixed on dev1") || containsAll(out, "super-secret-gchat-xyz") || containsAll(out, "vault-master-secret") {
		t.Fatalf("unexpected scrubbed CLI output: %q", out)
	}

	var gotHeader string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotHeader = r.Header.Get("X-Harbor-Secret-GCHAT-TOKEN")
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &gotBody)
		_, _ = w.Write([]byte("echo super-secret-gchat-xyz ok"))
	}))
	defer srv.Close()

	httpHook := model.ConnectorHook{
		ID:             "mail",
		OutboundType:   "http",
		OutboundTarget: srv.URL,
		SecretKeys:     []string{"GCHAT_TOKEN"},
	}
	res := TestOutbound(context.Background(), httpHook, vault)
	if !res.OK || gotHeader != "super-secret-gchat-xyz" || gotBody["test"] != true {
		t.Fatalf("unexpected HTTP test result: res=%+v header=%q body=%v", res, gotHeader, gotBody)
	}
	if res.Output != "echo [REDACTED] ok" {
		t.Fatalf("expected HTTP response to be redacted, got %q", res.Output)
	}
}

func containsAll(s string, subs ...string) bool {
	for _, sub := range subs {
		found := len(sub) == 0 || (len(s) >= len(sub) && indexString(s, sub) >= 0)
		if !found {
			return false
		}
	}
	return true
}

func indexString(s, sep string) int {
	for i := 0; i+len(sep) <= len(s); i++ {
		if s[i:i+len(sep)] == sep {
			return i
		}
	}
	return -1
}

func TestOutboxClaimFailIfPendingAndDeleteHookWaiter(t *testing.T) {
	mgr, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	hook, err := mgr.CreateHook(model.CreateConnectorInput{
		ID:             "gchat",
		Name:           "Google Chat",
		OutboundType:   "cli",
		OutboundTarget: "cat",
	})
	if err != nil {
		t.Fatalf("CreateHook: %v", err)
	}

	out1, err := mgr.CreateOutboxItem(model.ConnectorOutboxItem{
		HookID:  hook.ID,
		Action:  "reply",
		Payload: map[string]any{"body": "hello"},
	})
	if err != nil {
		t.Fatalf("CreateOutboxItem: %v", err)
	}

	// Verify ListOutbox clones maps so external mutations do not corrupt stored items.
	listed := mgr.ListOutbox()
	listed[0].Payload["body"] = "mutated"
	reloaded, ok := mgr.GetOutboxItem(out1.ID)
	if !ok || reloaded.Payload["body"] != "hello" {
		t.Fatalf("expected stored payload to remain isolated from caller mutations, got %+v", reloaded.Payload)
	}

	// ClaimOutboxItem is atomic: second concurrent claim returns ErrConflict.
	claimed, err := mgr.ClaimOutboxItem(out1.ID, "pending", "sending")
	if err != nil || claimed.Status != "sending" {
		t.Fatalf("ClaimOutboxItem failed: item=%+v err=%v", claimed, err)
	}
	if _, err := mgr.ClaimOutboxItem(out1.ID, "pending", "sending"); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict on second claim, got %v", err)
	}
	// FailOutboxIfPending must not clobber an in-flight sending item.
	if _, updated := mgr.FailOutboxIfPending(out1.ID, "timeout"); updated {
		t.Fatalf("did not expect FailOutboxIfPending to overwrite sending item")
	}

	// DeleteHook fails remaining pending outbox items and resolves waiters immediately.
	out2, err := mgr.CreateOutboxItem(model.ConnectorOutboxItem{
		HookID: hook.ID,
		Action: "reply",
	})
	if err != nil {
		t.Fatalf("CreateOutboxItem 2: %v", err)
	}
	waitCh := mgr.RegisterWaiter(out2.ID)
	cancelled, err := mgr.DeleteHook(hook.ID)
	if err != nil {
		t.Fatalf("DeleteHook: %v", err)
	}
	if len(cancelled) != 1 || cancelled[0].ID != out2.ID || cancelled[0].Status != "failed" {
		t.Fatalf("unexpected cancelled items on DeleteHook: %+v", cancelled)
	}
	select {
	case res := <-waitCh:
		if res.Err == nil || res.Item.Status != "failed" {
			t.Fatalf("expected failed resolution on hook deletion, got %+v", res)
		}
	case <-time.After(time.Second):
		t.Fatal("DeleteHook did not wake pending waiter")
	}
}

func TestInboxUTF8TruncationAndMapIsolation(t *testing.T) {
	mgr, err := NewManager(t.TempDir())
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	hook, err := mgr.CreateHook(model.CreateConnectorInput{
		ID:   "mail",
		Name: "Mail",
	})
	if err != nil {
		t.Fatalf("CreateHook: %v", err)
	}
	longUTF8 := strings.Repeat("🔥é", 50)
	inb, err := mgr.AddInboxItem(hook, model.InboundHookInput{
		Body:     longUTF8,
		Metadata: map[string]any{"from": "user@example.com"},
	})
	if err != nil {
		t.Fatalf("AddInboxItem: %v", err)
	}
	if !utf8.ValidString(inb.Title) {
		t.Fatalf("truncated title is invalid UTF-8: %q", inb.Title)
	}
	if len([]rune(inb.Title)) > 80 {
		t.Fatalf("expected rune length <= 80, got %d", len([]rune(inb.Title)))
	}

	items := mgr.ListInbox("mail", "")
	items[0].Metadata["from"] = "mutated"
	got, ok := mgr.GetInboxItem(inb.ID)
	if !ok || got.Metadata["from"] != "user@example.com" {
		t.Fatalf("expected stored inbox metadata to remain isolated, got %+v", got.Metadata)
	}
}
