package git

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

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
		if filepath.IsAbs(relPath) {
			continue
		}
		cleanRel := filepath.Clean(filepath.FromSlash(relPath))
		absPath := filepath.Join(repo.Root, cleanRel)
		relCheck, relErr := filepath.Rel(repo.Root, absPath)
		if relErr != nil || relCheck == "." || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
			continue
		}
		relPath = filepath.ToSlash(relCheck)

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

		// Try untracked working file fallback (verify git actually considers it untracked).
		if mode == model.DiffModeWorking {
			untrackedOut, uErr := execGit(cmdCtx, repo.Root, "ls-files", "--others", "--exclude-standard", "--", relPath)
			if uErr != nil || strings.TrimSpace(untrackedOut) == "" {
				continue
			}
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
