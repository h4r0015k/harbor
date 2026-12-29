package mcp

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"harbor/internal/events"
	"harbor/internal/model"
	"harbor/internal/store"
)

func TestSpawnAndListChildSessions(t *testing.T) {
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	parentDir := t.TempDir()
	extraRepo := t.TempDir()
	if err := os.Mkdir(filepath.Join(extraRepo, ".git"), 0o755); err != nil {
		t.Fatalf("mkdir .git: %v", err)
	}

	parent, err := st.CreateAgent(model.CreateAgentInput{
		Name:           "Epic Root",
		Cwd:            parentDir,
		Model:          "sonnet",
		PermissionMode: "plan",
	})
	if err != nil {
		t.Fatalf("CreateAgent parent: %v", err)
	}
	if _, err := st.UpsertPlan(parent.ID, model.AgentPlan{
		Title:   "Roll out webhooks",
		Summary: "Three independent services need updates.",
		Steps: []model.PlanStep{
			{ID: "step-1", Title: "Add retry worker", Status: "pending"},
		},
	}); err != nil {
		t.Fatalf("UpsertPlan: %v", err)
	}

	broker := events.NewBroker()
	subCh, unsub := broker.Subscribe()
	defer unsub()

	h := NewHandler(st, broker, nil, nil)
	var started []model.Agent
	h.SetSessionStarter(func(ag model.Agent) error {
		started = append(started, ag)
		return nil
	})

	mux := http.NewServeMux()
	mux.Handle("/mcp/agents/{id}", h)

	// 1. Spawn child with explicit target and includeParentContext
	rec := postRPC(t, mux, parent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_spawn_child_session",
			"arguments": map[string]any{
				"name":                 "JUNO-3333 retry",
				"initialPrompt":        "Implement webhook retries.",
				"targets":              []string{extraRepo},
				"includeParentContext": true,
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("spawn status=%d body=%s", rec.Code, rec.Body.String())
	}
	var rpcResp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &rpcResp); err != nil || rpcResp.Result.IsError {
		t.Fatalf("spawn tool error: err=%v body=%s", err, rec.Body.String())
	}

	var spawned struct {
		ID       string                  `json:"id"`
		ParentID string                  `json:"parentId"`
		Name     string                  `json:"name"`
		Targets  []model.WorkspaceTarget `json:"targets"`
	}
	if err := json.Unmarshal([]byte(rpcResp.Result.Content[0].Text), &spawned); err != nil {
		t.Fatalf("decode spawned output: %v", err)
	}
	if spawned.ParentID != parent.ID || len(spawned.Targets) != 2 {
		t.Fatalf("unexpected spawned child: %+v", spawned)
	}
	if len(started) != 1 || !strings.Contains(started[0].InitialPrompt, "[Parent context from \"Epic Root\"]") || !strings.Contains(started[0].InitialPrompt, "Implement webhook retries.") {
		t.Fatalf("expected SessionStarter to receive prompt with parent context, got %+v", started)
	}
	persisted, ok := st.GetAgent(spawned.ID)
	if !ok || persisted.InitialPrompt != "" {
		t.Fatalf("expected persisted InitialPrompt to be cleared after launch, got %+v", persisted)
	}

	select {
	case ev := <-subCh:
		if ev.Type != "agent.created" || ev.AgentID != spawned.ID {
			t.Fatalf("expected agent.created SSE event for %s, got %+v", spawned.ID, ev)
		}
	default:
		t.Fatalf("expected agent.created event to be published")
	}

	// 2. List child sessions
	listRec := postRPC(t, mux, parent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "harbor_list_child_sessions",
			"arguments": map[string]any{},
		},
	})
	if err := json.Unmarshal(listRec.Body.Bytes(), &rpcResp); err != nil || rpcResp.Result.IsError {
		t.Fatalf("list child sessions failed: %v %s", err, listRec.Body.String())
	}
	if !strings.Contains(rpcResp.Result.Content[0].Text, "JUNO-3333 retry") {
		t.Fatalf("expected child session in list, got %s", rpcResp.Result.Content[0].Text)
	}

	// 3. Reject invalid cwd
	badRec := postRPC(t, mux, parent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_spawn_child_session",
			"arguments": map[string]any{
				"name":          "bad-cwd",
				"initialPrompt": "hi",
				"cwd":           filepath.Join(parentDir, "does-not-exist"),
			},
		},
	})
	if err := json.Unmarshal(badRec.Body.Bytes(), &rpcResp); err != nil || !rpcResp.Result.IsError {
		t.Fatalf("expected invalid cwd error, got %s", badRec.Body.String())
	}

	// 4. Starter failure cleans up orphaned session
	beforeCount := len(st.ListAgents())
	h.SetSessionStarter(func(model.Agent) error {
		return errors.New("pty boom")
	})
	failRec := postRPC(t, mux, parent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_spawn_child_session",
			"arguments": map[string]any{
				"name":          "fail-launch",
				"initialPrompt": "hi",
			},
		},
	})
	if err := json.Unmarshal(failRec.Body.Bytes(), &rpcResp); err != nil || !rpcResp.Result.IsError {
		t.Fatalf("expected starter error, got %s", failRec.Body.String())
	}
	if len(st.ListAgents()) != beforeCount {
		t.Fatalf("expected failed spawn to delete orphan agent; count=%d want %d", len(st.ListAgents()), beforeCount)
	}

	// 5. Enforce 12-child limit
	h.SetSessionStarter(func(model.Agent) error { return nil })
	for i := 1; i < maxActiveChildSessions; i++ {
		r := postRPC(t, mux, parent.ID, map[string]any{
			"jsonrpc": "2.0",
			"id":      100 + i,
			"method":  "tools/call",
			"params": map[string]any{
				"name": "harbor_spawn_child_session",
				"arguments": map[string]any{
					"name":          fmt.Sprintf("child-%d", i),
					"initialPrompt": "work",
				},
			},
		})
		if err := json.Unmarshal(r.Body.Bytes(), &rpcResp); err != nil || rpcResp.Result.IsError {
			t.Fatalf("unexpected error creating child %d: %s", i, r.Body.String())
		}
	}
	overRec := postRPC(t, mux, parent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      999,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_spawn_child_session",
			"arguments": map[string]any{
				"name":          "child-13",
				"initialPrompt": "too many",
			},
		},
	})
	if err := json.Unmarshal(overRec.Body.Bytes(), &rpcResp); err != nil || !rpcResp.Result.IsError || !strings.Contains(rpcResp.Result.Content[0].Text, "limit reached") {
		t.Fatalf("expected child limit error, got %s", overRec.Body.String())
	}
}
