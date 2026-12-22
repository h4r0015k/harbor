package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"harbor/internal/model"
)

func TestHasCanaryPrefix(t *testing.T) {
	yes := []string{
		"Harbor: updated the handler.",
		"harbor: all tests pass",
		"**Harbor:** Done.",
		"[Harbor] Fixed the bug.",
		"  Harbor - checked config.",
		"Harbor— fixed the bug.",
		"Harbor：done.",
		"Harbor",
	}
	for _, msg := range yes {
		if !hasCanaryPrefix(msg) {
			t.Errorf("expected hasCanaryPrefix(%q) = true", msg)
		}
	}

	no := []string{
		"",
		"Updated the handler.",
		"Here is the Harbor change you asked for.",
		"HarborClient connected fine.",
		"Harbor123 failed.",
	}
	for _, msg := range no {
		if hasCanaryPrefix(msg) {
			t.Errorf("expected hasCanaryPrefix(%q) = false", msg)
		}
	}
}

func TestReadLastAssistantTextSkipsToolOnlyTurns(t *testing.T) {
	p := filepath.Join(t.TempDir(), "transcript.jsonl")
	lines := []string{
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"First reply"}]}}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Harbor: running check"}]}}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Bash"}]}}`,
	}
	if err := os.WriteFile(p, []byte(lines[0]+"\n"+lines[1]+"\n"+lines[2]+"\n"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	got, ok := readLastAssistantText(p)
	if !ok || got != "Harbor: running check" {
		t.Fatalf("readLastAssistantText = (%q, %v), want (%q, true)", got, ok, "Harbor: running check")
	}
}

func TestStopHookEvaluatesCanaryStateAndResetsOnPass(t *testing.T) {
	s, st := newTestServer(t, "")
	created, err := st.CreateAgent(model.CreateAgentInput{
		Name: "canary-check",
		Cwd:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	postStop := func(msg string) model.Agent {
		body, _ := json.Marshal(map[string]any{
			"hook_event_name":        "Stop",
			"last_assistant_message": msg,
		})
		req := httptest.NewRequest(http.MethodPost, "/api/hooks/"+created.ID, bytes.NewReader(body))
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("Stop hook status=%d body=%s", rec.Code, rec.Body.String())
		}
		var out model.Agent
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode Stop hook agent: %v", err)
		}
		return out
	}

	a1 := postStop("Harbor: initial response ok.")
	if a1.CanaryStatus != "ok" || a1.CanaryMisses != 0 {
		t.Fatalf("expected ok/0, got status=%q misses=%d", a1.CanaryStatus, a1.CanaryMisses)
	}

	a2 := postStop("Forgot the prefix here.")
	if a2.CanaryStatus != "missing" || a2.CanaryMisses != 1 {
		t.Fatalf("expected missing/1, got status=%q misses=%d", a2.CanaryStatus, a2.CanaryMisses)
	}

	a3 := postStop("Still missing the canary.")
	if a3.CanaryStatus != "missing" || a3.CanaryMisses != 2 {
		t.Fatalf("expected missing/2, got status=%q misses=%d", a3.CanaryStatus, a3.CanaryMisses)
	}

	a4 := postStop("Harbor: recovered now.")
	if a4.CanaryStatus != "ok" || a4.CanaryMisses != 0 {
		t.Fatalf("expected ok/0 after recovery, got status=%q misses=%d", a4.CanaryStatus, a4.CanaryMisses)
	}
}
