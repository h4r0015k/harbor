package git

import (
	"bufio"
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"harbor/internal/model"
)

const (
	gitCmdTimeout        = 5 * time.Second
	maxChildRepos        = 32
	maxUntrackedFileSize = 200 * 1024
	maxUntrackedLines    = 1000
)

type RepoInfo struct {
	Root   string
	Prefix string
	Branch string
}

func DiscoverRepos(rootPath string) ([]RepoInfo, bool) {
	dir := model.ExpandHome(rootPath)
	if dir == "" {
		return nil, false
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return nil, false
	}

	ctx, cancel := context.WithTimeout(context.Background(), gitCmdTimeout)
	defer cancel()

	if top, ok := gitTopLevel(ctx, dir); ok {
		return []RepoInfo{{
			Root:   top,
			Prefix: "",
			Branch: currentBranch(ctx, top),
		}}, true
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, true
	}

	var repos []RepoInfo
	for _, entry := range entries {
		if len(repos) >= maxChildRepos {
			break
		}
		name := entry.Name()
		if !entry.IsDir() || strings.HasPrefix(name, ".") ||
			name == "node_modules" || name == "dist" || name == "vendor" {
			continue
		}
		childPath := filepath.Join(dir, name)
		if _, err := os.Stat(filepath.Join(childPath, ".git")); err == nil {
			repos = append(repos, RepoInfo{
				Root:   childPath,
				Prefix: name + "/",
				Branch: currentBranch(ctx, childPath),
			})
		}
	}
	return repos, true
}

func CollectAgentDiffs(ctx context.Context, agent model.Agent, mode model.DiffMode) ([]model.DiffFile, bool, map[string]string) {
	targets := agent.Targets
	if len(targets) == 0 && strings.TrimSpace(agent.Cwd) != "" {
		targets = []model.WorkspaceTarget{{
			ID:   "cwd",
			Name: agent.Name,
			Path: agent.Cwd,
			Kind: model.TargetKindFolder,
		}}
	}

	var allFiles []model.DiffFile
	hasReal := false
	branches := make(map[string]string)
	seenRepoRoots := make(map[string]struct{})

	for _, target := range targets {
		repos, ok := DiscoverRepos(target.Path)
		if !ok {
			continue
		}
		hasReal = true

		for idx, repo := range repos {
			cleanRoot := filepath.Clean(repo.Root)
			if _, dup := seenRepoRoots[cleanRoot]; dup {
				continue
			}
			seenRepoRoots[cleanRoot] = struct{}{}

			if idx == 0 && repo.Branch != "" {
				branches[target.ID] = repo.Branch
			}

			branchLabel := target.Branch
			if repo.Branch != "" {
				branchLabel = repo.Branch
			}

			rawDiff := runDiffCommand(ctx, repo.Root, mode, target.BaseBranch)
			parsed := ParseUnifiedDiff(rawDiff, target.ID, target.Name, branchLabel, repo.Prefix)
			allFiles = append(allFiles, parsed...)

			if mode == model.DiffModeWorking {
				untracked := collectUntrackedDiffs(ctx, repo.Root, target.ID, target.Name, branchLabel, repo.Prefix)
				allFiles = append(allFiles, untracked...)
			}
		}
	}

	if allFiles == nil {
		allFiles = []model.DiffFile{}
	}
	return allFiles, hasReal, branches
}

func runDiffCommand(ctx context.Context, repoRoot string, mode model.DiffMode, baseBranch string) string {
	cmdCtx, cancel := context.WithTimeout(ctx, gitCmdTimeout)
	defer cancel()

	if mode == model.DiffModeBranch {
		if base := resolveBaseRef(cmdCtx, repoRoot, baseBranch); base != "" {
			if out, err := execGit(cmdCtx, repoRoot, "diff", "--no-ext-diff", "--no-color", "-U3", base+"...HEAD"); err == nil {
				return out
			}
		}
	}

	if out, err := execGit(cmdCtx, repoRoot, "diff", "--no-ext-diff", "--no-color", "-U3", "HEAD"); err == nil {
		return out
	}
	out, _ := execGit(cmdCtx, repoRoot, "diff", "--no-ext-diff", "--no-color", "-U3")
	return out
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
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.String(), err
}

func collectUntrackedDiffs(ctx context.Context, repoRoot, targetID, targetName, targetBranch, pathPrefix string) []model.DiffFile {
	cmdCtx, cancel := context.WithTimeout(ctx, gitCmdTimeout)
	defer cancel()

	cmd := exec.CommandContext(cmdCtx, "git", "-C", repoRoot, "ls-files", "--others", "--exclude-standard", "-z")
	out, err := cmd.Output()
	if err != nil || len(out) == 0 {
		return nil
	}

	var files []model.DiffFile
	for _, entry := range bytes.Split(out, []byte{0}) {
		if len(entry) == 0 {
			continue
		}
		relPath := filepath.ToSlash(string(entry))
		absPath := filepath.Join(repoRoot, filepath.FromSlash(relPath))
		info, err := os.Stat(absPath)
		if err != nil || info.IsDir() || info.Size() > maxUntrackedFileSize {
			continue
		}

		raw, err := os.ReadFile(absPath)
		if err != nil || isBinaryData(raw) {
			continue
		}

		diffLines, lineCount := buildAddedFileLines(raw)
		hunks := []model.DiffHunk{}
		if lineCount > 0 {
			hunks = append(hunks, model.DiffHunk{
				Header:   "@@ -0,0 +1," + strconv.Itoa(lineCount) + " @@",
				OldStart: 0,
				OldLines: 0,
				NewStart: 1,
				NewLines: lineCount,
				Lines:    diffLines,
			})
		}

		files = append(files, model.DiffFile{
			TargetID:     targetID,
			TargetName:   targetName,
			TargetBranch: targetBranch,
			Path:         pathPrefix + relPath,
			Status:       "added",
			Additions:    lineCount,
			Deletions:    0,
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

func buildAddedFileLines(raw []byte) ([]model.DiffLine, int) {
	text := strings.TrimSuffix(string(raw), "\n")
	if text == "" {
		return nil, 0
	}
	split := strings.Split(text, "\n")
	capped := len(split) > maxUntrackedLines
	if capped {
		split = split[:maxUntrackedLines]
	}

	lines := make([]model.DiffLine, 0, len(split))
	for i, line := range split {
		num := i + 1
		lines = append(lines, model.DiffLine{
			Type:    "add",
			NewLine: &num,
			Content: strings.TrimSuffix(line, "\r"),
		})
	}
	return lines, len(lines)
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
				Content: line[1:],
			})
			cur.Additions++
			newLine++
		case '-':
			o := oldLine
			curHunk.Lines = append(curHunk.Lines, model.DiffLine{
				Type:    "del",
				OldLine: &o,
				Content: line[1:],
			})
			cur.Deletions++
			oldLine++
		case ' ':
			o, n := oldLine, newLine
			curHunk.Lines = append(curHunk.Lines, model.DiffLine{
				Type:    "context",
				OldLine: &o,
				NewLine: &n,
				Content: line[1:],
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
