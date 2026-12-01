package server

import (
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"harbor/internal/git"
)

const (
	maxDirEntries = 80
	maxRecentDirs = 8
)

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
