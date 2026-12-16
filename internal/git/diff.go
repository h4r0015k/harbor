package git

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"harbor/internal/model"
)

const (
	gitCmdTimeout         = 5 * time.Second
	maxChildRepos         = 512
	maxConcurrentRepos    = 16
	maxUntrackedFileSize  = 200 * 1024
	maxUntrackedSingleCap = 4 * 1024 * 1024
	maxUntrackedLines     = 1000
	maxInlineFileLines    = 1000
	maxInlineTotalLines   = 3500
	maxSingleFileLines    = 5000
	maxLineDisplayChars   = 2000
)

type RepoInfo struct {
	Root   string
	Prefix string
	Branch string
}

type numstatEntry struct {
	additions int
	deletions int
	binary    bool
}

type repoTask struct {
	repo       RepoInfo
	targetID   string
	targetName string
	baseBranch string
	branchHint string
	limitFiles []string // non-empty restricts diff to these repo-relative files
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

// SnapshotRepoDirty captures current dirty & untracked file fingerprints for Bash delta tracking.
func SnapshotRepoDirty(ctx context.Context, repoRoot string) map[string]string {
	out := make(map[string]string)
	cleanRoot := filepath.Clean(model.ExpandHome(repoRoot))
	if cleanRoot == "" {
		return out
	}

	cmdCtx, cancel := context.WithTimeout(ctx, gitCmdTimeout)
	defer cancel()

	raw, err := execGitBytes(cmdCtx, cleanRoot, "status", "--porcelain", "-z")
	if err != nil || len(raw) == 0 {
		return out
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
	return out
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
			results[idx] = snapRes{
				root: r,
				snap: SnapshotRepoDirty(ctx, r),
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
		beforeFiles, existed := before[repoRoot]
		if !existed {
			newRepos = append(newRepos, repoRoot)
			if len(afterFiles) > 0 {
				var paths []string
				for p := range afterFiles {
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

func CollectAgentDiffs(ctx context.Context, agent model.Agent, mode model.DiffMode, scope model.DiffScope) ([]model.DiffFile, bool, map[string]string) {
	if scope == "" {
		scope = model.DiffScopeSession
	}

	hasReal := agentHasRealDir(agent)
	if !hasReal {
		return nil, false, map[string]string{}
	}

	if scope == model.DiffScopeSession && len(agent.TouchedRepos) == 0 {
		return []model.DiffFile{}, true, map[string]string{}
	}

	tasks := buildRepoTasks(ctx, agent, scope)
	if len(tasks) == 0 {
		return []model.DiffFile{}, true, map[string]string{}
	}

	type repoResult struct {
		files    []model.DiffFile
		targetID string
		branch   string
	}

	results := make([]repoResult, len(tasks))
	sem := make(chan struct{}, maxConcurrentRepos)
	var wg sync.WaitGroup

	for i, task := range tasks {
		wg.Add(1)
		go func(idx int, t repoTask) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			branchLabel := t.repo.Branch
			if branchLabel == "" {
				branchLabel = t.branchHint
			}
			files := collectRepoDiff(ctx, t, mode, branchLabel)
			applyMustReview(files, t.repo.Root, t.repo.Prefix, agent.TouchedRepos)
			results[idx] = repoResult{
				files:    files,
				targetID: t.targetID,
				branch:   t.repo.Branch,
			}
		}(i, task)
	}
	wg.Wait()

	allFiles := make([]model.DiffFile, 0)
	branches := make(map[string]string)
	remainingInline := maxInlineTotalLines

	for _, res := range results {
		if res.branch != "" {
			if _, exists := branches[res.targetID]; !exists {
				branches[res.targetID] = res.branch
			}
		}
		for _, f := range res.files {
			if len(f.Hunks) > 0 {
				lines := countHunkLines(f.Hunks)
				if lines > remainingInline && len(allFiles) > 0 {
					f.Hunks = []model.DiffHunk{}
					f.TooLarge = true
				} else {
					remainingInline -= lines
					if remainingInline < 0 {
						remainingInline = 0
					}
				}
			}
			allFiles = append(allFiles, f)
		}
	}

	return allFiles, true, branches
}

func agentHasRealDir(agent model.Agent) bool {
	for repoRoot := range agent.TouchedRepos {
		if isExistingDir(repoRoot) {
			return true
		}
	}
	for _, tgt := range agent.Targets {
		if isExistingDir(tgt.Path) {
			return true
		}
	}
	if strings.TrimSpace(agent.Cwd) != "" && isExistingDir(agent.Cwd) {
		return true
	}
	return false
}

func isExistingDir(raw string) bool {
	p := model.ExpandHome(raw)
	if p == "" {
		return false
	}
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func buildRepoTasks(ctx context.Context, agent model.Agent, scope model.DiffScope) []repoTask {
	if scope == model.DiffScopeSession {
		repoRoots := make([]string, 0, len(agent.TouchedRepos))
		for root := range agent.TouchedRepos {
			if isExistingDir(root) {
				repoRoots = append(repoRoots, root)
			}
		}
		sort.Strings(repoRoots)

		cmdCtx, cancel := context.WithTimeout(ctx, gitCmdTimeout)
		defer cancel()

		tasks := make([]repoTask, 0, len(repoRoots))
		seen := make(map[string]struct{})
		for _, rawRoot := range repoRoots {
			cleanRoot := filepath.Clean(model.ExpandHome(rawRoot))
			if _, dup := seen[cleanRoot]; dup {
				continue
			}
			seen[cleanRoot] = struct{}{}

			touch := agent.TouchedRepos[rawRoot]
			var limitFiles []string
			if !touch.AllFiles && len(touch.Files) > 0 {
				limitFiles = append([]string(nil), touch.Files...)
				sort.Strings(limitFiles)
			}

			tgt, prefix := matchTargetForRepo(agent.Targets, cleanRoot)
			tasks = append(tasks, repoTask{
				repo: RepoInfo{
					Root:   cleanRoot,
					Prefix: prefix,
					Branch: currentBranch(cmdCtx, cleanRoot),
				},
				targetID:   tgt.ID,
				targetName: tgt.Name,
				baseBranch: tgt.BaseBranch,
				branchHint: tgt.Branch,
				limitFiles: limitFiles,
			})
		}
		return tasks
	}

	// Workspace scope: explicit repo/worktree targets take precedence over container folders.
	ordered := make([]model.WorkspaceTarget, 0, len(agent.Targets)+1)
	for _, t := range agent.Targets {
		if t.Kind != model.TargetKindFolder {
			ordered = append(ordered, t)
		}
	}
	for _, t := range agent.Targets {
		if t.Kind == model.TargetKindFolder {
			ordered = append(ordered, t)
		}
	}
	if len(ordered) == 0 && strings.TrimSpace(agent.Cwd) != "" {
		ordered = append(ordered, model.WorkspaceTarget{
			ID:   "cwd",
			Name: agent.Name,
			Path: agent.Cwd,
			Kind: model.TargetKindFolder,
		})
	}

	var tasks []repoTask
	seenRoots := make(map[string]struct{})
	for _, tgt := range ordered {
		repos, ok := DiscoverRepos(tgt.Path)
		if !ok {
			continue
		}
		for _, repo := range repos {
			cleanRoot := filepath.Clean(repo.Root)
			if _, dup := seenRoots[cleanRoot]; dup {
				continue
			}
			seenRoots[cleanRoot] = struct{}{}
			tasks = append(tasks, repoTask{
				repo:       repo,
				targetID:   tgt.ID,
				targetName: tgt.Name,
				baseBranch: tgt.BaseBranch,
				branchHint: tgt.Branch,
			})
		}
	}
	return tasks
}

func matchTargetForRepo(targets []model.WorkspaceTarget, cleanRoot string) (model.WorkspaceTarget, string) {
	for _, t := range targets {
		if filepath.Clean(model.ExpandHome(t.Path)) == cleanRoot {
			return t, ""
		}
	}
	var best *model.WorkspaceTarget
	bestLen := -1
	bestPrefix := ""
	for i := range targets {
		tPath := filepath.Clean(model.ExpandHome(targets[i].Path))
		if tPath == "" {
			continue
		}
		rel, err := filepath.Rel(tPath, cleanRoot)
		if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
			continue
		}
		if len(tPath) > bestLen {
			cp := targets[i]
			best = &cp
			bestLen = len(tPath)
			bestPrefix = filepath.ToSlash(rel) + "/"
		}
	}
	if best != nil {
		return *best, bestPrefix
	}
	name := filepath.Base(cleanRoot)
	return model.WorkspaceTarget{
		ID:         "repo:" + name,
		Name:       name,
		Path:       cleanRoot,
		Kind:       model.TargetKindRepo,
		BaseBranch: "main",
	}, ""
}

func resolveDiffRevArgs(ctx context.Context, repoRoot string, mode model.DiffMode, baseBranch string) ([]string, bool) {
	hasHEAD := hasCommitHEAD(ctx, repoRoot)
	if mode == model.DiffModeBranch {
		if !hasHEAD {
			return nil, false
		}
		if base := resolveBaseRef(ctx, repoRoot, baseBranch); base != "" {
			return []string{base + "...HEAD"}, true
		}
		return []string{"HEAD"}, true
	}
	if hasHEAD {
		return []string{"HEAD"}, true
	}
	return []string{"--cached"}, true
}

func collectRepoDiff(ctx context.Context, task repoTask, mode model.DiffMode, branchLabel string) []model.DiffFile {
	cmdCtx, cancel := context.WithTimeout(ctx, gitCmdTimeout)
	defer cancel()

	revArgs, canDiff := resolveDiffRevArgs(cmdCtx, task.repo.Root, mode, task.baseBranch)
	var files []model.DiffFile

	if canDiff {
		numstats := readNumstat(cmdCtx, task.repo.Root, revArgs, task.limitFiles)
		statuses := readNameStatus(cmdCtx, task.repo.Root, revArgs, task.limitFiles)

		// Collect ordered path list from numstat + statuses.
		orderedPaths := orderedKeys(statuses, numstats)
		var normalPaths []string
		budget := maxInlineTotalLines

		for _, relPath := range orderedPaths {
			ns := numstats[relPath]
			st := statuses[relPath]
			if st == "" {
				st = "modified"
			}
			if ns.binary {
				files = append(files, model.DiffFile{
					TargetID:     task.targetID,
					TargetName:   task.targetName,
					TargetBranch: branchLabel,
					Path:         task.repo.Prefix + relPath,
					Status:       st,
					Binary:       true,
					Hunks:        []model.DiffHunk{},
				})
				continue
			}
			if isGeneratedFile(relPath) {
				files = append(files, model.DiffFile{
					TargetID:     task.targetID,
					TargetName:   task.targetName,
					TargetBranch: branchLabel,
					Path:         task.repo.Prefix + relPath,
					Status:       st,
					Additions:    ns.additions,
					Deletions:    ns.deletions,
					Generated:    true,
					Hunks:        []model.DiffHunk{},
				})
				continue
			}
			changed := ns.additions + ns.deletions
			if changed > maxInlineFileLines || (changed > budget && len(normalPaths) > 0) {
				files = append(files, model.DiffFile{
					TargetID:     task.targetID,
					TargetName:   task.targetName,
					TargetBranch: branchLabel,
					Path:         task.repo.Prefix + relPath,
					Status:       st,
					Additions:    ns.additions,
					Deletions:    ns.deletions,
					TooLarge:     true,
					Hunks:        []model.DiffHunk{},
				})
				continue
			}
			budget -= changed
			if budget < 0 {
				budget = 0
			}
			normalPaths = append(normalPaths, relPath)
		}

		if len(normalPaths) > 0 {
			diffArgs := append([]string{"diff", "--no-ext-diff", "--no-color", "-U3"}, revArgs...)
			diffArgs = append(diffArgs, "--")
			diffArgs = append(diffArgs, normalPaths...)
			if rawDiff, err := execGit(cmdCtx, task.repo.Root, diffArgs...); err == nil {
				parsed := ParseUnifiedDiff(rawDiff, task.targetID, task.targetName, branchLabel, task.repo.Prefix)
				files = append(parsed, files...)
			}
		}
	}

	if mode == model.DiffModeWorking {
		untracked := collectUntrackedDiffs(cmdCtx, task.repo.Root, task.targetID, task.targetName, branchLabel, task.repo.Prefix, task.limitFiles, maxInlineTotalLines)
		files = append(files, untracked...)
	}

	return files
}

func CollectSingleFileDiff(ctx context.Context, agent model.Agent, targetID, reqPath string, mode model.DiffMode) (model.DiffFile, bool) {
	cleanReq := filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(reqPath), "./"))
	if cleanReq == "" {
		return model.DiffFile{}, false
	}

	cmdCtx, cancel := context.WithTimeout(ctx, gitCmdTimeout)
	defer cancel()

	// Locate target info (falling back to Cwd / TouchedRepos)
	var candidateRoots []RepoInfo
	targetName := agent.Name
	baseBranch := "main"
	branchHint := ""

	for _, tgt := range agent.Targets {
		if targetID != "" && tgt.ID != targetID {
			continue
		}
		targetName = tgt.Name
		if tgt.BaseBranch != "" {
			baseBranch = tgt.BaseBranch
		}
		branchHint = tgt.Branch
		repos, ok := DiscoverRepos(tgt.Path)
		if ok {
			candidateRoots = append(candidateRoots, repos...)
		}
	}
	if len(candidateRoots) == 0 {
		for rawRoot := range agent.TouchedRepos {
			cleanRoot := filepath.Clean(model.ExpandHome(rawRoot))
			if isExistingDir(cleanRoot) {
				candidateRoots = append(candidateRoots, RepoInfo{
					Root:   cleanRoot,
					Branch: currentBranch(cmdCtx, cleanRoot),
				})
			}
		}
	}

	for _, repo := range candidateRoots {
		relPath := cleanReq
		if repo.Prefix != "" {
			if !strings.HasPrefix(cleanReq, repo.Prefix) {
				continue
			}
			relPath = strings.TrimPrefix(cleanReq, repo.Prefix)
		}

		branchLabel := repo.Branch
		if branchLabel == "" {
			branchLabel = branchHint
		}

		// Try tracked diff first.
		if revArgs, canDiff := resolveDiffRevArgs(cmdCtx, repo.Root, mode, baseBranch); canDiff {
			args := append([]string{"diff", "--no-ext-diff", "--no-color", "-U3"}, revArgs...)
			args = append(args, "--", relPath)
			if rawDiff, err := execGit(cmdCtx, repo.Root, args...); err == nil && strings.TrimSpace(rawDiff) != "" {
				parsed := ParseUnifiedDiff(rawDiff, targetID, targetName, branchLabel, repo.Prefix)
				if len(parsed) > 0 {
					file := parsed[0]
					if isGeneratedFile(relPath) {
						file.Generated = true
					}
					capDiffFileLines(&file, maxSingleFileLines)
					applyMustReviewToFile(&file, repo.Root, repo.Prefix, agent.TouchedRepos)
					return file, true
				}
			}
		}

		// Try untracked working file fallback.
		if mode == model.DiffModeWorking {
			absPath := filepath.Join(repo.Root, filepath.FromSlash(relPath))
			info, err := os.Stat(absPath)
			if err == nil && !info.IsDir() {
				if info.Size() > maxUntrackedSingleCap {
					file := model.DiffFile{
						TargetID:     targetID,
						TargetName:   targetName,
						TargetBranch: branchLabel,
						Path:         repo.Prefix + relPath,
						Status:       "added",
						TooLarge:     true,
						Hunks:        []model.DiffHunk{},
					}
					applyMustReviewToFile(&file, repo.Root, repo.Prefix, agent.TouchedRepos)
					return file, true
				}
				if raw, err := os.ReadFile(absPath); err == nil {
					if isBinaryData(raw) {
						file := model.DiffFile{
							TargetID:     targetID,
							TargetName:   targetName,
							TargetBranch: branchLabel,
							Path:         repo.Prefix + relPath,
							Status:       "added",
							Binary:       true,
							Hunks:        []model.DiffHunk{},
						}
						applyMustReviewToFile(&file, repo.Root, repo.Prefix, agent.TouchedRepos)
						return file, true
					}
					diffLines, totalLines, truncated, omitted := buildAddedFileLinesCapped(raw, maxSingleFileLines)
					hunks := []model.DiffHunk{}
					if len(diffLines) > 0 {
						hunks = append(hunks, model.DiffHunk{
							Header:   "@@ -0,0 +1," + strconv.Itoa(len(diffLines)) + " @@",
							OldStart: 0,
							OldLines: 0,
							NewStart: 1,
							NewLines: len(diffLines),
							Lines:    diffLines,
						})
					}
					file := model.DiffFile{
						TargetID:     targetID,
						TargetName:   targetName,
						TargetBranch: branchLabel,
						Path:         repo.Prefix + relPath,
						Status:       "added",
						Additions:    totalLines,
						Generated:    isGeneratedFile(relPath),
						Truncated:    truncated,
						OmittedLines: omitted,
						Hunks:        hunks,
					}
					applyMustReviewToFile(&file, repo.Root, repo.Prefix, agent.TouchedRepos)
					return file, true
				}
			}
		}
	}

	return model.DiffFile{}, false
}

func mustReviewMapForRepo(repoRoot string, touched map[string]model.SessionRepoTouch) map[string]string {
	if len(touched) == 0 {
		return nil
	}
	cleanRoot := filepath.Clean(model.ExpandHome(repoRoot))
	if entry, ok := touched[cleanRoot]; ok && len(entry.MustReview) > 0 {
		return entry.MustReview
	}
	for rawRoot, entry := range touched {
		if filepath.Clean(model.ExpandHome(rawRoot)) == cleanRoot && len(entry.MustReview) > 0 {
			return entry.MustReview
		}
	}
	return nil
}

func applyMustReviewWithMap(file *model.DiffFile, prefix string, reasons map[string]string) {
	if len(reasons) == 0 {
		return
	}
	norm := filepath.ToSlash(strings.TrimPrefix(file.Path, "./"))
	if prefix != "" && strings.HasPrefix(norm, prefix) {
		norm = strings.TrimPrefix(norm, prefix)
	}
	if reason, ok := reasons[norm]; ok {
		file.MustReview = true
		file.MustReviewReason = reason
	}
}

func applyMustReviewToFile(file *model.DiffFile, repoRoot, prefix string, touched map[string]model.SessionRepoTouch) {
	applyMustReviewWithMap(file, prefix, mustReviewMapForRepo(repoRoot, touched))
}

func applyMustReview(files []model.DiffFile, repoRoot, prefix string, touched map[string]model.SessionRepoTouch) {
	reasons := mustReviewMapForRepo(repoRoot, touched)
	if len(reasons) == 0 {
		return
	}
	for i := range files {
		applyMustReviewWithMap(&files[i], prefix, reasons)
	}
}

func capDiffFileLines(file *model.DiffFile, maxLines int) {
	kept := 0
	omitted := 0
	var out []model.DiffHunk
	for _, h := range file.Hunks {
		if kept >= maxLines {
			omitted += len(h.Lines)
			continue
		}
		if kept+len(h.Lines) <= maxLines {
			out = append(out, h)
			kept += len(h.Lines)
			continue
		}
		remain := maxLines - kept
		omitted += len(h.Lines) - remain
		h.Lines = h.Lines[:remain]
		out = append(out, h)
		kept = maxLines
	}
	if omitted > 0 {
		file.Hunks = out
		file.Truncated = true
		file.OmittedLines = omitted
	}
}

func countHunkLines(hunks []model.DiffHunk) int {
	total := 0
	for _, h := range hunks {
		total += len(h.Lines)
	}
	return total
}

func readNumstat(ctx context.Context, repoRoot string, revArgs, limitFiles []string) map[string]numstatEntry {
	args := append([]string{"diff", "--numstat", "-z"}, revArgs...)
	if len(limitFiles) > 0 {
		args = append(args, "--")
		args = append(args, limitFiles...)
	}
	raw, err := execGitBytes(ctx, repoRoot, args...)
	if err != nil || len(raw) == 0 {
		return nil
	}

	out := make(map[string]numstatEntry)
	parts := bytes.Split(raw, []byte{0})
	for i := 0; i < len(parts); i++ {
		rec := string(parts[i])
		if rec == "" {
			continue
		}
		fields := strings.SplitN(rec, "\t", 3)
		if len(fields) < 3 {
			continue
		}
		addStr, delStr, path := fields[0], fields[1], fields[2]
		if path == "" && i+2 < len(parts) {
			// Rename format in numstat -z: "<add>\t<del>\t\0<old>\0<new>\0"
			path = string(parts[i+2])
			i += 2
		}
		path = filepath.ToSlash(path)
		if addStr == "-" || delStr == "-" {
			out[path] = numstatEntry{binary: true}
			continue
		}
		adds, _ := strconv.Atoi(addStr)
		dels, _ := strconv.Atoi(delStr)
		out[path] = numstatEntry{additions: adds, deletions: dels}
	}
	return out
}

func readNameStatus(ctx context.Context, repoRoot string, revArgs, limitFiles []string) map[string]string {
	args := append([]string{"diff", "--name-status", "-z"}, revArgs...)
	if len(limitFiles) > 0 {
		args = append(args, "--")
		args = append(args, limitFiles...)
	}
	raw, err := execGitBytes(ctx, repoRoot, args...)
	if err != nil || len(raw) == 0 {
		return nil
	}

	out := make(map[string]string)
	parts := bytes.Split(raw, []byte{0})
	for i := 0; i+1 < len(parts); i += 2 {
		code := string(parts[i])
		if code == "" {
			i--
			continue
		}
		status := "modified"
		switch {
		case strings.HasPrefix(code, "A"):
			status = "added"
		case strings.HasPrefix(code, "D"):
			status = "deleted"
		case strings.HasPrefix(code, "R"), strings.HasPrefix(code, "C"):
			status = "renamed"
			if i+2 < len(parts) {
				out[filepath.ToSlash(string(parts[i+2]))] = status
				i++
				continue
			}
		}
		out[filepath.ToSlash(string(parts[i+1]))] = status
	}
	return out
}

func orderedKeys(statuses map[string]string, numstats map[string]numstatEntry) []string {
	seen := make(map[string]struct{}, len(statuses)+len(numstats))
	var keys []string
	for k := range numstats {
		if _, ok := seen[k]; !ok {
			seen[k] = struct{}{}
			keys = append(keys, k)
		}
	}
	for k := range statuses {
		if _, ok := seen[k]; !ok {
			seen[k] = struct{}{}
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	return keys
}

func hasCommitHEAD(ctx context.Context, repoRoot string) bool {
	_, err := execGit(ctx, repoRoot, "rev-parse", "--verify", "--quiet", "HEAD")
	return err == nil
}

func resolveBaseRef(ctx context.Context, repoRoot, preferred string) string {
	var candidates []string
	if strings.TrimSpace(preferred) != "" {
		candidates = append(candidates, strings.TrimSpace(preferred), "origin/"+strings.TrimSpace(preferred))
	}
	candidates = append(candidates, "origin/main", "main", "origin/master", "master")

	for _, ref := range candidates {
		if _, err := execGit(ctx, repoRoot, "rev-parse", "--verify", "--quiet", ref); err == nil {
			return ref
		}
	}
	return ""
}

func gitTopLevel(ctx context.Context, dir string) (string, bool) {
	out, err := execGit(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", false
	}
	top := strings.TrimSpace(out)
	if top == "" {
		return "", false
	}
	return top, true
}

func currentBranch(ctx context.Context, repoRoot string) string {
	out, err := execGit(ctx, repoRoot, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return ""
	}
	b := strings.TrimSpace(out)
	if b == "HEAD" {
		return ""
	}
	return b
}

func execGit(ctx context.Context, dir string, args ...string) (string, error) {
	raw, err := execGitBytes(ctx, dir, args...)
	return string(raw), err
}

func execGitBytes(ctx context.Context, dir string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.Bytes(), err
}

func collectUntrackedDiffs(ctx context.Context, repoRoot, targetID, targetName, targetBranch, pathPrefix string, limitFiles []string, inlineBudget int) []model.DiffFile {
	out, err := execGitBytes(ctx, repoRoot, "ls-files", "--others", "--exclude-standard", "-z")
	if err != nil || len(out) == 0 {
		return nil
	}

	var limitSet map[string]struct{}
	if len(limitFiles) > 0 {
		limitSet = make(map[string]struct{}, len(limitFiles))
		for _, f := range limitFiles {
			limitSet[f] = struct{}{}
		}
	}

	var files []model.DiffFile
	budget := inlineBudget

	for _, entry := range bytes.Split(out, []byte{0}) {
		if len(entry) == 0 {
			continue
		}
		relPath := filepath.ToSlash(string(entry))
		if limitSet != nil {
			if _, ok := limitSet[relPath]; !ok {
				continue
			}
		}

		absPath := filepath.Join(repoRoot, filepath.FromSlash(relPath))
		info, err := os.Stat(absPath)
		if err != nil || info.IsDir() {
			continue
		}

		if info.Size() > maxUntrackedFileSize {
			files = append(files, model.DiffFile{
				TargetID:     targetID,
				TargetName:   targetName,
				TargetBranch: targetBranch,
				Path:         pathPrefix + relPath,
				Status:       "added",
				Generated:    isGeneratedFile(relPath),
				TooLarge:     !isGeneratedFile(relPath),
				Hunks:        []model.DiffHunk{},
			})
			continue
		}

		raw, err := os.ReadFile(absPath)
		if err != nil {
			continue
		}
		if isBinaryData(raw) {
			files = append(files, model.DiffFile{
				TargetID:     targetID,
				TargetName:   targetName,
				TargetBranch: targetBranch,
				Path:         pathPrefix + relPath,
				Status:       "added",
				Binary:       true,
				Hunks:        []model.DiffHunk{},
			})
			continue
		}

		diffLines, totalLines, truncated, omitted := buildAddedFileLinesCapped(raw, maxUntrackedLines)
		if isGeneratedFile(relPath) {
			files = append(files, model.DiffFile{
				TargetID:     targetID,
				TargetName:   targetName,
				TargetBranch: targetBranch,
				Path:         pathPrefix + relPath,
				Status:       "added",
				Additions:    totalLines,
				Generated:    true,
				Hunks:        []model.DiffHunk{},
			})
			continue
		}
		if totalLines > maxInlineFileLines || (len(diffLines) > budget && len(files) > 0) {
			files = append(files, model.DiffFile{
				TargetID:     targetID,
				TargetName:   targetName,
				TargetBranch: targetBranch,
				Path:         pathPrefix + relPath,
				Status:       "added",
				Additions:    totalLines,
				TooLarge:     true,
				Hunks:        []model.DiffHunk{},
			})
			continue
		}

		budget -= len(diffLines)
		if budget < 0 {
			budget = 0
		}
		hunks := []model.DiffHunk{}
		if len(diffLines) > 0 {
			hunks = append(hunks, model.DiffHunk{
				Header:   "@@ -0,0 +1," + strconv.Itoa(len(diffLines)) + " @@",
				OldStart: 0,
				OldLines: 0,
				NewStart: 1,
				NewLines: len(diffLines),
				Lines:    diffLines,
			})
		}

		files = append(files, model.DiffFile{
			TargetID:     targetID,
			TargetName:   targetName,
			TargetBranch: targetBranch,
			Path:         pathPrefix + relPath,
			Status:       "added",
			Additions:    totalLines,
			Truncated:    truncated,
			OmittedLines: omitted,
			Hunks:        hunks,
		})
	}
	return files
}

func isBinaryData(data []byte) bool {
	sample := data
	if len(sample) > 512 {
		sample = sample[:512]
	}
	return bytes.IndexByte(sample, 0) != -1
}

func buildAddedFileLinesCapped(raw []byte, maxLines int) ([]model.DiffLine, int, bool, int) {
	text := strings.TrimSuffix(string(raw), "\n")
	if text == "" {
		return nil, 0, false, 0
	}
	split := strings.Split(text, "\n")
	total := len(split)
	truncated := false
	omitted := 0
	if total > maxLines {
		truncated = true
		omitted = total - maxLines
		split = split[:maxLines]
	}

	lines := make([]model.DiffLine, 0, len(split))
	for i, line := range split {
		num := i + 1
		lines = append(lines, model.DiffLine{
			Type:    "add",
			NewLine: &num,
			Content: clipDisplayLine(strings.TrimSuffix(line, "\r")),
		})
	}
	return lines, total, truncated, omitted
}

func clipDisplayLine(s string) string {
	if len(s) <= maxLineDisplayChars {
		return s
	}
	end := maxLineDisplayChars
	for end > 0 && !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end] + " …"
}

func ParseUnifiedDiff(raw, targetID, targetName, targetBranch, pathPrefix string) []model.DiffFile {
	if strings.TrimSpace(raw) == "" {
		return []model.DiffFile{}
	}

	scanner := bufio.NewScanner(strings.NewReader(raw))
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	var files []model.DiffFile
	var cur *model.DiffFile
	var curHunk *model.DiffHunk
	oldLine, newLine := 0, 0

	flushHunk := func() {
		if cur != nil && curHunk != nil {
			cur.Hunks = append(cur.Hunks, *curHunk)
			curHunk = nil
		}
	}
	flushFile := func() {
		flushHunk()
		if cur != nil {
			files = append(files, *cur)
			cur = nil
		}
	}

	for scanner.Scan() {
		line := scanner.Text()

		if strings.HasPrefix(line, "diff --git ") {
			flushFile()
			oldPath, newPath := parseDiffGitHeader(line)
			displayPath := newPath
			if displayPath == "" {
				displayPath = oldPath
			}
			cur = &model.DiffFile{
				TargetID:     targetID,
				TargetName:   targetName,
				TargetBranch: targetBranch,
				Path:         pathPrefix + displayPath,
				Status:       "modified",
				Hunks:        []model.DiffHunk{},
			}
			continue
		}

		if cur == nil {
			continue
		}

		if curHunk == nil {
			switch {
			case strings.HasPrefix(line, "new file mode "):
				cur.Status = "added"
				continue
			case strings.HasPrefix(line, "deleted file mode "):
				cur.Status = "deleted"
				continue
			case strings.HasPrefix(line, "rename from "):
				cur.Status = "renamed"
				continue
			case strings.HasPrefix(line, "rename to "):
				cur.Status = "renamed"
				cur.Path = pathPrefix + strings.TrimPrefix(line, "rename to ")
				continue
			case strings.HasPrefix(line, "Binary files "):
				cur.Binary = true
				continue
			case strings.HasPrefix(line, "--- "):
				continue
			case strings.HasPrefix(line, "+++ "):
				p := strings.TrimPrefix(line, "+++ ")
				if p != "/dev/null" {
					cur.Path = pathPrefix + trimABPrefix(p)
				}
				continue
			}
		}

		if strings.HasPrefix(line, "@@ ") {
			flushHunk()
			osStart, osCount, nsStart, nsCount := parseHunkHeader(line)
			oldLine = osStart
			newLine = nsStart
			curHunk = &model.DiffHunk{
				Header:   line,
				OldStart: osStart,
				OldLines: osCount,
				NewStart: nsStart,
				NewLines: nsCount,
				Lines:    []model.DiffLine{},
			}
			continue
		}

		if curHunk == nil {
			continue
		}

		if strings.HasPrefix(line, `\ No newline at end of file`) {
			continue
		}

		if len(line) == 0 {
			o, n := oldLine, newLine
			curHunk.Lines = append(curHunk.Lines, model.DiffLine{
				Type:    "context",
				OldLine: &o,
				NewLine: &n,
				Content: "",
			})
			oldLine++
			newLine++
			continue
		}

		switch line[0] {
		case '+':
			n := newLine
			curHunk.Lines = append(curHunk.Lines, model.DiffLine{
				Type:    "add",
				NewLine: &n,
				Content: clipDisplayLine(line[1:]),
			})
			cur.Additions++
			newLine++
		case '-':
			o := oldLine
			curHunk.Lines = append(curHunk.Lines, model.DiffLine{
				Type:    "del",
				OldLine: &o,
				Content: clipDisplayLine(line[1:]),
			})
			cur.Deletions++
			oldLine++
		case ' ':
			o, n := oldLine, newLine
			curHunk.Lines = append(curHunk.Lines, model.DiffLine{
				Type:    "context",
				OldLine: &o,
				NewLine: &n,
				Content: clipDisplayLine(line[1:]),
			})
			oldLine++
			newLine++
		}
	}

	flushFile()
	if files == nil {
		return []model.DiffFile{}
	}
	return files
}

func trimABPrefix(p string) string {
	p = strings.TrimPrefix(p, "a/")
	p = strings.TrimPrefix(p, "b/")
	return p
}

func parseDiffGitHeader(line string) (string, string) {
	rest := strings.TrimPrefix(line, "diff --git ")
	idx := strings.Index(rest, " b/")
	if idx == -1 {
		fields := strings.Fields(rest)
		if len(fields) >= 2 {
			return trimABPrefix(fields[0]), trimABPrefix(fields[1])
		}
		return "", ""
	}
	a := strings.TrimPrefix(rest[:idx], "a/")
	b := rest[idx+3:]
	return a, b
}

func parseHunkHeader(line string) (int, int, int, int) {
	end := strings.Index(line[3:], " @@")
	if end == -1 {
		return 1, 0, 1, 0
	}
	spec := line[3 : 3+end]
	parts := strings.Fields(spec)
	if len(parts) < 2 {
		return 1, 0, 1, 0
	}
	osStart, osCount := parseHunkRange(strings.TrimPrefix(parts[0], "-"))
	nsStart, nsCount := parseHunkRange(strings.TrimPrefix(parts[1], "+"))
	return osStart, osCount, nsStart, nsCount
}

func parseHunkRange(part string) (int, int) {
	if comma := strings.IndexByte(part, ','); comma != -1 {
		start, _ := strconv.Atoi(part[:comma])
		count, _ := strconv.Atoi(part[comma+1:])
		return start, count
	}
	start, _ := strconv.Atoi(part)
	return start, 1
}

func DiscardFileChange(ctx context.Context, repoRoot, relPath string) error {
	cleanRoot := filepath.Clean(model.ExpandHome(repoRoot))
	relSlash := filepath.ToSlash(strings.TrimSpace(relPath))
	if relSlash == "" || filepath.IsAbs(relPath) || strings.HasPrefix(relSlash, "/") {
		return fmt.Errorf("invalid relative path %q", relPath)
	}
	cleanRel := filepath.Clean(filepath.FromSlash(relSlash))
	if cleanRel == "." || cleanRel == ".." || strings.HasPrefix(cleanRel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("path escapes repository: %q", relPath)
	}
	absPath := filepath.Join(cleanRoot, cleanRel)
	relCheck, err := filepath.Rel(cleanRoot, absPath)
	if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
		return fmt.Errorf("path escapes repository: %q", relPath)
	}

	cmdCtx, cancel := context.WithTimeout(ctx, gitCmdTimeout)
	defer cancel()

	gitPath := filepath.ToSlash(cleanRel)
	if _, err := execGit(cmdCtx, cleanRoot, "ls-files", "--error-unmatch", "--", gitPath); err != nil {
		// Not tracked in index -> check untracked working file
		if out, uErr := execGit(cmdCtx, cleanRoot, "ls-files", "--others", "--exclude-standard", "--", gitPath); uErr != nil || strings.TrimSpace(out) == "" {
			return fmt.Errorf("file has no tracked or untracked changes to discard")
		}
		if rmErr := os.Remove(absPath); rmErr != nil && !os.IsNotExist(rmErr) {
			return rmErr
		}
		return nil
	}

	if _, err := execGit(cmdCtx, cleanRoot, "checkout", "HEAD", "--", gitPath); err != nil {
		if _, fbErr := execGit(cmdCtx, cleanRoot, "checkout", "--", gitPath); fbErr != nil {
			return fbErr
		}
	}
	return nil
}

func DiscardAgentFileChange(ctx context.Context, agent model.Agent, targetID, reqPath string) error {
	cleanReq := filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(reqPath), "./"))
	if cleanReq == "" {
		return fmt.Errorf("path is required")
	}

	var candidateRoots []RepoInfo
	for _, tgt := range agent.Targets {
		if targetID != "" && tgt.ID != targetID {
			continue
		}
		if repos, ok := DiscoverRepos(tgt.Path); ok {
			candidateRoots = append(candidateRoots, repos...)
		}
	}
	if len(candidateRoots) == 0 {
		for rawRoot := range agent.TouchedRepos {
			cleanRoot := filepath.Clean(model.ExpandHome(rawRoot))
			if isExistingDir(cleanRoot) {
				candidateRoots = append(candidateRoots, RepoInfo{Root: cleanRoot})
			}
		}
	}
	if len(candidateRoots) == 0 && agent.Cwd != "" {
		if repos, ok := DiscoverRepos(agent.Cwd); ok {
			candidateRoots = append(candidateRoots, repos...)
		}
	}

	var lastErr error
	for _, repo := range candidateRoots {
		relPath := cleanReq
		if repo.Prefix != "" {
			if !strings.HasPrefix(cleanReq, repo.Prefix) {
				continue
			}
			relPath = strings.TrimPrefix(cleanReq, repo.Prefix)
		}
		if err := DiscardFileChange(ctx, repo.Root, relPath); err == nil {
			return nil
		} else {
			lastErr = err
		}
	}
	if lastErr != nil {
		return lastErr
	}
	return fmt.Errorf("matching repository not found for %q", reqPath)
}
