package git

import (
	"os"
	"path/filepath"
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
