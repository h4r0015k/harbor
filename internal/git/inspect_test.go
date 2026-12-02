package git

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestParseGitHubRemoteURL(t *testing.T) {
	cases := []struct {
		raw  string
		want string
		ok   bool
	}{
		{"git@github.com:h4r0015k/harbor.git", "h4r0015k/harbor", true},
		{"git@github.com:h4r0015k/harbor", "h4r0015k/harbor", true},
		{"ssh://git@github.com/acme/api-server.git", "acme/api-server", true},
		{"https://github.com/acme/web.git", "acme/web", true},
		{"https://x-access-token:gho_secret@github.com/acme/web.git/", "acme/web", true},
		{"http://github.com/acme/web", "acme/web", true},
		{"https://gitlab.com/acme/web.git", "", false},
		{"git@bitbucket.org:acme/web.git", "", false},
		{"https://github.com/acme/web/extra", "", false},
		{"not-a-url", "", false},
	}

	for _, tc := range cases {
		got, ok := ParseGitHubRemoteURL(tc.raw)
		if ok != tc.ok || got != tc.want {
			t.Errorf("ParseGitHubRemoteURL(%q) = (%q, %v), want (%q, %v)", tc.raw, got, ok, tc.want, tc.ok)
		}
	}
}

func runGitTestCmd(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, out)
	}
}

func TestResolveGitHubRepo(t *testing.T) {
	dir := t.TempDir()
	runGitTestCmd(t, dir, "init", "-b", "feature/deploy-tab")
	runGitTestCmd(t, dir, "config", "user.email", "test@example.com")
	runGitTestCmd(t, dir, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("hi\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitTestCmd(t, dir, "add", ".")
	runGitTestCmd(t, dir, "commit", "-m", "init")
	runGitTestCmd(t, dir, "remote", "add", "origin", "git@github.com:h4r0015k/harbor.git")
	runGitTestCmd(t, dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/master")

	repo, branch, defBranch, ok := ResolveGitHubRepo(context.Background(), dir)
	if !ok {
		t.Fatalf("expected ResolveGitHubRepo to succeed")
	}
	if repo != "h4r0015k/harbor" {
		t.Errorf("repo = %q, want %q", repo, "h4r0015k/harbor")
	}
	if branch != "feature/deploy-tab" {
		t.Errorf("branch = %q, want %q", branch, "feature/deploy-tab")
	}
	if defBranch != "master" {
		t.Errorf("defaultBranch = %q, want %q", defBranch, "master")
	}

	// Non-GitHub remote returns ok=false
	other := t.TempDir()
	runGitTestCmd(t, other, "init")
	runGitTestCmd(t, other, "remote", "add", "origin", "https://gitlab.com/acme/repo.git")
	if _, _, _, ok := ResolveGitHubRepo(context.Background(), other); ok {
		t.Fatalf("expected non-GitHub remote to return ok=false")
	}
}
