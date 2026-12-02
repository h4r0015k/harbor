package git

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"harbor/internal/model"
)

type DirInfo struct {
	Path            string `json:"path"`
	Name            string `json:"name"`
	Exists          bool   `json:"exists"`
	IsDir           bool   `json:"isDir"`
	IsGitRepo       bool   `json:"isGitRepo"`
	IsWorktree      bool   `json:"isWorktree"`
	Branch          string `json:"branch,omitempty"`
	ProtectedBranch bool   `json:"protectedBranch,omitempty"`
}

func IsProtectedBranchName(branch string) bool {
	switch strings.ToLower(strings.TrimSpace(branch)) {
	case "main", "master", "production", "prod", "release":
		return true
	default:
		return false
	}
}

func DefaultBaseDir() string {
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		return home
	}
	if wd, err := os.Getwd(); err == nil && strings.TrimSpace(wd) != "" {
		return wd
	}
	return "/"
}

// InspectDir stats rawPath and inspects lightweight git metadata (.git HEAD / gitdir) without spawning git.
func InspectDir(rawPath string) DirInfo {
	expanded := strings.TrimSpace(model.ExpandHome(rawPath))
	if expanded == "" {
		expanded = DefaultBaseDir()
	}
	clean := filepath.Clean(expanded)
	info := DirInfo{
		Path: clean,
		Name: filepath.Base(clean),
	}

	st, err := os.Stat(clean)
	if err != nil {
		return info
	}
	info.Exists = true
	if !st.IsDir() {
		return info
	}
	info.IsDir = true

	dotGit := filepath.Join(clean, ".git")
	gitSt, err := os.Stat(dotGit)
	if err != nil {
		return info
	}

	var headPath string
	if gitSt.IsDir() {
		info.IsGitRepo = true
		headPath = filepath.Join(dotGit, "HEAD")
	} else {
		rawDotGit, readErr := os.ReadFile(dotGit)
		if readErr != nil {
			return info
		}
		line := strings.TrimSpace(string(rawDotGit))
		if strings.HasPrefix(line, "gitdir:") {
			gitdir := strings.TrimSpace(strings.TrimPrefix(line, "gitdir:"))
			if gitdir != "" {
				if !filepath.IsAbs(gitdir) {
					gitdir = filepath.Join(clean, gitdir)
				}
				info.IsGitRepo = true
				info.IsWorktree = true
				headPath = filepath.Join(filepath.Clean(gitdir), "HEAD")
			}
		}
	}

	if headPath != "" {
		if rawHead, err := os.ReadFile(headPath); err == nil {
			head := strings.TrimSpace(string(rawHead))
			if strings.HasPrefix(head, "ref:") {
				ref := strings.TrimSpace(strings.TrimPrefix(head, "ref:"))
				if strings.HasPrefix(ref, "refs/heads/") {
					info.Branch = strings.TrimPrefix(ref, "refs/heads/")
				} else {
					info.Branch = filepath.Base(ref)
				}
			} else if len(head) >= 7 {
				info.Branch = head[:7]
			}
			info.ProtectedBranch = IsProtectedBranchName(info.Branch)
		}
	}
	return info
}

var githubSegmentRe = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

// ParseGitHubRemoteURL extracts an "owner/repo" slug from SSH or HTTPS GitHub remote URLs.
func ParseGitHubRemoteURL(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", false
	}

	var repoPath string
	lower := strings.ToLower(s)
	switch {
	case strings.HasPrefix(lower, "git@github.com:"):
		repoPath = s[len("git@github.com:"):]
	case strings.Contains(s, "://"):
		u, err := url.Parse(s)
		if err != nil || !strings.EqualFold(u.Hostname(), "github.com") {
			return "", false
		}
		repoPath = u.Path
	default:
		return "", false
	}

	repoPath = strings.Trim(repoPath, "/")
	repoPath = strings.TrimSuffix(repoPath, ".git")
	repoPath = strings.Trim(repoPath, "/")

	parts := strings.Split(repoPath, "/")
	if len(parts) != 2 {
		return "", false
	}
	owner, repo := parts[0], parts[1]
	if owner == "" || repo == "" || owner == "." || owner == ".." || repo == "." || repo == ".." {
		return "", false
	}
	if !githubSegmentRe.MatchString(owner) || !githubSegmentRe.MatchString(repo) {
		return "", false
	}
	return owner + "/" + repo, true
}

// ResolveGitHubRepo resolves the GitHub "owner/repo" slug, current branch, and local default branch for repoRoot.
func ResolveGitHubRepo(ctx context.Context, repoRoot string) (repo, branch, defaultBranch string, ok bool) {
	root := strings.TrimSpace(model.ExpandHome(repoRoot))
	if root == "" {
		return "", "", "", false
	}

	remoteName := "origin"
	remoteURL, err := execGit(ctx, root, "remote", "get-url", remoteName)
	if err != nil || strings.TrimSpace(remoteURL) == "" {
		remotesRaw, rErr := execGit(ctx, root, "remote")
		if rErr != nil {
			return "", "", "", false
		}
		remoteName = ""
		for _, line := range strings.Split(remotesRaw, "\n") {
			if name := strings.TrimSpace(line); name != "" {
				remoteName = name
				break
			}
		}
		if remoteName == "" {
			return "", "", "", false
		}
		remoteURL, err = execGit(ctx, root, "remote", "get-url", remoteName)
		if err != nil {
			return "", "", "", false
		}
	}

	repo, ok = ParseGitHubRemoteURL(remoteURL)
	if !ok {
		return "", "", "", false
	}

	if sym, symErr := execGit(ctx, root, "symbolic-ref", "--short", "HEAD"); symErr == nil {
		branch = strings.TrimSpace(sym)
	}
	if branch == "" {
		branch = InspectDir(root).Branch
	}

	if defOut, defErr := execGit(ctx, root, "symbolic-ref", "--short", "refs/remotes/"+remoteName+"/HEAD"); defErr == nil {
		def := strings.TrimSpace(defOut)
		def = strings.TrimPrefix(def, remoteName+"/")
		if def != "" && def != "HEAD" {
			defaultBranch = def
		}
	}

	return repo, branch, defaultBranch, true
}
