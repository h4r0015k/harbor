package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"harbor/internal/model"
)

func TestParseUnifiedDiff(t *testing.T) {
	raw := `diff --git a/main.go b/main.go
index 1234567..89abcde 100644
--- a/main.go
+++ b/main.go
@@ -10,3 +10,4 @@ func main() {
 	fmt.Println("hi")
-	oldCall()
+	newCall()
+	extraCall()
diff --git a/old.txt b/new.txt
similarity index 100%
rename from old.txt
rename to new.txt
diff --git a/logo.png b/logo.png
Binary files a/logo.png and b/logo.png differ
`
	files := ParseUnifiedDiff(raw, "t1", "api", "main", "sub/")
	if len(files) != 3 {
		t.Fatalf("len(files) = %d, want 3", len(files))
	}

	if files[0].Path != "sub/main.go" || files[0].Additions != 2 || files[0].Deletions != 1 {
		t.Fatalf("file[0] = %+v", files[0])
	}
	if len(files[0].Hunks) != 1 || len(files[0].Hunks[0].Lines) != 4 {
		t.Fatalf("file[0] hunks = %+v", files[0].Hunks)
	}
	if files[1].Status != "renamed" || files[1].Path != "sub/new.txt" {
		t.Fatalf("file[1] = %+v", files[1])
	}
	if files[2].Path != "sub/logo.png" || !files[2].Binary || len(files[2].Hunks) != 0 {
		t.Fatalf("file[2] = %+v", files[2])
	}
}

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
	}
}

func initGitRepo(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", dir, err)
	}
	runGit(t, dir, "init", "-b", "main")
	runGit(t, dir, "config", "user.email", "test@example.com")
	runGit(t, dir, "config", "user.name", "Test User")
}

func TestCollectAgentDiffsRealRepoAndSessionIsolation(t *testing.T) {
	workspace := t.TempDir()
	repoA := filepath.Join(workspace, "restapi")
	repoB := filepath.Join(workspace, "sibling")
	initGitRepo(t, repoA)
	initGitRepo(t, repoB)

	fileA := filepath.Join(repoA, "app.js")
	otherInA := filepath.Join(repoA, "other.js")
	fileB := filepath.Join(repoB, "lib.js")
	for p, body := range map[string]string{
		fileA:    "line1\nline2\n",
		otherInA: "a\nb\n",
		fileB:    "x\ny\n",
	} {
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatalf("write %s: %v", p, err)
		}
	}
	runGit(t, repoA, "add", "app.js", "other.js")
	runGit(t, repoA, "commit", "-m", "init")
	runGit(t, repoB, "add", "lib.js")
	runGit(t, repoB, "commit", "-m", "init")

	runGit(t, repoA, "checkout", "-b", "feat/branch-test")
	if err := os.WriteFile(fileA, []byte("line1\nbranch-line\n"), 0o644); err != nil {
		t.Fatalf("write branch edit: %v", err)
	}
	runGit(t, repoA, "add", "app.js")
	runGit(t, repoA, "commit", "-m", "branch edit")

	// Dirty changes across both files in repoA plus sibling repoB
	if err := os.WriteFile(fileA, []byte("line1\nworking-line\n"), 0o644); err != nil {
		t.Fatalf("write working: %v", err)
	}
	if err := os.WriteFile(otherInA, []byte("a\nchanged-by-other-session\n"), 0o644); err != nil {
		t.Fatalf("write otherInA: %v", err)
	}
	if err := os.WriteFile(filepath.Join(repoA, "notes.txt"), []byte("new file\n"), 0o644); err != nil {
		t.Fatalf("write untracked: %v", err)
	}
	if err := os.WriteFile(fileB, []byte("x\ndirty-sibling\n"), 0o644); err != nil {
		t.Fatalf("write fileB: %v", err)
	}

	// Empty TouchedRepos starts clean (0 files) in session scope
	agent := model.Agent{
		ID:   "a1",
		Name: "dev",
		Cwd:  workspace,
		Targets: []model.WorkspaceTarget{
			{ID: "t1", Name: "dev", Path: workspace, Kind: model.TargetKindFolder, BaseBranch: "main"},
		},
	}

	emptySession, hasReal, _ := CollectAgentDiffs(context.Background(), agent, model.DiffModeWorking, model.DiffScopeSession)
	if !hasReal || len(emptySession) != 0 {
		t.Fatalf("empty session diffs = %+v (hasReal=%v), want 0 files", emptySession, hasReal)
	}

	// Workspace scope still discovers both child repos
	wsFiles, hasReal, _ := CollectAgentDiffs(context.Background(), agent, model.DiffModeWorking, model.DiffScopeWorkspace)
	if !hasReal || len(wsFiles) != 4 {
		t.Fatalf("workspace files = %d, want 4 (%+v)", len(wsFiles), wsFiles)
	}

	// Recording only app.js + notes.txt in repoA isolates out other.js and repoB
	agent.TouchedRepos = map[string]model.SessionRepoTouch{
		repoA: {Files: []string{"app.js", "notes.txt"}},
	}
	agent.Targets = append(agent.Targets, model.WorkspaceTarget{
		ID: "t2", Name: "restapi", Path: repoA, Kind: model.TargetKindRepo, BaseBranch: "main",
	})
	sessionFiles, _, branches := CollectAgentDiffs(context.Background(), agent, model.DiffModeWorking, model.DiffScopeSession)
	if len(sessionFiles) != 2 {
		t.Fatalf("session files = %d, want 2 (%+v)", len(sessionFiles), sessionFiles)
	}
	if branches["t2"] != "feat/branch-test" {
		t.Fatalf("branch = %q, want feat/branch-test", branches["t2"])
	}
	for _, f := range sessionFiles {
		if strings.Contains(f.Path, "other.js") || strings.Contains(f.Path, "lib.js") {
			t.Fatalf("leaked unrelated file %+v", f)
		}
	}

	// Branch mode stays isolated to touched files
	branchFiles, _, _ := CollectAgentDiffs(context.Background(), agent, model.DiffModeBranch, model.DiffScopeSession)
	if len(branchFiles) != 1 || branchFiles[0].Path != "app.js" {
		t.Fatalf("branch files = %+v, want only app.js", branchFiles)
	}
}

func TestResolveRepoFileAndBashDeltaSnapshot(t *testing.T) {
	workspace := t.TempDir()
	repo := filepath.Join(workspace, "svc")
	initGitRepo(t, repo)

	if err := os.WriteFile(filepath.Join(repo, "pre.go"), []byte("package svc\n"), 0o644); err != nil {
		t.Fatalf("write pre.go: %v", err)
	}
	runGit(t, repo, "add", "pre.go")
	runGit(t, repo, "commit", "-m", "init")

	// Resolve existing nested file relative to workspace
	root, rel, ok := ResolveRepoFile(filepath.Join("svc", "sub", "new.go"), workspace)
	if !ok || root != repo || rel != "sub/new.go" {
		t.Fatalf("ResolveRepoFile = (%q, %q, %v), want (%q, %q, true)", root, rel, ok, repo, "sub/new.go")
	}

	// Resolve directory gives empty relPath
	dirRoot, dirRel, ok := ResolveRepoFile(repo, "")
	if !ok || dirRoot != repo || dirRel != "" {
		t.Fatalf("ResolveRepoFile(dir) = (%q, %q, %v)", dirRoot, dirRel, ok)
	}

	// Pre-existing dirty file stays ignored after Bash modifies another file
	if err := os.WriteFile(filepath.Join(repo, "pre.go"), []byte("package svc\n// pre-existing\n"), 0o644); err != nil {
		t.Fatalf("modify pre.go: %v", err)
	}
	before := SnapshotRepoDirty(context.Background(), repo)

	if err := os.WriteFile(filepath.Join(repo, "generated.txt"), []byte("hello\n"), 0o644); err != nil {
		t.Fatalf("write generated.txt: %v", err)
	}
	after := SnapshotRepoDirty(context.Background(), repo)

	delta := DiffDirtySnapshots(before, after)
	if len(delta) != 1 || delta[0] != "generated.txt" {
		t.Fatalf("DiffDirtySnapshots = %v, want [generated.txt]", delta)
	}
}

func TestLargeAndGeneratedFilesCollapseAndLoadOnDemand(t *testing.T) {
	repo := t.TempDir()
	initGitRepo(t, repo)

	lockPath := filepath.Join(repo, "package-lock.json")
	bigPath := filepath.Join(repo, "big.txt")
	if err := os.WriteFile(lockPath, []byte("{}\n"), 0o644); err != nil {
		t.Fatalf("write lock: %v", err)
	}
	if err := os.WriteFile(bigPath, []byte("start\n"), 0o644); err != nil {
		t.Fatalf("write big: %v", err)
	}
	runGit(t, repo, "add", ".")
	runGit(t, repo, "commit", "-m", "init")

	if err := os.WriteFile(lockPath, []byte("{\"v\":1}\n"), 0o644); err != nil {
		t.Fatalf("modify lock: %v", err)
	}
	var b strings.Builder
	for i := 0; i < maxInlineFileLines+120; i++ {
		fmt.Fprintf(&b, "line %d\n", i)
	}
	if err := os.WriteFile(bigPath, []byte(b.String()), 0o644); err != nil {
		t.Fatalf("modify big: %v", err)
	}

	agent := model.Agent{
		ID:   "a-big",
		Name: "big",
		Cwd:  repo,
		Targets: []model.WorkspaceTarget{
			{ID: "t1", Name: "repo", Path: repo, Kind: model.TargetKindRepo, BaseBranch: "main"},
		},
		TouchedRepos: map[string]model.SessionRepoTouch{
			repo: {AllFiles: true},
		},
	}

	files, _, _ := CollectAgentDiffs(context.Background(), agent, model.DiffModeWorking, model.DiffScopeSession)
	if len(files) != 2 {
		t.Fatalf("len(files) = %d, want 2 (%+v)", len(files), files)
	}
	for _, f := range files {
		switch f.Path {
		case "package-lock.json":
			if !f.Generated || len(f.Hunks) != 0 {
				t.Fatalf("expected collapsed generated file, got %+v", f)
			}
		case "big.txt":
			if !f.TooLarge || len(f.Hunks) != 0 || f.Additions < maxInlineFileLines {
				t.Fatalf("expected collapsed large file, got %+v", f)
			}
		default:
			t.Fatalf("unexpected file %+v", f)
		}
	}

	loaded, ok := CollectSingleFileDiff(context.Background(), agent, "t1", "big.txt", model.DiffModeWorking)
	if !ok || len(loaded.Hunks) == 0 {
		t.Fatalf("CollectSingleFileDiff(big.txt) failed: ok=%v, file=%+v", ok, loaded)
	}
}

func TestWorkspaceBashDeltaContainerAndNewWorktree(t *testing.T) {
	workspace := t.TempDir()
	repoA := filepath.Join(workspace, "sibling-dirty")
	repoB := filepath.Join(workspace, "restapi")
	initGitRepo(t, repoA)
	initGitRepo(t, repoB)

	if err := os.WriteFile(filepath.Join(repoA, "pre.txt"), []byte("clean\n"), 0o644); err != nil {
		t.Fatalf("write pre.txt: %v", err)
	}
	runGit(t, repoA, "add", ".")
	runGit(t, repoA, "commit", "-m", "init")
	// Pre-existing dirty edit in sibling repo A
	if err := os.WriteFile(filepath.Join(repoA, "pre.txt"), []byte("pre-existing dirty\n"), 0o644); err != nil {
		t.Fatalf("dirty pre.txt: %v", err)
	}

	if err := os.WriteFile(filepath.Join(repoB, "README.md"), []byte("# restapi\n"), 0o644); err != nil {
		t.Fatalf("write README.md: %v", err)
	}
	runGit(t, repoB, "add", ".")
	runGit(t, repoB, "commit", "-m", "init")

	before := SnapshotWorkspaceDirty(context.Background(), workspace, nil)

	// Bash creates a worktree inside the container folder and edits README.md there, plus edits repoB
	wtDir := filepath.Join(workspace, "restapi-wt-dummy")
	runGit(t, repoB, "worktree", "add", "-b", "dummy-change", wtDir)
	if err := os.WriteFile(filepath.Join(wtDir, "README.md"), []byte("# restapi\n\n"), 0o644); err != nil {
		t.Fatalf("edit worktree README.md: %v", err)
	}
	if err := os.WriteFile(filepath.Join(repoB, "extra.txt"), []byte("added in bash\n"), 0o644); err != nil {
		t.Fatalf("write extra.txt: %v", err)
	}

	after := SnapshotWorkspaceDirty(context.Background(), workspace, nil)
	touches, newRepos := DiffWorkspaceSnapshots(before, after)

	if _, leaked := touches[repoA]; leaked {
		t.Fatalf("pre-existing dirty sibling repo leaked: %+v", touches)
	}
	if len(touches[repoB]) != 1 || touches[repoB][0] != "extra.txt" {
		t.Fatalf("expected repoB touches [extra.txt], got %v", touches[repoB])
	}
	if len(newRepos) != 1 || newRepos[0] != wtDir {
		t.Fatalf("expected newRepos [%s], got %v", wtDir, newRepos)
	}
	if len(touches[wtDir]) != 1 || touches[wtDir][0] != "README.md" {
		t.Fatalf("expected worktree touches [README.md], got %v", touches[wtDir])
	}
}

func TestCollectSingleFileDiffSecurityAndStagedDiscard(t *testing.T) {
	parent := t.TempDir()
	repo := filepath.Join(parent, "repo")
	initGitRepo(t, repo)

	secretPath := filepath.Join(parent, "outside.txt")
	if err := os.WriteFile(secretPath, []byte("top-secret\n"), 0o644); err != nil {
		t.Fatalf("write outside.txt: %v", err)
	}
	cleanFile := filepath.Join(repo, "clean.txt")
	if err := os.WriteFile(cleanFile, []byte("clean\n"), 0o644); err != nil {
		t.Fatalf("write clean.txt: %v", err)
	}
	runGit(t, repo, "add", ".")
	runGit(t, repo, "commit", "-m", "init")

	agent := model.Agent{
		ID:      "ag-sec",
		Cwd:     repo,
		Targets: []model.WorkspaceTarget{{ID: "t1", Name: "repo", Path: repo}},
	}

	if _, ok := CollectSingleFileDiff(context.Background(), agent, "t1", "../outside.txt", model.DiffModeWorking); ok {
		t.Fatalf("expected CollectSingleFileDiff to reject path traversal")
	}
	if _, ok := CollectSingleFileDiff(context.Background(), agent, "t1", "clean.txt", model.DiffModeWorking); ok {
		t.Fatalf("expected clean tracked file with no diff to return ok=false")
	}

	stagedNew := filepath.Join(repo, "staged_new.go")
	if err := os.WriteFile(stagedNew, []byte("package main\n"), 0o644); err != nil {
		t.Fatalf("write staged_new.go: %v", err)
	}
	runGit(t, repo, "add", "staged_new.go")

	if err := DiscardFileChange(context.Background(), repo, "staged_new.go"); err != nil {
		t.Fatalf("DiscardFileChange staged_new.go: %v", err)
	}
	if _, err := os.Stat(stagedNew); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected staged_new.go removed after discard, stat err=%v", err)
	}
	if status, err := execGit(context.Background(), repo, "status", "--porcelain"); err != nil || strings.TrimSpace(status) != "" {
		t.Fatalf("expected clean repo after discarding staged new file, got %q (err=%v)", status, err)
	}
}
