package git

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"

	"harbor/internal/model"
)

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
		if _, headErr := execGit(cmdCtx, cleanRoot, "cat-file", "-e", "HEAD:"+gitPath); headErr != nil {
			// Newly staged file not yet in HEAD: unstage and remove from disk.
			if _, rmIdxErr := execGit(cmdCtx, cleanRoot, "rm", "--cached", "-f", "--", gitPath); rmIdxErr != nil {
				return rmIdxErr
			}
			if rmErr := os.Remove(absPath); rmErr != nil && !os.IsNotExist(rmErr) {
				return rmErr
			}
			return nil
		}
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
