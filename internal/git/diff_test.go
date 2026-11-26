package git

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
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
	if files[2].Path != "sub/logo.png" || len(files[2].Hunks) != 0 {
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

func TestCollectAgentDiffsRealRepo(t *testing.T) {
	workspace := t.TempDir()
	repo := filepath.Join(workspace, "restapi")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	runGit(t, repo, "init", "-b", "main")
	runGit(t, repo, "config", "user.email", "test@example.com")
	runGit(t, repo, "config", "user.name", "Test User")

	fileA := filepath.Join(repo, "app.js")
	if err := os.WriteFile(fileA, []byte("line1\nline2\n"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	runGit(t, repo, "add", "app.js")
	runGit(t, repo, "commit", "-m", "init")

	runGit(t, repo, "checkout", "-b", "feat/branch-test")
	if err := os.WriteFile(fileA, []byte("line1\nbranch-line\n"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	runGit(t, repo, "add", "app.js")
	runGit(t, repo, "commit", "-m", "branch edit")

	// Working change + untracked file
	if err := os.WriteFile(fileA, []byte("line1\nworking-line\n"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := os.WriteFile(filepath.Join(repo, "notes.txt"), []byte("new file\n"), 0o644); err != nil {
		t.Fatalf("write untracked: %v", err)
	}

	// Test container workspace discovery (like ~/dev holding restapi)
	agent := model.Agent{
		ID:   "a1",
		Name: "dev",
		Cwd:  workspace,
		Targets: []model.WorkspaceTarget{
			{ID: "t1", Name: "dev", Path: workspace, Kind: model.TargetKindFolder, BaseBranch: "main"},
		},
	}

	working, hasReal, _ := CollectAgentDiffs(context.Background(), agent, model.DiffModeWorking)
	if !hasReal || len(working) != 2 {
		t.Fatalf("working = %+v (hasReal=%v), want 2 files", working, hasReal)
	}
	if working[0].Path != "restapi/app.js" && working[1].Path != "restapi/app.js" {
		t.Fatalf("expected prefixed path restapi/app.js in %+v", working)
	}

	// Direct repo target tests branch diff + branch detection
	repoAgent := model.Agent{
		ID:   "a2",
		Name: "restapi",
		Cwd:  repo,
		Targets: []model.WorkspaceTarget{
			{ID: "t2", Name: "restapi", Path: repo, Kind: model.TargetKindRepo, BaseBranch: "main"},
		},
	}
	branchFiles, _, branches := CollectAgentDiffs(context.Background(), repoAgent, model.DiffModeBranch)
	if branches["t2"] != "feat/branch-test" {
		t.Fatalf("branch detected = %q, want feat/branch-test", branches["t2"])
	}
	if len(branchFiles) != 1 || branchFiles[0].Path != "app.js" {
		t.Fatalf("branchFiles = %+v", branchFiles)
	}
}
