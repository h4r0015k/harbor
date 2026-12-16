package terminal

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"harbor/internal/model"
)

func TestRingBufferWrap(t *testing.T) {
	r := newRingBuffer(8)
	if got := r.Bytes(); got != nil {
		t.Fatalf("empty Bytes() = %q, want nil", got)
	}

	r.Write([]byte("abcd"))
	if got := string(r.Bytes()); got != "abcd" {
		t.Fatalf("before wrap = %q, want %q", got, "abcd")
	}

	r.Write([]byte("efghij"))
	if got := string(r.Bytes()); got != "cdefghij" {
		t.Fatalf("after wrap = %q, want %q", got, "cdefghij")
	}

	r.Write([]byte("0123456789xyz"))
	if got := string(r.Bytes()); got != "56789xyz" {
		t.Fatalf("overwrite > cap = %q, want %q", got, "56789xyz")
	}
}

func TestManagerShellPTY(t *testing.T) {
	var exitCount atomic.Int32
	mgr := NewManager(Options{
		Command:   "/bin/sh",
		HarborURL: "http://127.0.0.1:7777",
		OnExit: func(_ string, _ error) {
			exitCount.Add(1)
		},
	})
	defer mgr.CloseAll()

	missingDir := filepath.Join(t.TempDir(), "does-not-exist")
	if _, err := mgr.Ensure(model.Agent{ID: "bad", Cwd: missingDir}); !errors.Is(err, ErrInvalidCwd) {
		t.Fatalf("Ensure(missing) = %v, want ErrInvalidCwd", err)
	}

	workDir := t.TempDir()
	agent := model.Agent{
		ID:   "sh-1",
		Name: "shell-test",
		Cwd:  workDir,
		Targets: []model.WorkspaceTarget{
			{ID: "t1", Name: "root", Path: workDir, Kind: model.TargetKindFolder},
		},
	}

	// Concurrent Ensure calls for the same agent must share one PTY session.
	const callers = 5
	sessions := make([]*Session, callers)
	errs := make([]error, callers)
	var wg sync.WaitGroup
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			sessions[idx], errs[idx] = mgr.Ensure(agent)
		}(i)
	}
	wg.Wait()

	for i := 0; i < callers; i++ {
		if errs[i] != nil {
			t.Fatalf("concurrent Ensure[%d]: %v", i, errs[i])
		}
		if sessions[i] != sessions[0] {
			t.Fatalf("concurrent Ensure[%d] returned distinct session pointer", i)
		}
	}
	sess := sessions[0]

	if err := sess.Resize(100, 32); err != nil {
		t.Fatalf("Resize: %v", err)
	}

	_, ch1, unsub1 := sess.Subscribe()
	defer unsub1()

	if err := mgr.Write(agent.ID, []byte("echo hello-harbor\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}

	var buf bytes.Buffer
	deadline := time.After(3 * time.Second)
	for !strings.Contains(buf.String(), "hello-harbor") {
		select {
		case chunk, ok := <-ch1:
			if !ok {
				t.Fatalf("channel closed before output; got %q", buf.String())
			}
			buf.Write(chunk)
		case <-deadline:
			t.Fatalf("timed out waiting for PTY echo; got %q", buf.String())
		}
	}

	// Late subscriber receives scrollback snapshot containing hello-harbor.
	snap, _, unsub2 := sess.Subscribe()
	unsub2()
	if !strings.Contains(string(snap), "hello-harbor") {
		t.Fatalf("late snapshot %q missing hello-harbor", string(snap))
	}

	// Natural exit fires OnExit once.
	if err := mgr.Write(agent.ID, []byte("exit 0\n")); err != nil {
		t.Fatalf("Write exit: %v", err)
	}
	waitDeadline := time.After(2 * time.Second)
	for exitCount.Load() == 0 {
		select {
		case <-waitDeadline:
			t.Fatal("timed out waiting for OnExit on natural shell exit")
		default:
			time.Sleep(10 * time.Millisecond)
		}
	}

	// Intentional CloseSession should NOT invoke OnExit.
	agent2 := model.Agent{ID: "sh-2", Name: "close-test", Cwd: workDir}
	if _, err := mgr.Ensure(agent2); err != nil {
		t.Fatalf("Ensure(sh-2): %v", err)
	}
	before := exitCount.Load()
	mgr.CloseSession(agent2.ID)
	time.Sleep(50 * time.Millisecond)
	if after := exitCount.Load(); after != before {
		t.Fatalf("intentional CloseSession triggered OnExit (%d -> %d)", before, after)
	}
}

func TestBuildClaudeConfigLiteralHookURL(t *testing.T) {
	agentID := "agent-literal-hook-test"
	defer CleanupClaudeConfig(agentID)

	mcpPath, settingsPath, err := ensureClaudeConfig(agentID, "http://127.0.0.1:7777/")
	if err != nil {
		t.Fatalf("ensureClaudeConfig: %v", err)
	}

	mcpRaw, err := os.ReadFile(mcpPath)
	if err != nil {
		t.Fatalf("read mcp.json: %v", err)
	}
	if !strings.Contains(string(mcpRaw), "http://127.0.0.1:7777/mcp/agents/"+agentID) {
		t.Fatalf("mcp.json missing agent endpoint: %s", string(mcpRaw))
	}

	settingsRaw, err := os.ReadFile(settingsPath)
	if err != nil {
		t.Fatalf("read settings.json: %v", err)
	}
	settingsStr := string(settingsRaw)
	if !strings.Contains(settingsStr, "http://127.0.0.1:7777/api/hooks/"+agentID) {
		t.Fatalf("settings.json missing literal hook URL: %s", settingsStr)
	}
	if !strings.Contains(settingsStr, `"SessionStart"`) || !strings.Contains(settingsStr, `"UserPromptSubmit"`) {
		t.Fatalf("settings.json missing SessionStart or UserPromptSubmit hooks: %s", settingsStr)
	}
	if !strings.Contains(settingsStr, "/api/hooks/"+agentID+"?claude=1") {
		t.Fatalf("settings.json missing ?claude=1 hook URL: %s", settingsStr)
	}
	if !strings.Contains(settingsStr, `"mcp__harbor__harbor_submit_plan"`) {
		t.Fatalf("settings.json missing pre-allowed Harbor MCP tool: %s", settingsStr)
	}
	if strings.Contains(settingsStr, "$HARBOR_AGENT_ID") || strings.Contains(settingsStr, `\u003e`) {
		t.Fatalf("settings.json should bake literal URL and avoid HTML escaping: %s", settingsStr)
	}

	CleanupClaudeConfig(agentID)
	if _, err := os.Stat(claudeConfigDir(agentID)); !os.IsNotExist(err) {
		t.Fatalf("expected CleanupClaudeConfig to remove directory, stat err=%v", err)
	}
}

func TestBuildCommandArgsIncludesResumePermissionAndPrompt(t *testing.T) {
	workDir := t.TempDir()
	agent := model.Agent{
		ID:              "agent-resume-test",
		Name:            "resume",
		Cwd:             workDir,
		ClaudeSessionID: "sess-1234-5678",
		PermissionMode:  "plan",
		InitialPrompt:   "Audit auth",
	}
	defer CleanupClaudeConfig(agent.ID)

	args := buildCommandArgs("claude", "http://127.0.0.1:7777", agent, true)
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "--resume sess-1234-5678") {
		t.Fatalf("expected --resume sess-1234-5678 in args, got: %q", joined)
	}
	if strings.Contains(joined, "--permission-mode") || strings.Contains(joined, "Audit auth") {
		t.Fatalf("did not expect fresh-session permission/prompt when resuming: %q", joined)
	}

	agent.ClaudeSessionID = ""
	argsFresh := buildCommandArgs("claude", "http://127.0.0.1:7777", agent, true)
	joinedFresh := strings.Join(argsFresh, " ")
	if strings.Contains(joinedFresh, "--resume") {
		t.Fatalf("did not expect --resume when ClaudeSessionID is empty: %v", argsFresh)
	}
	if !strings.Contains(joinedFresh, "--permission-mode plan") {
		t.Fatalf("expected --permission-mode plan in args, got: %q", joinedFresh)
	}
	if len(argsFresh) == 0 || argsFresh[len(argsFresh)-1] != "Audit auth" {
		t.Fatalf("expected initial prompt as final arg, got: %v", argsFresh)
	}

	argsRestartNoPrompt := buildCommandArgs("claude", "http://127.0.0.1:7777", agent, false)
	if len(argsRestartNoPrompt) > 0 && argsRestartNoPrompt[len(argsRestartNoPrompt)-1] == "Audit auth" {
		t.Fatalf("did not expect initial prompt when includeInitialPrompt=false: %v", argsRestartNoPrompt)
	}
}

func TestBuildCommandArgsInitialPromptAfterAddDir(t *testing.T) {
	workDir := t.TempDir()
	extraDir := t.TempDir()
	agent := model.Agent{
		ID:            "agent-add-dir-prompt",
		Name:          "child",
		Cwd:           workDir,
		InitialPrompt: "Implement child task",
		Targets: []model.WorkspaceTarget{
			{ID: "t1", Name: "root", Path: workDir, Kind: model.TargetKindFolder},
			{ID: "t2", Name: "extra", Path: extraDir, Kind: model.TargetKindRepo},
		},
	}
	defer CleanupClaudeConfig(agent.ID)

	args := buildCommandArgs("claude", "http://127.0.0.1:7777", agent, true)
	if len(args) < 4 {
		t.Fatalf("expected --add-dir and -- prompt in args, got: %v", args)
	}
	if !strings.Contains(strings.Join(args, " "), "--add-dir "+extraDir) {
		t.Fatalf("expected --add-dir %s in args, got: %v", extraDir, args)
	}
	if args[len(args)-2] != "--" || args[len(args)-1] != "Implement child task" {
		t.Fatalf("expected final args [-- %q], got: %v", "Implement child task", args)
	}
}

func TestRingBufferTrimsPartialUTF8OnWrap(t *testing.T) {
	rb := newRingBuffer(10)
	rb.Write([]byte("abcde"))
	// Writing 3-byte UTF-8 checkmark repeatedly wraps right across a rune boundary
	rb.Write([]byte("✓✓✓✓"))
	got := rb.Bytes()
	if len(got) == 0 {
		t.Fatalf("expected non-empty wrapped ring buffer")
	}
	if (got[0] & 0xC0) == 0x80 {
		t.Fatalf("expected wrapped ring buffer not to start with UTF-8 continuation byte, got %x", got)
	}
}
