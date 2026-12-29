package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"harbor/internal/model"
)

func TestAgentRecencyOrderingAndPersistence(t *testing.T) {
	dataPath := filepath.Join(t.TempDir(), "state.json")
	st, err := New(dataPath)
	if err != nil {
		t.Fatalf("New store: %v", err)
	}

	agA, err := st.CreateAgent(model.CreateAgentInput{Name: "alpha", Cwd: "/tmp"})
	if err != nil {
		t.Fatalf("CreateAgent A: %v", err)
	}
	agB, err := st.CreateAgent(model.CreateAgentInput{Name: "beta", Cwd: "/tmp"})
	if err != nil {
		t.Fatalf("CreateAgent B: %v", err)
	}
	agC, err := st.CreateAgent(model.CreateAgentInput{Name: "gamma", Cwd: "/tmp"})
	if err != nil {
		t.Fatalf("CreateAgent C: %v", err)
	}

	list := st.ListAgents()
	if len(list) != 3 || list[0].ID != agC.ID || list[1].ID != agB.ID || list[2].ID != agA.ID {
		t.Fatalf("unexpected initial order: got [%s, %s, %s], want [%s, %s, %s]",
			list[0].ID, list[1].ID, list[2].ID, agC.ID, agB.ID, agA.ID)
	}
	for _, a := range list {
		if a.LastUsedAt == "" || a.UpdatedAt == "" || a.UpdatedAt == "just now" {
			t.Fatalf("expected real ISO timestamps on created agent %s, got updatedAt=%q lastUsedAt=%q", a.ID, a.UpdatedAt, a.LastUsedAt)
		}
		if parseAgentTimestamp(a.LastUsedAt).IsZero() || parseAgentTimestamp(a.UpdatedAt).IsZero() {
			t.Fatalf("expected RFC3339 timestamps on agent %s, got updatedAt=%q lastUsedAt=%q", a.ID, a.UpdatedAt, a.LastUsedAt)
		}
	}

	// Touching A (currently bottom) promotes it to top.
	touchedA, changed, err := st.TouchAgent(agA.ID, 5*time.Second)
	if err != nil || !changed {
		t.Fatalf("TouchAgent(A): changed=%v err=%v", changed, err)
	}
	list = st.ListAgents()
	if list[0].ID != agA.ID || list[1].ID != agC.ID || list[2].ID != agB.ID {
		t.Fatalf("expected [A, C, B] after TouchAgent(A), got [%s, %s, %s]", list[0].ID, list[1].ID, list[2].ID)
	}

	// Touching A again within minInterval while already top is throttled (no-op).
	_, changedAgain, err := st.TouchAgent(agA.ID, 5*time.Second)
	if err != nil || changedAgain {
		t.Fatalf("expected throttled no-op on already-top agent A, got changed=%v err=%v", changedAgain, err)
	}

	// Touching B (not top) promotes immediately even with a large minInterval.
	touchedB, changedB, err := st.TouchAgent(agB.ID, 15*time.Second)
	if err != nil || !changedB {
		t.Fatalf("expected immediate TouchAgent(B) when not top, got changed=%v err=%v", changedB, err)
	}
	list = st.ListAgents()
	if list[0].ID != agB.ID || list[1].ID != agA.ID || list[2].ID != agC.ID {
		t.Fatalf("expected [B, A, C] after TouchAgent(B), got [%s, %s, %s]", list[0].ID, list[1].ID, list[2].ID)
	}

	// Background target diff stat updates should NOT bump LastUsedAt or reorder MRU.
	prevCLastUsed := agC.LastUsedAt
	updatedC, statChanged := st.UpdateTargetStats(agC.ID, []model.DiffFile{
		{
			TargetID:  agC.Targets[0].ID,
			Path:      "main.go",
			Additions: 5,
			Deletions: 1,
		},
	}, nil)
	if !statChanged {
		t.Fatalf("expected UpdateTargetStats to report change")
	}
	if updatedC.LastUsedAt != prevCLastUsed {
		t.Fatalf("UpdateTargetStats should not change LastUsedAt: got %q, want %q", updatedC.LastUsedAt, prevCLastUsed)
	}
	if updatedC.UpdatedAt == agC.UpdatedAt {
		t.Fatalf("expected UpdateTargetStats to refresh UpdatedAt")
	}
	list = st.ListAgents()
	if list[0].ID != agB.ID || list[1].ID != agA.ID || list[2].ID != agC.ID {
		t.Fatalf("UpdateTargetStats must not scramble MRU order: got [%s, %s, %s]", list[0].ID, list[1].ID, list[2].ID)
	}

	// Reload from disk and verify MRU order and timestamps persist.
	reloaded, err := New(dataPath)
	if err != nil {
		t.Fatalf("reload store: %v", err)
	}
	reloadedList := reloaded.ListAgents()
	if len(reloadedList) != 3 || reloadedList[0].ID != agB.ID || reloadedList[1].ID != agA.ID || reloadedList[2].ID != agC.ID {
		t.Fatalf("unexpected reloaded order: got [%s, %s, %s]", reloadedList[0].ID, reloadedList[1].ID, reloadedList[2].ID)
	}
	if reloadedList[0].LastUsedAt != touchedB.LastUsedAt || reloadedList[1].LastUsedAt != touchedA.LastUsedAt {
		t.Fatalf("reloaded LastUsedAt mismatch: got (%q, %q), want (%q, %q)",
			reloadedList[0].LastUsedAt, reloadedList[1].LastUsedAt, touchedB.LastUsedAt, touchedA.LastUsedAt)
	}
}

func TestLegacyStateBackfillFromActivityAndHistory(t *testing.T) {
	dir := t.TempDir()
	dataPath := filepath.Join(dir, "state.json")

	legacyState := map[string]any{
		"agents": []map[string]any{
			{
				"id":        "agent-older",
				"name":      "Older Session",
				"cwd":       "/tmp",
				"targets":   []any{},
				"status":    "idle",
				"updatedAt": "just now",
			},
			{
				"id":        "agent-newer",
				"name":      "Newer Session",
				"cwd":       "/tmp",
				"targets":   []any{},
				"status":    "idle",
				"updatedAt": "just now",
			},
		},
	}
	rawState, err := json.Marshal(legacyState)
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(dataPath, rawState, 0o600); err != nil {
		t.Fatalf("write state.json: %v", err)
	}

	olderTime := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
	actLine := `{"ts":"` + olderTime.Format(time.RFC3339) + `","kind":"session_started","agentId":"agent-older"}` + "\n"
	if err := os.WriteFile(filepath.Join(dir, "activity.jsonl"), []byte(actLine), 0o600); err != nil {
		t.Fatalf("write activity.jsonl: %v", err)
	}

	histDir := filepath.Join(dir, "history")
	if err := os.MkdirAll(histDir, 0o755); err != nil {
		t.Fatalf("mkdir history: %v", err)
	}
	histPath := filepath.Join(histDir, "agent-newer.json")
	if err := os.WriteFile(histPath, []byte("[]\n"), 0o600); err != nil {
		t.Fatalf("write history file: %v", err)
	}
	newerTime := time.Now().UTC().Add(-2 * time.Hour).Truncate(time.Second)
	if err := os.Chtimes(histPath, newerTime, newerTime); err != nil {
		t.Fatalf("chtimes history file: %v", err)
	}

	st, err := New(dataPath)
	if err != nil {
		t.Fatalf("New store with backfill: %v", err)
	}

	list := st.ListAgents()
	if len(list) != 2 || list[0].ID != "agent-newer" || list[1].ID != "agent-older" {
		t.Fatalf("expected [agent-newer, agent-older], got [%s, %s]", list[0].ID, list[1].ID)
	}
	for _, a := range list {
		if a.LastUsedAt == "" || parseAgentTimestamp(a.LastUsedAt).IsZero() {
			t.Fatalf("expected backfilled LastUsedAt on %s, got %q", a.ID, a.LastUsedAt)
		}
		if a.UpdatedAt == "just now" || parseAgentTimestamp(a.UpdatedAt).IsZero() {
			t.Fatalf("expected legacy 'just now' UpdatedAt replaced on %s, got %q", a.ID, a.UpdatedAt)
		}
	}
}
