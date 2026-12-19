package watcher

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"

	"harbor/internal/model"
)

const (
	defaultDebounce  = 250 * time.Millisecond
	maxDirsPerAgent  = 200
	maxWalkDepth     = 4
)

var skippedDirs = map[string]bool{
	"node_modules": true,
	"dist":         true,
	"build":        true,
	".vite":        true,
	".next":        true,
	"vendor":       true,
	"target":       true,
	"__pycache__":  true,
	".venv":        true,
	".cache":       true,
}

type OnChange func(agentID string)

type Manager struct {
	watcher  *fsnotify.Watcher
	debounce time.Duration
	onChange OnChange

	mu          sync.Mutex
	dirToAgents map[string]map[string]struct{}
	agentDirs   map[string][]string
	timers      map[string]*time.Timer
	closed      bool
	done        chan struct{}
}

func New(debounce time.Duration, onChange OnChange) (*Manager, error) {
	if debounce <= 0 {
		debounce = defaultDebounce
	}
	fw, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}

	m := &Manager{
		watcher:     fw,
		debounce:    debounce,
		onChange:    onChange,
		dirToAgents: make(map[string]map[string]struct{}),
		agentDirs:   make(map[string][]string),
		timers:      make(map[string]*time.Timer),
		done:        make(chan struct{}),
	}
	go m.eventLoop()
	return m, nil
}

func (m *Manager) SyncAll(agents []model.Agent) {
	for _, agent := range agents {
		m.SyncAgent(agent)
	}
}

func (m *Manager) SyncAgent(agent model.Agent) {
	dirs := collectAgentWatchDirs(agent)

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}

	prevSet := make(map[string]struct{})
	for _, d := range m.agentDirs[agent.ID] {
		prevSet[d] = struct{}{}
	}
	nextSet := make(map[string]struct{}, len(dirs))
	for _, d := range dirs {
		nextSet[d] = struct{}{}
	}

	for d := range prevSet {
		if _, keep := nextSet[d]; !keep {
			m.unwatchDirForAgentLocked(d, agent.ID)
		}
	}
	for _, d := range dirs {
		if _, had := prevSet[d]; !had {
			m.watchDirForAgentLocked(d, agent.ID)
		}
	}
	m.agentDirs[agent.ID] = dirs
}

func (m *Manager) RemoveAgent(agentID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}

	for _, d := range m.agentDirs[agentID] {
		m.unwatchDirForAgentLocked(d, agentID)
	}
	delete(m.agentDirs, agentID)
	if t, ok := m.timers[agentID]; ok {
		t.Stop()
		delete(m.timers, agentID)
	}
}

func (m *Manager) Close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		<-m.done
		return
	}
	m.closed = true
	for id, t := range m.timers {
		t.Stop()
		delete(m.timers, id)
	}
	m.mu.Unlock()

	_ = m.watcher.Close()
	<-m.done
}

func (m *Manager) watchDirForAgentLocked(dir, agentID string) {
	agents, exists := m.dirToAgents[dir]
	if !exists {
		if err := m.watcher.Add(dir); err != nil {
			return
		}
		agents = make(map[string]struct{})
		m.dirToAgents[dir] = agents
	}
	agents[agentID] = struct{}{}
}

func (m *Manager) unwatchDirForAgentLocked(dir, agentID string) {
	agents, exists := m.dirToAgents[dir]
	if !exists {
		return
	}
	delete(agents, agentID)
	if len(agents) == 0 {
		delete(m.dirToAgents, dir)
		_ = m.watcher.Remove(dir)
	}
}

func (m *Manager) eventLoop() {
	defer close(m.done)
	for {
		select {
		case ev, ok := <-m.watcher.Events:
			if !ok {
				return
			}
			if ev.Op == fsnotify.Chmod {
				continue
			}
			m.handleEvent(ev)
		case _, ok := <-m.watcher.Errors:
			if !ok {
				return
			}
		}
	}
}

func (m *Manager) handleEvent(ev fsnotify.Event) {
	cleanPath := filepath.Clean(ev.Name)
	dir := filepath.Dir(cleanPath)

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}

	var matched map[string]struct{}
	if agents, ok := m.dirToAgents[cleanPath]; ok {
		matched = agents
	} else if agents, ok := m.dirToAgents[dir]; ok {
		matched = agents
	}
	if len(matched) == 0 {
		return
	}

	// Also watch newly created directories so nested edits are observed.
	if ev.Has(fsnotify.Create) {
		base := filepath.Base(cleanPath)
		if !skippedDirs[base] && base != ".git" {
			if info, err := os.Stat(cleanPath); err == nil && info.IsDir() {
				for agentID := range matched {
					if len(m.agentDirs[agentID]) < maxDirsPerAgent {
						m.watchDirForAgentLocked(cleanPath, agentID)
						m.agentDirs[agentID] = append(m.agentDirs[agentID], cleanPath)
					}
				}
			}
		}
	}

	for agentID := range matched {
		id := agentID
		if prev, ok := m.timers[id]; ok {
			prev.Stop()
		}
		var timer *time.Timer
		timer = time.AfterFunc(m.debounce, func() {
			m.mu.Lock()
			if m.closed || m.timers[id] != timer {
				m.mu.Unlock()
				return
			}
			delete(m.timers, id)
			m.mu.Unlock()
			if m.onChange != nil {
				m.onChange(id)
			}
		})
		m.timers[id] = timer
	}
}

func collectAgentWatchDirs(agent model.Agent) []string {
	seen := make(map[string]struct{})
	var dirs []string

	addDir := func(d string) {
		if len(dirs) >= maxDirsPerAgent {
			return
		}
		clean := filepath.Clean(d)
		if _, ok := seen[clean]; ok {
			return
		}
		seen[clean] = struct{}{}
		dirs = append(dirs, clean)
	}

	var walk func(root string, depth int)
	walk = func(root string, depth int) {
		if depth > maxWalkDepth || len(dirs) >= maxDirsPerAgent {
			return
		}
		info, err := os.Stat(root)
		if err != nil || !info.IsDir() {
			return
		}
		addDir(root)

		entries, err := os.ReadDir(root)
		if err != nil {
			return
		}
		for _, entry := range entries {
			if len(dirs) >= maxDirsPerAgent {
				break
			}
			if !entry.IsDir() {
				continue
			}
			name := entry.Name()
			if name == ".git" {
				// Watch .git non-recursively to observe HEAD/index changes without walking objects.
				addDir(filepath.Join(root, ".git"))
				continue
			}
			if skippedDirs[name] || (strings.HasPrefix(name, ".") && name != ".claude") {
				continue
			}
			walk(filepath.Join(root, name), depth+1)
		}
	}

	walkRoot := func(p string) {
		if expanded := model.ExpandHome(p); expanded != "" {
			walk(expanded, 0)
		}
	}

	if len(agent.TouchedRepos) > 0 {
		touched := make([]string, 0, len(agent.TouchedRepos))
		for repoRoot := range agent.TouchedRepos {
			touched = append(touched, repoRoot)
		}
		sort.Strings(touched)
		for _, repoRoot := range touched {
			walkRoot(repoRoot)
		}
	}

	for _, t := range agent.Targets {
		if t.Kind != model.TargetKindFolder {
			walkRoot(t.Path)
		}
	}
	for _, t := range agent.Targets {
		if t.Kind == model.TargetKindFolder {
			walkRoot(t.Path)
		}
	}
	if len(agent.Targets) == 0 && len(agent.TouchedRepos) == 0 && agent.Cwd != "" {
		walkRoot(agent.Cwd)
	}
	return dirs
}
