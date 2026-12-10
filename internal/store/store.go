package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"harbor/internal/model"
)

var (
	ErrNotFound     = errors.New("not found")
	ErrInvalidInput = errors.New("invalid input")
)

type snapshot struct {
	Agents      []model.Agent                                  `json:"agents"`
	Diffs       map[string]map[model.DiffMode][]model.DiffFile `json:"diffs"`
	Plans       map[string]*model.AgentPlan                    `json:"plans"`
	PlanHistory map[string][]model.AgentPlan                   `json:"-"`
	Issues      map[string][]model.ReviewIssue                 `json:"issues"`
	Tests       map[string][]model.TestCase                    `json:"tests,omitempty"`
	PRs         map[string][]model.PullRequest                 `json:"prs"`
}

type diskSnapshot struct {
	Agents      []model.Agent                                  `json:"agents"`
	Diffs       map[string]map[model.DiffMode][]model.DiffFile `json:"diffs"`
	Plans       map[string]*model.AgentPlan                    `json:"plans"`
	PlanHistory map[string][]model.AgentPlan                   `json:"planHistory,omitempty"`
	Issues      map[string][]model.ReviewIssue                 `json:"issues"`
	Tests       map[string][]model.TestCase                    `json:"tests,omitempty"`
	PRs         map[string][]model.PullRequest                 `json:"prs"`
}

type Store struct {
	mu         sync.RWMutex
	dataPath   string
	snap       snapshot
	activityMu sync.Mutex
	activities []activityEvent
}

func New(dataPath string) (*Store, error) {
	st := &Store{
		dataPath: strings.TrimSpace(dataPath),
		snap: snapshot{
			Agents:      []model.Agent{},
			Diffs:       make(map[string]map[model.DiffMode][]model.DiffFile),
			Plans:       make(map[string]*model.AgentPlan),
			PlanHistory: make(map[string][]model.AgentPlan),
			Issues:      make(map[string][]model.ReviewIssue),
			Tests:       make(map[string][]model.TestCase),
			PRs:         make(map[string][]model.PullRequest),
		},
	}

	if st.dataPath == "" {
		return st, nil
	}

	raw, err := os.ReadFile(st.dataPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return st, nil
		}
		return nil, fmt.Errorf("read store file: %w", err)
	}

	if len(strings.TrimSpace(string(raw))) == 0 {
		return st, nil
	}

	var loaded diskSnapshot
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return nil, fmt.Errorf("decode store file: %w", err)
	}
	if loaded.Agents != nil {
		st.snap.Agents = loaded.Agents
	}
	if loaded.Diffs != nil {
		st.snap.Diffs = loaded.Diffs
	}
	if loaded.Plans != nil {
		st.snap.Plans = loaded.Plans
	}
	st.loadPlanHistories()
	migratedHistory := false
	if len(loaded.PlanHistory) > 0 {
		for agentID, hist := range loaded.PlanHistory {
			if _, exists := st.snap.PlanHistory[agentID]; !exists && len(hist) > 0 {
				st.snap.PlanHistory[agentID] = hist
				_ = st.savePlanHistoryLocked(agentID)
			}
		}
		migratedHistory = true
	}
	cleaned := false
	if loaded.Issues != nil {
		st.snap.Issues = loaded.Issues
		for agentID, list := range st.snap.Issues {
			for i, iss := range list {
				if norm, ok := model.SanitizeRaisedIssue(iss); ok {
					list[i] = norm
					cleaned = true
				}
			}
			st.snap.Issues[agentID] = list
		}
	}
	if cleaned || migratedHistory {
		_ = st.saveLocked()
	}
	if loaded.PRs != nil {
		st.snap.PRs = loaded.PRs
	}
	if loaded.Tests != nil {
		st.snap.Tests = loaded.Tests
	}
	st.loadActivities()

	return st, nil
}

// DataDir returns the directory containing the Harbor state file, or "" for in-memory stores.
func (s *Store) DataDir() string {
	if s.dataPath == "" {
		return ""
	}
	return filepath.Dir(s.dataPath)
}

func (s *Store) planHistoryDir() string {
	if s.dataPath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(s.dataPath), "history")
}

func (s *Store) planHistoryPath(agentID string) string {
	dir := s.planHistoryDir()
	if dir == "" {
		return ""
	}
	safeID := strings.ReplaceAll(strings.TrimSpace(agentID), string(filepath.Separator), "_")
	return filepath.Join(dir, safeID+".json")
}

func (s *Store) loadPlanHistories() {
	dir := s.planHistoryDir()
	if dir == "" {
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		agentID := strings.TrimSuffix(entry.Name(), ".json")
		raw, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil || len(raw) == 0 {
			continue
		}
		var hist []model.AgentPlan
		if err := json.Unmarshal(raw, &hist); err == nil && len(hist) > 0 {
			s.snap.PlanHistory[agentID] = hist
		}
	}
}

func writeAtomicJSON(targetPath, tmpPrefix string, v any) error {
	dir := filepath.Dir(targetPath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create store dir: %w", err)
	}

	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal snapshot: %w", err)
	}
	data = append(data, '\n')

	tmp, err := os.CreateTemp(dir, tmpPrefix)
	if err != nil {
		return fmt.Errorf("create temp file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(tmpName, targetPath); err != nil {
		return fmt.Errorf("rename temp file: %w", err)
	}
	cleanup = false
	return nil
}

func (s *Store) savePlanHistoryLocked(agentID string) error {
	path := s.planHistoryPath(agentID)
	if path == "" {
		return nil
	}
	return writeAtomicJSON(path, "history-*.tmp", s.snap.PlanHistory[agentID])
}

func (s *Store) saveLocked() error {
	if s.dataPath == "" {
		return nil
	}
	return writeAtomicJSON(s.dataPath, "state-*.tmp", s.snap)
}

func (s *Store) agentIndexLocked(id string) int {
	return slices.IndexFunc(s.snap.Agents, func(a model.Agent) bool {
		return a.ID == id
	})
}

