package server

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"harbor/internal/events"
	"harbor/internal/model"
)

const (
	maxAttachmentBytes  = 10 << 20 // 10 MiB
	maxFileWalkDepth    = 6
	maxFileWalkEntries  = 3000
	maxFileSearchResult = 50
)

var allowedAttachmentExts = map[string]string{
	"image/png":  ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif":  ".gif",
}

var ignoredSearchDirs = map[string]struct{}{
	".git":         {},
	"node_modules": {},
	"dist":         {},
	"build":        {},
	"vendor":       {},
	".next":        {},
	".turbo":       {},
	"target":       {},
	"__pycache__":  {},
}

func (s *Server) handleSendPrompt(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.store.GetAgent(id); !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	var payload struct {
		Prompt string `json:"prompt"`
		Submit *bool  `json:"submit,omitempty"`
	}
	if err := decodeJSON(w, r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	prompt := strings.TrimRight(payload.Prompt, "\r\n")
	if strings.TrimSpace(prompt) == "" {
		writeError(w, http.StatusBadRequest, "prompt cannot be empty")
		return
	}

	submit := payload.Submit == nil || *payload.Submit
	var injected bool
	if submit {
		injected = s.term.SubmitPrompt(id, prompt) == nil
		if injected {
			status := model.AgentStatusWorking
			detail := "Processing prompt"
			if updated, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
				Status:        &status,
				StatusDetail:  &detail,
				TouchLastUsed: true,
			}); err == nil {
				s.broker.Publish(events.Event{
					Type:    "agent.updated",
					AgentID: id,
					Payload: updated,
				})
			}
		}
	} else {
		injected = s.term.PastePrompt(id, prompt) == nil
		if injected {
			_, _, _ = s.touchAndPublishAgent(id, 5*time.Second)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"injected": injected,
	})
}

func sanitizePathToken(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "session"
	}
	return b.String()
}

func cleanupAgentAttachments(agentID string) {
	dir := filepath.Join(os.TempDir(), "harbor-attachments", sanitizePathToken(agentID))
	_ = os.RemoveAll(dir)
}

func (s *Server) handleUploadAttachment(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := r.PathValue("id")
	if _, ok := s.store.GetAgent(id); !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxAttachmentBytes+32*1024)
	if err := r.ParseMultipartForm(maxAttachmentBytes); err != nil {
		writeError(w, http.StatusBadRequest, "invalid or oversized image upload")
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}

	file, _, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "file field is required")
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, maxAttachmentBytes+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to read image data")
		return
	}
	if len(data) == 0 {
		writeError(w, http.StatusBadRequest, "uploaded image is empty")
		return
	}
	if len(data) > maxAttachmentBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "image exceeds 10 MiB limit")
		return
	}

	mimeType := http.DetectContentType(data)
	ext, ok := allowedAttachmentExts[mimeType]
	if !ok {
		writeError(w, http.StatusUnsupportedMediaType, fmt.Sprintf("unsupported image type %q (allowed: png, jpeg, webp, gif)", mimeType))
		return
	}

	var rnd [4]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to allocate attachment filename")
		return
	}
	dir := filepath.Join(os.TempDir(), "harbor-attachments", sanitizePathToken(id))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create attachments directory")
		return
	}

	fileName := fmt.Sprintf("img-%d-%s%s", time.Now().UnixMilli(), hex.EncodeToString(rnd[:]), ext)
	fullPath := filepath.Join(dir, fileName)
	if err := os.WriteFile(fullPath, data, 0o600); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to persist image attachment")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"path":     fullPath,
		"name":     fileName,
		"size":     len(data),
		"mimeType": mimeType,
	})
}

type agentFileMatch struct {
	Path       string `json:"path"`
	FullPath   string `json:"fullPath"`
	TargetName string `json:"targetName"`
	score      int
}

func (s *Server) handleSearchAgentFiles(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	reqCtx := r.Context()
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))

	type searchRoot struct {
		name string
		dir  string
	}
	seenRoots := make(map[string]struct{})
	var roots []searchRoot
	addRoot := func(name, rawDir string) {
		clean := filepath.Clean(model.ExpandHome(rawDir))
		if clean == "" || clean == "." {
			return
		}
		if _, dup := seenRoots[clean]; dup {
			return
		}
		info, err := os.Stat(clean)
		if err != nil || !info.IsDir() {
			return
		}
		seenRoots[clean] = struct{}{}
		if strings.TrimSpace(name) == "" {
			name = filepath.Base(clean)
		}
		roots = append(roots, searchRoot{name: name, dir: clean})
	}

	// Prefer specific repo/worktree targets over parent folder containers so we don't blow the walk budget on sibling repos.
	hasSpecificRepoTarget := false
	for _, t := range agent.Targets {
		if t.Kind != model.TargetKindFolder {
			hasSpecificRepoTarget = true
			break
		}
	}
	for _, t := range agent.Targets {
		if hasSpecificRepoTarget && t.Kind == model.TargetKindFolder {
			continue
		}
		addRoot(t.Name, t.Path)
	}
	if len(roots) == 0 && agent.Cwd != "" {
		addRoot("", agent.Cwd)
	}

	visited := 0
	seenFiles := make(map[string]struct{})
	var matches []agentFileMatch
	for _, root := range roots {
		if reqCtx.Err() != nil || visited >= maxFileWalkEntries {
			break
		}
		_ = filepath.WalkDir(root.dir, func(p string, d fs.DirEntry, walkErr error) error {
			if reqCtx.Err() != nil {
				return fs.SkipAll
			}
			if walkErr != nil {
				return nil
			}
			visited++
			if visited > maxFileWalkEntries {
				return fs.SkipAll
			}
			rel, relErr := filepath.Rel(root.dir, p)
			if relErr != nil || rel == "." {
				return nil
			}
			slashRel := filepath.ToSlash(rel)
			depth := strings.Count(slashRel, "/") + 1
			if d.IsDir() {
				if _, ignored := ignoredSearchDirs[d.Name()]; ignored || depth > maxFileWalkDepth {
					return filepath.SkipDir
				}
				return nil
			}
			if !d.Type().IsRegular() {
				return nil
			}
			if _, dup := seenFiles[p]; dup {
				return nil
			}
			baseLow := strings.ToLower(d.Name())
			relLow := strings.ToLower(slashRel)
			score := 0
			if query != "" {
				switch {
				case strings.HasPrefix(baseLow, query):
					score = 3
				case strings.Contains(baseLow, query):
					score = 2
				case strings.Contains(relLow, query):
					score = 1
				default:
					return nil
				}
			}
			seenFiles[p] = struct{}{}
			matches = append(matches, agentFileMatch{
				Path:       slashRel,
				FullPath:   p,
				TargetName: root.name,
				score:      score,
			})
			return nil
		})
	}

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].score != matches[j].score {
			return matches[i].score > matches[j].score
		}
		if len(matches[i].Path) != len(matches[j].Path) {
			return len(matches[i].Path) < len(matches[j].Path)
		}
		return matches[i].Path < matches[j].Path
	})
	if len(matches) > maxFileSearchResult {
		matches = matches[:maxFileSearchResult]
	}
	if matches == nil {
		matches = []agentFileMatch{}
	}
	writeJSON(w, http.StatusOK, matches)
}
