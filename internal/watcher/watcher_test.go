package watcher

import (
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"harbor/internal/model"
)

func TestWatcherDebouncesFileEdits(t *testing.T) {
	dir := t.TempDir()
	var calls atomic.Int32
	hitCh := make(chan string, 4)

	mgr, err := New(200*time.Millisecond, func(agentID string) {
		calls.Add(1)
		hitCh <- agentID
	})
	if err != nil {
		t.Fatalf("watcher.New: %v", err)
	}
	defer mgr.Close()

	mgr.SyncAgent(model.Agent{
		ID:  "watch-1",
		Cwd: dir,
		Targets: []model.WorkspaceTarget{
			{ID: "t1", Name: "root", Path: dir, Kind: model.TargetKindFolder},
		},
	})

	filePath := filepath.Join(dir, "sample.txt")
	for i := 0; i < 3; i++ {
		if err := os.WriteFile(filePath, []byte{byte('a' + i)}, 0o644); err != nil {
			t.Fatalf("WriteFile: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}

	select {
	case got := <-hitCh:
		if got != "watch-1" {
			t.Fatalf("agentID = %q, want watch-1", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for debounced watcher callback")
	}

	time.Sleep(250 * time.Millisecond)
	if n := calls.Load(); n != 1 {
		t.Fatalf("debounced callback fired %d times, want 1", n)
	}
}
