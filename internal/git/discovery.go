package git

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"harbor/internal/model"
)

type RepoInfo struct {
	Root   string
	Prefix string
	Branch string
}

var generatedFileNames = map[string]bool{
	"package-lock.json": true,
	"pnpm-lock.yaml":    true,
	"yarn.lock":         true,
	"go.sum":            true,
	"cargo.lock":        true,
	"composer.lock":     true,
	"gemfile.lock":      true,
	"poetry.lock":       true,
	"uv.lock":           true,
	"bun.lockb":         true,
}

var generatedFileSuffixes = []string{
	".min.js",
	".min.css",
	".map",
	".svg",
	".snap",
	".pb.go",
}

func isGeneratedFile(relPath string) bool {
	base := strings.ToLower(filepath.Base(relPath))
	if generatedFileNames[base] {
		return true
	}
	for _, suf := range generatedFileSuffixes {
		if strings.HasSuffix(base, suf) {
			return true
		}
	}
	return false
}

func discoverRepoRoots(rootPath string) ([]string, bool, bool) {
	dir := model.ExpandHome(rootPath)
	if dir == "" {
		return nil, false, false
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return nil, false, false
	}

	ctx, cancel := context.WithTimeout(context.Background(), gitCmdTimeout)
	defer cancel()

	if top, ok := gitTopLevel(ctx, dir); ok {
		return []string{filepath.Clean(top)}, true, true
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, false, true
	}

	var roots []string
	for _, entry := range entries {
		if len(roots) >= maxChildRepos {
			break
		}
		name := entry.Name()
		if !entry.IsDir() || strings.HasPrefix(name, ".") ||
			name == "node_modules" || name == "dist" || name == "vendor" {
			continue
		}
		childPath := filepath.Join(dir, name)
		if _, err := os.Stat(filepath.Join(childPath, ".git")); err == nil {
			roots = append(roots, childPath)
		}
	}
	return roots, false, true
}

func DiscoverRepoRoots(rootPath string) ([]string, bool) {
	roots, _, ok := discoverRepoRoots(rootPath)
	return roots, ok
}

func DiscoverRepos(rootPath string) ([]RepoInfo, bool) {
	roots, direct, ok := discoverRepoRoots(rootPath)
	if !ok {
		return nil, false
	}
	if len(roots) == 0 {
		return nil, true
	}

	ctx, cancel := context.WithTimeout(context.Background(), gitCmdTimeout)
	defer cancel()

	repos := make([]RepoInfo, 0, len(roots))
	for _, root := range roots {
		prefix := ""
		if !direct {
			prefix = filepath.Base(root) + "/"
		}
		repos = append(repos, RepoInfo{
			Root:   root,
			Prefix: prefix,
			Branch: currentBranch(ctx, root),
		})
	}
	return repos, true
}

// ResolveRepoFile maps rawPath (file or directory, existing or newly deleted)
// to its enclosing git repository root and repo-relative slash path.
func ResolveRepoFile(rawPath, fallbackCwd string) (repoRoot string, relPath string, ok bool) {
	p := model.ExpandHome(rawPath)
	if p == "" {
		return "", "", false
	}
	fallback := model.ExpandHome(fallbackCwd)
	if !filepath.IsAbs(p) && fallback != "" {
		p = filepath.Join(fallback, p)
	}
	p = filepath.Clean(p)

	isDir := false
	probeDir := ""
	if info, err := os.Stat(p); err == nil {
		if info.IsDir() {
			isDir = true
			probeDir = p
		} else {
			probeDir = filepath.Dir(p)
		}
	} else {
		probeDir = findExistingParentDir(filepath.Dir(p))
	}
	if probeDir == "" {
		return "", "", false
	}

	ctx, cancel := context.WithTimeout(context.Background(), gitCmdTimeout)
	defer cancel()

	top, found := gitTopLevel(ctx, probeDir)
	if !found {
		return "", "", false
	}
	cleanRoot := filepath.Clean(top)
	if isDir || p == cleanRoot {
		return cleanRoot, "", true
	}

	rel, err := filepath.Rel(cleanRoot, p)
	if err != nil || strings.HasPrefix(rel, "..") {
		if realRoot, err1 := filepath.EvalSymlinks(cleanRoot); err1 == nil {
			if realFile, err2 := filepath.EvalSymlinks(p); err2 == nil {
				if r2, err3 := filepath.Rel(realRoot, realFile); err3 == nil && !strings.HasPrefix(r2, "..") {
					if r2 == "." {
						return realRoot, "", true
					}
					return realRoot, filepath.ToSlash(r2), true
				}
			}
		}
		return cleanRoot, "", true
	}
	if rel == "." {
		return cleanRoot, "", true
	}
	return cleanRoot, filepath.ToSlash(rel), true
}

func findExistingParentDir(dir string) string {
	cur := filepath.Clean(dir)
	for {
		if info, err := os.Stat(cur); err == nil && info.IsDir() {
			return cur
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return ""
		}
		cur = parent
	}
}

const bashSnapErrorKey = "\x00harbor_snap_error"

// SnapshotRepoDirty captures current dirty & untracked file fingerprints for Bash delta tracking.
func SnapshotRepoDirty(ctx context.Context, repoRoot string) map[string]string {
	snap, _ := snapshotRepoDirtyStatus(ctx, repoRoot)
	return snap
}

func snapshotRepoDirtyStatus(ctx context.Context, repoRoot string) (map[string]string, bool) {
	out := make(map[string]string)
	cleanRoot := filepath.Clean(model.ExpandHome(repoRoot))
	if cleanRoot == "" {
		return out, true
	}

	cmdCtx, cancel := context.WithTimeout(ctx, gitCmdTimeout)
	defer cancel()

	raw, err := execGitBytes(cmdCtx, cleanRoot, "status", "--porcelain", "-z")
	if err != nil {
		return out, false
	}
	if len(raw) == 0 {
		return out, true
	}

	parts := bytes.Split(raw, []byte{0})
	for i := 0; i < len(parts); i++ {
		entry := parts[i]
		if len(entry) < 4 {
			continue
		}
		xy := string(entry[:2])
		rel := filepath.ToSlash(string(entry[3:]))
		if strings.TrimSpace(rel) == "" {
			continue
		}
		if xy[0] == 'R' || xy[0] == 'C' || xy[1] == 'R' || xy[1] == 'C' {
			// Skip the source path emitted as the next NUL record in -z output.
			i++
		}

		abs := filepath.Join(cleanRoot, filepath.FromSlash(rel))
		if info, err := os.Stat(abs); err == nil {
			out[rel] = fmt.Sprintf("%s|%d|%d", xy, info.Size(), info.ModTime().UnixNano())
		} else {
			out[rel] = xy + "|missing"
		}
	}
	return out, true
}

// DiffDirtySnapshots returns sorted paths newly added or modified between before and after.
func DiffDirtySnapshots(before, after map[string]string) []string {
	var changed []string
	for path, sig := range after {
		if prev, ok := before[path]; !ok || prev != sig {
			changed = append(changed, path)
		}
	}
	sort.Strings(changed)
	return changed
}

// SnapshotWorkspaceDirty captures dirty file fingerprints for all repos in rootDir
// (single repo or child repos in a container dir) plus any extraRepoRoots.
func SnapshotWorkspaceDirty(ctx context.Context, rootDir string, extraRepoRoots []string) map[string]map[string]string {
	seenDirs := make(map[string]struct{}, 1+len(extraRepoRoots))
	seen := make(map[string]struct{})
	var roots []string
	addRoot := func(r string) {
		clean := filepath.Clean(model.ExpandHome(r))
		if clean == "" || clean == "." {
			return
		}
		if _, ok := seen[clean]; ok {
			return
		}
		seen[clean] = struct{}{}
		roots = append(roots, clean)
	}
	scanDir := func(d string) {
		clean := filepath.Clean(model.ExpandHome(d))
		if clean == "" || clean == "." {
			return
		}
		if _, ok := seenDirs[clean]; ok {
			return
		}
		seenDirs[clean] = struct{}{}
		if repoRoots, ok := DiscoverRepoRoots(clean); ok {
			for _, r := range repoRoots {
				addRoot(r)
			}
		}
	}

	scanDir(rootDir)
	for _, extra := range extraRepoRoots {
		scanDir(extra)
	}

	out := make(map[string]map[string]string, len(roots))
	if len(roots) == 0 {
		return out
	}

	type snapRes struct {
		root string
		snap map[string]string
	}
	results := make([]snapRes, len(roots))
	sem := make(chan struct{}, maxConcurrentRepos)
	var wg sync.WaitGroup

	for i, root := range roots {
		wg.Add(1)
		go func(idx int, r string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			snap, snapOK := snapshotRepoDirtyStatus(ctx, r)
			if !snapOK {
				snap = map[string]string{bashSnapErrorKey: "1"}
			}
			results[idx] = snapRes{
				root: r,
				snap: snap,
			}
		}(i, root)
	}
	wg.Wait()

	for _, res := range results {
		out[res.root] = res.snap
	}
	return out
}

// DiffWorkspaceSnapshots finds newly created repos/worktrees and newly dirty/modified files across repos.
func DiffWorkspaceSnapshots(before, after map[string]map[string]string) (fileTouches map[string][]string, newRepos []string) {
	fileTouches = make(map[string][]string)
	for repoRoot, afterFiles := range after {
		if afterFiles[bashSnapErrorKey] != "" {
			continue
		}
		beforeFiles, existed := before[repoRoot]
		if existed && beforeFiles[bashSnapErrorKey] != "" {
			continue
		}
		if !existed {
			newRepos = append(newRepos, repoRoot)
			if len(afterFiles) > 0 {
				var paths []string
				for p := range afterFiles {
					if p == bashSnapErrorKey {
						continue
					}
					paths = append(paths, p)
				}
				sort.Strings(paths)
				fileTouches[repoRoot] = paths
			}
			continue
		}
		if delta := DiffDirtySnapshots(beforeFiles, afterFiles); len(delta) > 0 {
			fileTouches[repoRoot] = delta
		}
	}
	sort.Strings(newRepos)
	return fileTouches, newRepos
}
