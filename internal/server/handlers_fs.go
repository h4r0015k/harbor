package server

import (
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"harbor/internal/git"
	"harbor/internal/model"
)

const (
	maxDirEntries = 80
	maxRecentDirs = 8
	maxImageBytes = 25 << 20
)

var allowedImageExts = map[string]bool{
	".png":  true,
	".jpg":  true,
	".jpeg": true,
	".webp": true,
	".gif":  true,
	".bmp":  true,
	".avif": true,
}

var ignoredDirNames = map[string]bool{
	"node_modules": true,
	"vendor":       true,
	"dist":         true,
	"build":        true,
}

func (s *Server) handleListDirs(w http.ResponseWriter, r *http.Request) {
	homeDir := git.DefaultBaseDir()
	rawPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if rawPath == "" {
		rawPath = homeDir
	}

	current := git.InspectDir(rawPath)

	browseDir := ""
	if current.Exists && current.IsDir {
		browseDir = current.Path
	} else {
		parent := filepath.Dir(current.Path)
		if parentInfo := git.InspectDir(parent); parentInfo.Exists && parentInfo.IsDir {
			browseDir = parentInfo.Path
		}
	}

	var parentDir string
	entries := make([]git.DirInfo, 0)
	if browseDir != "" {
		if p := filepath.Dir(browseDir); p != browseDir {
			parentDir = p
		}
		if dirItems, err := os.ReadDir(browseDir); err == nil {
			for _, entry := range dirItems {
				if !entry.IsDir() {
					continue
				}
				name := entry.Name()
				if strings.HasPrefix(name, ".") || ignoredDirNames[name] {
					continue
				}
				childPath := filepath.Join(browseDir, name)
				info := git.InspectDir(childPath)
				if info.IsDir {
					entries = append(entries, info)
				}
			}
			sort.SliceStable(entries, func(i, j int) bool {
				if entries[i].IsGitRepo != entries[j].IsGitRepo {
					return entries[i].IsGitRepo
				}
				return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
			})
			if len(entries) > maxDirEntries {
				entries = entries[:maxDirEntries]
			}
		}
	}

	seenRecent := make(map[string]struct{})
	recent := make([]git.DirInfo, 0, maxRecentDirs)
	addRecent := func(p string) {
		if len(recent) >= maxRecentDirs || strings.TrimSpace(p) == "" {
			return
		}
		info := git.InspectDir(p)
		if !info.Exists || !info.IsDir {
			return
		}
		if _, dup := seenRecent[info.Path]; dup {
			return
		}
		seenRecent[info.Path] = struct{}{}
		recent = append(recent, info)
	}
	for _, agent := range s.store.ListAgents() {
		addRecent(agent.Cwd)
		for _, tgt := range agent.Targets {
			addRecent(tgt.Path)
		}
		if len(recent) >= maxRecentDirs {
			break
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"homeDir":   homeDir,
		"current":   current,
		"browseDir": browseDir,
		"parent":    parentDir,
		"entries":   entries,
		"recent":    recent,
	})
}

func isWithinRoot(path, root string) bool {
	root = strings.TrimSpace(root)
	if root == "" {
		return false
	}
	cleanRoot := filepath.Clean(root)
	if resolvedRoot, err := filepath.EvalSymlinks(cleanRoot); err == nil {
		cleanRoot = resolvedRoot
	}
	rel, err := filepath.Rel(cleanRoot, path)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func (s *Server) handleServeImage(w http.ResponseWriter, r *http.Request) {
	rawPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if rawPath == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}

	ext := strings.ToLower(filepath.Ext(rawPath))
	if !allowedImageExts[ext] {
		writeError(w, http.StatusBadRequest, "unsupported image extension")
		return
	}

	expanded := model.ExpandHome(rawPath)
	if !filepath.IsAbs(expanded) {
		agentID := strings.TrimSpace(r.URL.Query().Get("agentId"))
		if agentID == "" {
			writeError(w, http.StatusBadRequest, "relative image path requires agentId")
			return
		}
		agent, ok := s.store.GetAgent(agentID)
		if !ok {
			writeError(w, http.StatusNotFound, "agent not found")
			return
		}
		candidates := make([]string, 0, 1+len(agent.Targets))
		if strings.TrimSpace(agent.Cwd) != "" {
			candidates = append(candidates, filepath.Join(agent.Cwd, expanded))
		}
		for _, tgt := range agent.Targets {
			if strings.TrimSpace(tgt.Path) != "" {
				candidates = append(candidates, filepath.Join(tgt.Path, expanded))
			}
		}
		picked := ""
		for _, c := range candidates {
			if st, err := os.Stat(c); err == nil && !st.IsDir() {
				picked = c
				break
			}
		}
		if picked == "" && len(candidates) > 0 {
			picked = candidates[0]
		}
		expanded = picked
	}

	if !filepath.IsAbs(expanded) {
		writeError(w, http.StatusBadRequest, "path must be absolute")
		return
	}

	cleaned := filepath.Clean(expanded)
	resolved, err := filepath.EvalSymlinks(cleaned)
	if err != nil {
		if os.IsNotExist(err) {
			writeError(w, http.StatusNotFound, "image not found")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid image path")
		return
	}
	if !allowedImageExts[strings.ToLower(filepath.Ext(resolved))] {
		writeError(w, http.StatusBadRequest, "unsupported resolved image extension")
		return
	}

	allowed := isWithinRoot(resolved, os.TempDir())
	if !allowed {
		if home, err := os.UserHomeDir(); err == nil {
			allowed = isWithinRoot(resolved, home)
		}
	}
	if !allowed {
		for _, agent := range s.store.ListAgents() {
			if isWithinRoot(resolved, agent.Cwd) {
				allowed = true
				break
			}
			for _, tgt := range agent.Targets {
				if isWithinRoot(resolved, tgt.Path) {
					allowed = true
					break
				}
			}
			if allowed {
				break
			}
		}
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "image path outside allowed directories")
		return
	}

	info, err := os.Stat(resolved)
	if err != nil {
		if os.IsNotExist(err) {
			writeError(w, http.StatusNotFound, "image not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "stat image failed")
		return
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		writeError(w, http.StatusBadRequest, "path is not a regular file")
		return
	}
	if info.Size() > maxImageBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "image exceeds maximum size")
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeFile(w, r, resolved)
}
