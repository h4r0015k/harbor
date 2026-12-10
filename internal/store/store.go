package store

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode"

	"harbor/internal/git"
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

func (s *Store) ListAgents() []model.Agent {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneAgents(s.snap.Agents)
}

func (s *Store) GetAgent(id string) (model.Agent, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	idx := s.agentIndexLocked(id)
	if idx == -1 {
		return model.Agent{}, false
	}
	return cloneAgent(s.snap.Agents[idx]), true
}

func (s *Store) CreateAgent(in model.CreateAgentInput) (model.Agent, error) {
	if !model.ValidPermissionMode(in.PermissionMode) {
		return model.Agent{}, fmt.Errorf("%w: invalid permission mode %q", ErrInvalidInput, in.PermissionMode)
	}

	cwdRaw := strings.TrimSpace(in.Cwd)
	if cwdRaw == "" && len(in.Targets) > 0 && strings.TrimSpace(in.Targets[0].Path) != "" {
		cwdRaw = strings.TrimSpace(in.Targets[0].Path)
	}

	name := strings.TrimSpace(in.Name)
	nameSource := model.AgentNameSourceManual
	if name == "" {
		if cwdRaw == "" {
			return model.Agent{}, fmt.Errorf("%w: agent name is required", ErrInvalidInput)
		}
		expanded := filepath.Clean(model.ExpandHome(cwdRaw))
		base := filepath.Base(expanded)
		if base == "" || base == "." || base == string(filepath.Separator) {
			base = "session"
		}
		name = base
		nameSource = model.AgentNameSourceDefault
	}

	slug := slugify(name, "agent")
	targets := make([]model.WorkspaceTarget, 0, len(in.Targets)+1)
	for _, t := range in.Targets {
		targets = append(targets, buildTarget(t, slug))
	}

	cwd := cwdRaw
	if cwd == "" {
		if len(targets) > 0 {
			cwd = targets[0].Path
		} else {
			cwd = filepath.Join(git.DefaultBaseDir(), slug)
		}
	}
	cwd = filepath.Clean(model.ExpandHome(cwd))

	if len(targets) == 0 && cwd != "" {
		dirInfo := git.InspectDir(cwd)
		kind := model.TargetKindFolder
		if dirInfo.IsWorktree {
			kind = model.TargetKindWorktree
		} else if dirInfo.IsGitRepo {
			kind = model.TargetKindRepo
		}
		tgtName := dirInfo.Name
		if tgtName == "" || tgtName == "." || tgtName == string(filepath.Separator) {
			tgtName = slug
		}
		targets = append(targets, model.WorkspaceTarget{
			ID:     fmt.Sprintf("tgt-%s-%s", slugify(tgtName, slug), shortRand()),
			Name:   tgtName,
			Path:   dirInfo.Path,
			Kind:   kind,
			Branch: dirInfo.Branch,
		})
	}

	status := model.AgentStatusIdle
	detail := "Ready"
	if len(targets) > 0 {
		suffix := ""
		if len(targets) > 1 {
			suffix = "s"
		}
		detail = fmt.Sprintf("Ready (%d target%s)", len(targets), suffix)
	}
	if strings.TrimSpace(in.InitialPrompt) != "" {
		status = model.AgentStatusWorking
		detail = "Starting task from initial prompt"
	}

	agent := model.Agent{
		ID:             fmt.Sprintf("agent-%s-%s", slug, shortRand()),
		Name:           name,
		NameSource:     nameSource,
		Cwd:            cwd,
		Command:        strings.TrimSpace(in.Command),
		Model:          strings.TrimSpace(in.Model),
		Targets:        targets,
		PermissionMode: strings.TrimSpace(in.PermissionMode),
		InitialPrompt:  strings.TrimSpace(in.InitialPrompt),
		Status:         status,
		StatusDetail:   detail,
		UpdatedAt:      "just now",
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	s.snap.Agents = append([]model.Agent{agent}, s.snap.Agents...)
	s.snap.Diffs[agent.ID] = map[model.DiffMode][]model.DiffFile{
		model.DiffModeWorking: {},
		model.DiffModeBranch:  {},
	}
	s.snap.Issues[agent.ID] = []model.ReviewIssue{}
	s.snap.Tests[agent.ID] = []model.TestCase{}
	s.snap.PRs[agent.ID] = []model.PullRequest{}

	if err := s.saveLocked(); err != nil {
		return model.Agent{}, err
	}
	s.RecordActivity(ActivitySessionStarted, agent.ID)
	return cloneAgent(agent), nil
}

func (s *Store) UpdateAgent(id string, in model.UpdateAgentInput) (model.Agent, error) {
	if in.Name == nil && in.Status == nil && in.StatusDetail == nil && in.ClaudeSessionID == nil {
		return model.Agent{}, fmt.Errorf("%w: no fields to update", ErrInvalidInput)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(id)
	if idx == -1 {
		return model.Agent{}, ErrNotFound
	}

	prev := s.snap.Agents[idx]
	agent := prev
	if in.Name != nil {
		trimmed := strings.TrimSpace(*in.Name)
		if trimmed == "" {
			return model.Agent{}, fmt.Errorf("%w: agent name cannot be empty", ErrInvalidInput)
		}
		agent.Name = trimmed
		agent.NameSource = model.AgentNameSourceManual
	}
	if in.Model != nil {
		agent.Model = strings.TrimSpace(*in.Model)
	}
	if in.Archived != nil {
		agent.Archived = *in.Archived
	}
	if in.ContextPercent != nil {
		pct := *in.ContextPercent
		if pct < 0 {
			pct = 0
		} else if pct > 100 {
			pct = 100
		}
		agent.ContextPercent = pct
	}
	if in.ContextTokens != nil {
		tok := *in.ContextTokens
		if tok < 0 {
			tok = 0
		}
		agent.ContextTokens = tok
	}
	if in.Status != nil {
		if !model.ValidAgentStatus(*in.Status) {
			return model.Agent{}, fmt.Errorf("%w: invalid agent status %q", ErrInvalidInput, *in.Status)
		}
		agent.Status = *in.Status
	}
	if in.StatusDetail != nil {
		agent.StatusDetail = strings.TrimSpace(*in.StatusDetail)
	}
	if in.ClaudeSessionID != nil {
		agent.ClaudeSessionID = strings.TrimSpace(*in.ClaudeSessionID)
	}
	if agent.Name == prev.Name &&
		agent.NameSource == prev.NameSource &&
		agent.Model == prev.Model &&
		agent.Archived == prev.Archived &&
		agent.ContextPercent == prev.ContextPercent &&
		agent.ContextTokens == prev.ContextTokens &&
		agent.Status == prev.Status &&
		agent.StatusDetail == prev.StatusDetail &&
		agent.ClaudeSessionID == prev.ClaudeSessionID {
		return cloneAgent(prev), nil
	}
	agent.UpdatedAt = "just now"
	s.snap.Agents[idx] = agent

	if err := s.saveLocked(); err != nil {
		return model.Agent{}, err
	}
	return cloneAgent(agent), nil
}

const maxAutoSessionNameRunes = 48

func sanitizeAutoSessionName(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if unicode.IsControl(r) {
			b.WriteByte(' ')
		} else {
			b.WriteRune(r)
		}
	}
	collapsed := strings.Join(strings.Fields(b.String()), " ")
	runes := []rune(collapsed)
	if len(runes) > maxAutoSessionNameRunes {
		collapsed = strings.TrimSpace(string(runes[:maxAutoSessionNameRunes]))
	}
	return collapsed
}

func isDefaultAgentName(name, cwd string) bool {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || strings.EqualFold(trimmed, "session") {
		return true
	}
	if strings.TrimSpace(cwd) == "" {
		return false
	}
	base := filepath.Base(filepath.Clean(model.ExpandHome(cwd)))
	return base != "" && base != "." && base != string(filepath.Separator) && strings.EqualFold(trimmed, base)
}

// NeedsAutoTitle reports whether the session still has an unlocked default title eligible for auto-naming.
func NeedsAutoTitle(agent model.Agent) bool {
	return agent.NameSource == model.AgentNameSourceDefault ||
		(agent.NameSource == "" && isDefaultAgentName(agent.Name, agent.Cwd))
}

// AutoRenameAgent renames an agent session only when its title was not manually set by the user.
func (s *Store) AutoRenameAgent(id, rawName string) (model.Agent, bool, error) {
	cleanName := sanitizeAutoSessionName(rawName)
	if cleanName == "" {
		return model.Agent{}, false, fmt.Errorf("%w: session name cannot be empty", ErrInvalidInput)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(id)
	if idx == -1 {
		return model.Agent{}, false, ErrNotFound
	}

	agent := s.snap.Agents[idx]
	eligible := agent.NameSource == model.AgentNameSourceDefault ||
		agent.NameSource == model.AgentNameSourceAuto ||
		(agent.NameSource == "" && isDefaultAgentName(agent.Name, agent.Cwd))
	if !eligible {
		return cloneAgent(agent), false, nil
	}

	if agent.Name == cleanName {
		if agent.NameSource != model.AgentNameSourceAuto {
			agent.NameSource = model.AgentNameSourceAuto
			s.snap.Agents[idx] = agent
			if err := s.saveLocked(); err != nil {
				return model.Agent{}, false, err
			}
		}
		return cloneAgent(agent), false, nil
	}

	agent.Name = cleanName
	agent.NameSource = model.AgentNameSourceAuto
	agent.UpdatedAt = "just now"
	s.snap.Agents[idx] = agent

	if err := s.saveLocked(); err != nil {
		return model.Agent{}, false, err
	}
	return cloneAgent(agent), true, nil
}

func (s *Store) DeleteAgent(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(id)
	if idx == -1 {
		return ErrNotFound
	}

	s.snap.Agents = slices.Delete(s.snap.Agents, idx, idx+1)
	delete(s.snap.Diffs, id)
	delete(s.snap.Plans, id)
	delete(s.snap.PlanHistory, id)
	delete(s.snap.Issues, id)
	delete(s.snap.Tests, id)
	delete(s.snap.PRs, id)

	if hp := s.planHistoryPath(id); hp != "" {
		_ = os.Remove(hp)
	}

	return s.saveLocked()
}

func (s *Store) AddTarget(agentID string, in model.CreateTargetInput) (model.WorkspaceTarget, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return model.WorkspaceTarget{}, ErrNotFound
	}
	if strings.TrimSpace(in.Name) == "" && strings.TrimSpace(in.Path) == "" {
		return model.WorkspaceTarget{}, fmt.Errorf("%w: target name or path is required", ErrInvalidInput)
	}

	target := buildTarget(in, "target")
	s.snap.Agents[idx].Targets = append(s.snap.Agents[idx].Targets, target)
	s.snap.Agents[idx].UpdatedAt = "just now"

	if err := s.saveLocked(); err != nil {
		return model.WorkspaceTarget{}, err
	}
	return cloneTarget(target), nil
}

func (s *Store) RemoveTarget(agentID, targetID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return ErrNotFound
	}

	targets := s.snap.Agents[idx].Targets
	tIdx := slices.IndexFunc(targets, func(t model.WorkspaceTarget) bool {
		return t.ID == targetID
	})
	if tIdx == -1 {
		return ErrNotFound
	}

	cleanPath := filepath.Clean(model.ExpandHome(targets[tIdx].Path))
	s.snap.Agents[idx].Targets = slices.Delete(targets, tIdx, tIdx+1)
	if cleanPath != "" && cleanPath != "." && s.snap.Agents[idx].TouchedRepos != nil {
		for k := range s.snap.Agents[idx].TouchedRepos {
			if filepath.Clean(model.ExpandHome(k)) == cleanPath {
				delete(s.snap.Agents[idx].TouchedRepos, k)
			}
		}
	}
	s.snap.Agents[idx].UpdatedAt = "just now"

	return s.saveLocked()
}

func (s *Store) UpdateTargetStats(agentID string, files []model.DiffFile, branchByTarget map[string]string) (model.Agent, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return model.Agent{}, false
	}

	addByTarget := make(map[string]int)
	delByTarget := make(map[string]int)
	countByTarget := make(map[string]int)
	for _, f := range files {
		addByTarget[f.TargetID] += f.Additions
		delByTarget[f.TargetID] += f.Deletions
		countByTarget[f.TargetID]++
	}

	changed := false
	targets := s.snap.Agents[idx].Targets
	for i := range targets {
		tgt := &targets[i]
		add := addByTarget[tgt.ID]
		del := delByTarget[tgt.ID]
		cnt := countByTarget[tgt.ID]
		branch := branchByTarget[tgt.ID]
		if tgt.Additions != add || tgt.Deletions != del || tgt.FilesChanged != cnt || (branch != "" && tgt.Branch != branch) {
			tgt.Additions = add
			tgt.Deletions = del
			tgt.FilesChanged = cnt
			if branch != "" {
				tgt.Branch = branch
			}
			changed = true
		}
	}

	if !changed {
		return model.Agent{}, false
	}

	s.snap.Agents[idx].UpdatedAt = "just now"
	_ = s.saveLocked()
	return cloneAgent(s.snap.Agents[idx]), true
}

func (s *Store) RecordSessionTouch(agentID, repoRoot, relPath string, allFiles bool) (model.Agent, bool, bool, error) {
	cleanRoot := filepath.Clean(model.ExpandHome(repoRoot))
	if cleanRoot == "" || cleanRoot == "." {
		return model.Agent{}, false, false, fmt.Errorf("%w: repoRoot is required", ErrInvalidInput)
	}
	normRel := filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(relPath), "./"))
	if normRel == "." {
		normRel = ""
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return model.Agent{}, false, false, ErrNotFound
	}

	agent := &s.snap.Agents[idx]
	if agent.TouchedRepos == nil {
		agent.TouchedRepos = make(map[string]model.SessionRepoTouch)
	}

	entry, exists := agent.TouchedRepos[cleanRoot]
	changed := !exists
	if allFiles && !entry.AllFiles {
		entry.AllFiles = true
		changed = true
	} else if normRel != "" && !slices.Contains(entry.Files, normRel) {
		entry.Files = append(entry.Files, normRel)
		changed = true
	}
	agent.TouchedRepos[cleanRoot] = entry

	targetAdded := false
	hasTarget := false
	for _, tgt := range agent.Targets {
		if filepath.Clean(model.ExpandHome(tgt.Path)) == cleanRoot {
			hasTarget = true
			break
		}
	}
	if !hasTarget {
		newTarget := buildTarget(model.CreateTargetInput{
			Name: filepath.Base(cleanRoot),
			Path: cleanRoot,
			Kind: model.TargetKindRepo,
		}, "repo")
		agent.Targets = append(agent.Targets, newTarget)
		targetAdded = true
		changed = true
	}

	if !changed {
		return cloneAgent(*agent), false, false, nil
	}

	agent.UpdatedAt = "just now"
	if err := s.saveLocked(); err != nil {
		return model.Agent{}, false, false, err
	}
	return cloneAgent(*agent), targetAdded, true, nil
}

func (s *Store) GetDiff(agentID string, mode model.DiffMode) ([]model.DiffFile, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	byMode, ok := s.snap.Diffs[agentID]
	if !ok {
		return []model.DiffFile{}, nil
	}
	return cloneDiffFiles(byMode[mode]), nil
}

func (s *Store) GetPlan(agentID string) (*model.AgentPlan, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	plan := s.snap.Plans[agentID]
	if plan == nil {
		return nil, nil
	}
	cp := clonePlan(*plan)
	return &cp, nil
}

func (s *Store) GetPlanHistory(agentID string) ([]model.AgentPlan, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	history := s.snap.PlanHistory[agentID]
	out := make([]model.AgentPlan, len(history))
	for i, p := range history {
		out[i] = clonePlan(p)
	}
	return out, nil
}

func (s *Store) UpsertPlan(agentID string, plan model.AgentPlan) (model.AgentPlan, error) {
	if strings.TrimSpace(plan.Title) == "" {
		return model.AgentPlan{}, fmt.Errorf("%w: plan title is required", ErrInvalidInput)
	}
	if plan.Status == "" {
		plan.Status = model.PlanStatusDraft
	} else if !model.ValidPlanStatus(plan.Status) {
		return model.AgentPlan{}, fmt.Errorf("%w: invalid plan status %q", ErrInvalidInput, plan.Status)
	}
	for i := range plan.Steps {
		if plan.Steps[i].Status == "" {
			plan.Steps[i].Status = "pending"
		} else if !model.ValidPlanStepStatus(plan.Steps[i].Status) {
			return model.AgentPlan{}, fmt.Errorf("%w: invalid step status %q", ErrInvalidInput, plan.Steps[i].Status)
		}
		if plan.Steps[i].ID == "" {
			plan.Steps[i].ID = fmt.Sprintf("step-%d", i+1)
		}
	}

	if len(plan.DecisionOptions) > 0 {
		cleanedOpts := make([]model.PlanDecisionOption, 0, len(plan.DecisionOptions))
		for _, opt := range plan.DecisionOptions {
			q := strings.TrimSpace(opt.Question)
			if q == "" {
				continue
			}
			var choices []string
			for _, c := range opt.Options {
				if trimmed := strings.TrimSpace(c); trimmed != "" {
					choices = append(choices, trimmed)
				}
			}
			if len(choices) == 0 {
				continue
			}
			cleanedOpts = append(cleanedOpts, model.PlanDecisionOption{
				Question:    q,
				Options:     choices,
				Recommended: strings.TrimSpace(opt.Recommended),
			})
		}
		plan.DecisionOptions = cleanedOpts
	}

	if len(plan.Verification) > 0 {
		cleanedVerify := make([]model.PlanVerificationItem, 0, len(plan.Verification))
		for _, v := range plan.Verification {
			label := strings.TrimSpace(v.Label)
			cmd := strings.TrimSpace(v.Command)
			if label == "" && cmd == "" {
				continue
			}
			if label == "" {
				label = cmd
			}
			st := strings.TrimSpace(v.Status)
			if st == "" {
				st = "pending"
			} else if !model.ValidPlanVerificationStatus(st) {
				return model.AgentPlan{}, fmt.Errorf("%w: invalid verification status %q", ErrInvalidInput, v.Status)
			}
			vid := strings.TrimSpace(v.ID)
			if vid == "" {
				vid = fmt.Sprintf("verify-%d", len(cleanedVerify)+1)
			}
			cleanedVerify = append(cleanedVerify, model.PlanVerificationItem{
				ID:      vid,
				Label:   label,
				Command: cmd,
				Status:  st,
				Note:    strings.TrimSpace(v.Note),
			})
		}
		plan.Verification = cleanedVerify
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return model.AgentPlan{}, ErrNotFound
	}

	existing := s.snap.Plans[agentID]
	if plan.ID == "" {
		if existing != nil && existing.ID != "" {
			plan.ID = existing.ID
		} else {
			plan.ID = fmt.Sprintf("plan-%s", shortRand())
		}
	}
	plan.AgentID = agentID
	if plan.Version <= 0 {
		if existing != nil {
			plan.Version = existing.Version + 1
		} else {
			plan.Version = 1
		}
	}
	if plan.Questions == nil {
		plan.Questions = []string{}
	}
	if plan.Risks == nil {
		plan.Risks = []string{}
	}
	if plan.Steps == nil {
		plan.Steps = []model.PlanStep{}
	}
	plan.UpdatedAt = "just now"

	if existing != nil && plan.Version > existing.Version {
		hist := s.snap.PlanHistory[agentID]
		if len(hist) == 0 || hist[len(hist)-1].Version != existing.Version {
			hist = append(hist, clonePlan(*existing))
			if len(hist) > 10 {
				hist = hist[len(hist)-10:]
			}
			s.snap.PlanHistory[agentID] = hist
			if err := s.savePlanHistoryLocked(agentID); err != nil {
				return model.AgentPlan{}, err
			}
		}
	}

	stored := clonePlan(plan)
	prevApproved := existing != nil && existing.Status == model.PlanStatusApproved
	s.snap.Plans[agentID] = &stored

	if plan.Status == model.PlanStatusDraft {
		s.snap.Agents[idx].Status = model.AgentStatusNeedsAttention
		s.snap.Agents[idx].StatusDetail = fmt.Sprintf("Plan v%d ready for review", plan.Version)
	} else if plan.Status == model.PlanStatusExecuting {
		s.snap.Agents[idx].Status = model.AgentStatusWorking
		s.snap.Agents[idx].StatusDetail = fmt.Sprintf("Executing Plan v%d", plan.Version)
	}
	s.snap.Agents[idx].UpdatedAt = "just now"

	if err := s.saveLocked(); err != nil {
		return model.AgentPlan{}, err
	}
	if plan.Status == model.PlanStatusApproved && !prevApproved {
		s.RecordActivity(ActivityPlanApproved, agentID)
	}
	return clonePlan(stored), nil
}

func (s *Store) UpdatePlanStep(agentID, stepID, status string) (model.AgentPlan, error) {
	if !model.ValidPlanStepStatus(status) {
		return model.AgentPlan{}, fmt.Errorf("%w: invalid step status %q", ErrInvalidInput, status)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return model.AgentPlan{}, ErrNotFound
	}
	plan := s.snap.Plans[agentID]
	if plan == nil {
		return model.AgentPlan{}, ErrNotFound
	}

	sIdx := slices.IndexFunc(plan.Steps, func(st model.PlanStep) bool {
		return st.ID == stepID
	})
	if sIdx == -1 {
		return model.AgentPlan{}, ErrNotFound
	}
	plan.Steps[sIdx].Status = status
	if (status == "in_progress" || status == "done") &&
		(plan.Status == model.PlanStatusDraft || plan.Status == model.PlanStatusApproved) {
		plan.Status = model.PlanStatusExecuting
	}
	if len(plan.Steps) > 0 {
		allFinished := true
		anyDone := false
		for _, st := range plan.Steps {
			if st.Status == "done" {
				anyDone = true
			} else if st.Status != "skipped" {
				allFinished = false
				break
			}
		}
		if allFinished && anyDone {
			plan.Status = model.PlanStatusCompleted
		} else if plan.Status == model.PlanStatusCompleted && (status == "pending" || status == "in_progress") {
			plan.Status = model.PlanStatusExecuting
		}
	}
	plan.UpdatedAt = "just now"

	if err := s.saveLocked(); err != nil {
		return model.AgentPlan{}, err
	}
	return clonePlan(*plan), nil
}

func (s *Store) UpdatePlanVerificationBatch(agentID string, updates []model.VerificationUpdateInput) (model.AgentPlan, int, error) {
	if len(updates) == 0 {
		return model.AgentPlan{}, 0, fmt.Errorf("%w: updates cannot be empty", ErrInvalidInput)
	}

	type parsedVerification struct {
		upd    model.VerificationUpdateInput
		status string
		note   string
	}
	parsed := make([]parsedVerification, 0, len(updates))
	for _, u := range updates {
		status, ok := model.NormalizePlanVerificationStatus(u.Status)
		if !ok {
			return model.AgentPlan{}, 0, fmt.Errorf("%w: invalid verification status %q", ErrInvalidInput, u.Status)
		}
		parsed = append(parsed, parsedVerification{
			upd:    u,
			status: status,
			note:   strings.TrimSpace(u.Note),
		})
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return model.AgentPlan{}, 0, ErrNotFound
	}
	plan := s.snap.Plans[agentID]
	if plan == nil {
		return model.AgentPlan{}, 0, ErrNotFound
	}

	matchedCount := 0
	for _, item := range parsed {
		u := item.upd
		matchIdx := -1

		if id := strings.TrimSpace(u.ID); id != "" {
			for i := range plan.Verification {
				if plan.Verification[i].ID == id {
					matchIdx = i
					break
				}
			}
		}

		cleanLabel := strings.ToLower(strings.TrimSpace(u.Label))
		if matchIdx == -1 && cleanLabel != "" {
			for i := range plan.Verification {
				lbl := strings.ToLower(strings.TrimSpace(plan.Verification[i].Label))
				cmd := strings.ToLower(strings.TrimSpace(plan.Verification[i].Command))
				if lbl == cleanLabel || cmd == cleanLabel {
					matchIdx = i
					break
				}
			}
		}
		if matchIdx == -1 && cleanLabel != "" {
			for i := range plan.Verification {
				lbl := strings.ToLower(strings.TrimSpace(plan.Verification[i].Label))
				cmd := strings.ToLower(strings.TrimSpace(plan.Verification[i].Command))
				if strings.Contains(lbl, cleanLabel) || strings.Contains(cleanLabel, lbl) ||
					(cmd != "" && (strings.Contains(cmd, cleanLabel) || strings.Contains(cleanLabel, cmd))) {
					matchIdx = i
					break
				}
			}
		}

		if matchIdx == -1 {
			continue
		}

		plan.Verification[matchIdx].Status = item.status
		plan.Verification[matchIdx].Note = item.note
		matchedCount++
	}

	if matchedCount == 0 {
		return model.AgentPlan{}, 0, fmt.Errorf("%w: no matching verification items found", ErrNotFound)
	}

	plan.UpdatedAt = "just now"
	if err := s.saveLocked(); err != nil {
		return model.AgentPlan{}, 0, err
	}
	return clonePlan(*plan), matchedCount, nil
}

// PromoteDraftPlanToExecuting advances an agent's active draft/approved plan to executing.
func (s *Store) PromoteDraftPlanToExecuting(agentID string) (model.AgentPlan, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return model.AgentPlan{}, false, ErrNotFound
	}
	plan := s.snap.Plans[agentID]
	if plan == nil || (plan.Status != model.PlanStatusDraft && plan.Status != model.PlanStatusApproved) {
		return model.AgentPlan{}, false, nil
	}

	plan.Status = model.PlanStatusExecuting
	plan.UpdatedAt = "just now"
	if err := s.saveLocked(); err != nil {
		return model.AgentPlan{}, false, err
	}
	return clonePlan(*plan), true, nil
}

func (s *Store) GetIssues(agentID string) ([]model.ReviewIssue, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	return cloneIssues(s.snap.Issues[agentID]), nil
}

func issuePRScope(repo string, number int) string {
	cleanRepo := strings.ToLower(strings.TrimSpace(repo))
	if cleanRepo == "" || number <= 0 {
		return ""
	}
	return cleanRepo + "#" + strconv.Itoa(number)
}

func (s *Store) UpsertIssues(agentID string, incoming []model.ReviewIssue) ([]model.ReviewIssue, error) {
	return s.UpsertIssuesScoped(agentID, incoming, nil, false)
}

func (s *Store) UpsertIssuesScoped(agentID string, incoming []model.ReviewIssue, scopePR *model.PRReviewContext, replaceAll bool) ([]model.ReviewIssue, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return nil, ErrNotFound
	}

	incomingScopes := make(map[string]bool)
	if scopePR != nil {
		repo, num, _ := model.NormalizePRContext(scopePR.Repo, scopePR.Number, scopePR.URL)
		if sc := issuePRScope(repo, num); sc != "" {
			incomingScopes[sc] = true
		}
	}
	for _, iss := range incoming {
		repo, num, _ := model.NormalizePRContext(iss.PRRepo, iss.PRNumber, iss.PRURL)
		if sc := issuePRScope(repo, num); sc != "" {
			incomingScopes[sc] = true
		}
	}
	preserveOtherPRs := !replaceAll && len(incomingScopes) > 0

	agent := s.snap.Agents[idx]
	type prevIssueEntry struct {
		id         string
		filePath   string
		title      string
		scope      string
		status     model.IssueStatus
		resolution string
		commentID  int64
		commentURL string
		raw        model.ReviewIssue
	}
	existingByID := make(map[string]prevIssueEntry, len(s.snap.Issues[agentID]))
	existingByKey := make(map[string]prevIssueEntry, len(s.snap.Issues[agentID]))
	prevList := make([]prevIssueEntry, 0, len(s.snap.Issues[agentID]))
	issueKey := func(iss model.ReviewIssue) string {
		cleanTitle := strings.ToLower(strings.TrimSpace(iss.Title))
		return fmt.Sprintf("%s|%d|%s|%d|%s", strings.ToLower(strings.TrimSpace(iss.PRRepo)), iss.PRNumber, normalizeIssueMatchPath(iss.FilePath), iss.LineNumber, cleanTitle)
	}
	var kept []model.ReviewIssue
	usedIDs := make(map[string]bool, len(s.snap.Issues[agentID]))
	for _, old := range s.snap.Issues[agentID] {
		normOld, _ := model.SanitizeRaisedIssue(old)
		normOld.PRRepo, normOld.PRNumber, normOld.PRURL = model.NormalizePRContext(normOld.PRRepo, normOld.PRNumber, normOld.PRURL)
		oldScope := issuePRScope(normOld.PRRepo, normOld.PRNumber)
		if preserveOtherPRs && oldScope != "" && !incomingScopes[oldScope] {
			kept = append(kept, normOld)
			if normOld.ID != "" {
				usedIDs[normOld.ID] = true
			}
			continue
		}
		entry := prevIssueEntry{
			id:         normOld.ID,
			filePath:   normOld.FilePath,
			title:      strings.TrimSpace(normOld.Title),
			scope:      oldScope,
			status:     normOld.Status,
			resolution: normOld.Resolution,
			commentID:  normOld.GitHubCommentID,
			commentURL: normOld.GitHubCommentURL,
			raw:        normOld,
		}
		if normOld.ID != "" {
			existingByID[normOld.ID] = entry
		}
		existingByKey[issueKey(normOld)] = entry
		prevList = append(prevList, entry)
	}

	matchedPrevIDs := make(map[string]bool, len(prevList))
	resolved := make([]model.ReviewIssue, 0, len(incoming))
	for i, iss := range incoming {
		iss, _ = model.SanitizeRaisedIssue(iss)
		if strings.TrimSpace(iss.Title) == "" {
			return nil, fmt.Errorf("%w: issue title is required", ErrInvalidInput)
		}
		if iss.Severity == "" {
			iss.Severity = model.SeverityMedium
		} else if !model.ValidIssueSeverity(iss.Severity) {
			return nil, fmt.Errorf("%w: invalid issue severity %q", ErrInvalidInput, iss.Severity)
		}
		if iss.Status != "" && !model.ValidIssueStatus(iss.Status) {
			return nil, fmt.Errorf("%w: invalid issue status %q", ErrInvalidInput, iss.Status)
		}
		iss.AgentID = agentID
		iss.PRRepo, iss.PRNumber, iss.PRURL = model.NormalizePRContext(iss.PRRepo, iss.PRNumber, iss.PRURL)

		var prev prevIssueEntry
		hasPrev := false
		if iss.ID != "" {
			prev, hasPrev = existingByID[iss.ID]
		}
		if !hasPrev {
			prev, hasPrev = existingByKey[issueKey(iss)]
		}
		if !hasPrev {
			issScope := issuePRScope(iss.PRRepo, iss.PRNumber)
			cleanTitle := strings.TrimSpace(iss.Title)
			for _, candidate := range prevList {
				if !strings.EqualFold(candidate.title, cleanTitle) {
					continue
				}
				if !issuePathsMatch(candidate.filePath, iss.FilePath) {
					continue
				}
				if candidate.scope != "" && issScope != "" && candidate.scope != issScope {
					continue
				}
				prev = candidate
				hasPrev = true
				break
			}
		}

		if hasPrev && prev.id != "" {
			matchedPrevIDs[prev.id] = true
			if iss.ID == "" && !usedIDs[prev.id] {
				iss.ID = prev.id
			}
		}
		if iss.ID == "" {
			iss.ID = fmt.Sprintf("iss-%s-%d", shortRand(), i+1)
		}
		if usedIDs[iss.ID] {
			candidate := iss.ID
			if iss.PRNumber > 0 {
				candidate = fmt.Sprintf("%s-pr%d", iss.ID, iss.PRNumber)
			}
			if usedIDs[candidate] {
				candidate = fmt.Sprintf("iss-%s-%d", shortRand(), i+1)
			}
			iss.ID = candidate
		}
		usedIDs[iss.ID] = true
		if iss.EndLine <= iss.LineNumber {
			iss.EndLine = 0
		}
		if iss.DiffSide != "" {
			if strings.EqualFold(strings.TrimSpace(iss.DiffSide), "LEFT") {
				iss.DiffSide = "LEFT"
			} else {
				iss.DiffSide = "RIGHT"
			}
		}
		if iss.TargetID == "" {
			for _, tgt := range agent.Targets {
				if tgt.Name == iss.TargetName {
					iss.TargetID = tgt.ID
					break
				}
			}
			if iss.TargetID == "" && len(agent.Targets) > 0 {
				iss.TargetID = agent.Targets[0].ID
				if iss.TargetName == "" {
					iss.TargetName = agent.Targets[0].Name
				}
			}
		}
		if iss.Category == "" {
			iss.Category = "bug"
		}
		if hasPrev {
			if iss.Status == "" {
				if prev.status != model.IssueStatusOpen && prev.status != "" {
					iss.Status = prev.status
				} else {
					iss.Status = model.IssueStatusOpen
				}
			} else if iss.Status == model.IssueStatusOpen && prev.status != model.IssueStatusOpen && prev.status != "" {
				iss.Status = prev.status
			}
			if iss.Resolution == "" && iss.Status != model.IssueStatusOpen {
				iss.Resolution = prev.resolution
			}
			if iss.GitHubCommentID == 0 && prev.commentID != 0 {
				iss.GitHubCommentID = prev.commentID
				iss.GitHubCommentURL = prev.commentURL
			}
		} else if iss.Status == "" {
			iss.Status = model.IssueStatusOpen
		}
		if iss.CreatedAt == "" {
			iss.CreatedAt = "just now"
		}
		resolved = append(resolved, iss)
	}

	if !replaceAll {
		for _, entry := range prevList {
			if matchedPrevIDs[entry.id] {
				continue
			}
			if len(incoming) > 0 || (entry.status == model.IssueStatusDismissed &&
				strings.EqualFold(strings.TrimSpace(entry.resolution), "dismissed by user")) {
				kept = append(kept, entry.raw)
			}
		}
	}

	merged := make([]model.ReviewIssue, 0, len(kept)+len(resolved))
	merged = append(merged, kept...)
	merged = append(merged, resolved...)

	slices.SortStableFunc(merged, func(a, b model.ReviewIssue) int {
		if rA, rB := model.IssueSeverityRank(a.Severity), model.IssueSeverityRank(b.Severity); rA != rB {
			return rA - rB
		}
		if c := strings.Compare(a.FilePath, b.FilePath); c != 0 {
			return c
		}
		return a.LineNumber - b.LineNumber
	})

	s.snap.Issues[agentID] = merged
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return cloneIssues(merged), nil
}

func (s *Store) RecordIssuesGitHubComment(agentID string, issueIDs []string, commentID int64, commentURL string) ([]model.ReviewIssue, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	want := make(map[string]struct{}, len(issueIDs))
	for _, id := range issueIDs {
		want[id] = struct{}{}
	}
	issues := s.snap.Issues[agentID]
	matched := 0
	trimmedURL := strings.TrimSpace(commentURL)
	for i := range issues {
		if _, ok := want[issues[i].ID]; ok {
			issues[i].GitHubCommentID = commentID
			issues[i].GitHubCommentURL = trimmedURL
			matched++
		}
	}
	if matched == 0 {
		return nil, ErrNotFound
	}

	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return cloneIssues(issues), nil
}

func normalizeIssueMatchPath(p string) string {
	s := strings.TrimSpace(filepath.ToSlash(p))
	s = strings.TrimPrefix(s, "./")
	s = strings.TrimPrefix(s, "/")
	return s
}

func issuePathsMatch(a, b string) bool {
	na, nb := normalizeIssueMatchPath(a), normalizeIssueMatchPath(b)
	if na == "" || nb == "" {
		return false
	}
	return na == nb || strings.HasSuffix(na, "/"+nb) || strings.HasSuffix(nb, "/"+na)
}

func (s *Store) UpdateIssuesBatch(agentID string, updates []model.IssueUpdateInput) ([]model.ReviewIssue, int, error) {
	issues, matched, _, err := s.UpdateIssuesBatchOpts(agentID, updates, false)
	return issues, matched, err
}

func (s *Store) UpdateIssuesBatchOpts(agentID string, updates []model.IssueUpdateInput, protectUserDismissed bool) ([]model.ReviewIssue, int, int, error) {
	if len(updates) == 0 {
		return nil, 0, 0, fmt.Errorf("%w: updates cannot be empty", ErrInvalidInput)
	}

	type parsedUpdate struct {
		upd        model.IssueUpdateInput
		status     model.IssueStatus
		resolution string
	}
	parsed := make([]parsedUpdate, 0, len(updates))
	for _, u := range updates {
		status, label, ok := model.NormalizeIssueStatus(u.Status)
		if !ok {
			return nil, 0, 0, fmt.Errorf("%w: invalid issue status %q", ErrInvalidInput, u.Status)
		}
		resLabel := strings.TrimSpace(u.Resolution)
		if status == model.IssueStatusOpen {
			resLabel = ""
		} else if resLabel == "" {
			resLabel = label
		}
		parsed = append(parsed, parsedUpdate{
			upd:        u,
			status:     status,
			resolution: resLabel,
		})
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, 0, 0, ErrNotFound
	}

	issues := s.snap.Issues[agentID]
	matchedCount := 0
	skippedUserDismissed := 0
	for _, item := range parsed {
		u := item.upd
		matchIdx := -1

		if id := strings.TrimSpace(u.IssueID); id != "" {
			for i := range issues {
				if issues[i].ID == id {
					matchIdx = i
					break
				}
			}
		}

		if matchIdx == -1 && strings.TrimSpace(u.FilePath) != "" && u.LineNumber > 0 {
			for i := range issues {
				if issuePathsMatch(issues[i].FilePath, u.FilePath) && issues[i].LineNumber == u.LineNumber {
					matchIdx = i
					break
				}
			}
		}

		cleanTitle := strings.ToLower(strings.TrimSpace(u.Title))
		if matchIdx == -1 && strings.TrimSpace(u.FilePath) != "" && cleanTitle != "" {
			for i := range issues {
				t := strings.ToLower(strings.TrimSpace(issues[i].Title))
				if issuePathsMatch(issues[i].FilePath, u.FilePath) && (t == cleanTitle || strings.Contains(t, cleanTitle) || strings.Contains(cleanTitle, t)) {
					matchIdx = i
					break
				}
			}
		}

		if matchIdx == -1 && cleanTitle != "" {
			for i := range issues {
				t := strings.ToLower(strings.TrimSpace(issues[i].Title))
				if t == cleanTitle || strings.Contains(t, cleanTitle) || strings.Contains(cleanTitle, t) {
					matchIdx = i
					break
				}
			}
		}

		if matchIdx == -1 {
			continue
		}

		if protectUserDismissed &&
			item.status == model.IssueStatusOpen &&
			issues[matchIdx].Status == model.IssueStatusDismissed &&
			strings.EqualFold(strings.TrimSpace(issues[matchIdx].Resolution), "dismissed by user") {
			skippedUserDismissed++
			continue
		}

		issues[matchIdx].Status = item.status
		issues[matchIdx].Resolution = item.resolution
		matchedCount++
	}

	if matchedCount == 0 && skippedUserDismissed == 0 {
		return nil, 0, 0, fmt.Errorf("%w: no matching issues found", ErrNotFound)
	}
	if matchedCount == 0 {
		return cloneIssues(issues), 0, skippedUserDismissed, nil
	}

	if err := s.saveLocked(); err != nil {
		return nil, 0, 0, err
	}
	return cloneIssues(issues), matchedCount, skippedUserDismissed, nil
}

func (s *Store) GetTests(agentID string) ([]model.TestCase, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	return cloneTests(s.snap.Tests[agentID]), nil
}

func (s *Store) UpsertTests(agentID string, incoming []model.TestCase, replace bool) ([]model.TestCase, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}

	existing := s.snap.Tests[agentID]
	var next []model.TestCase
	if !replace && len(existing) > 0 {
		next = cloneTests(existing)
	}

	findIndex := func(id, title string) int {
		if id != "" {
			for i := range next {
				if next[i].ID == id {
					return i
				}
			}
		}
		if title != "" {
			lower := strings.ToLower(title)
			for i := range next {
				if strings.ToLower(next[i].Title) == lower {
					return i
				}
			}
		}
		return -1
	}

	existingByID := make(map[string]model.TestCase, len(existing))
	existingByTitle := make(map[string]model.TestCase, len(existing))
	for _, tc := range existing {
		if tc.ID != "" {
			existingByID[tc.ID] = tc
		}
		if tc.Title != "" {
			existingByTitle[strings.ToLower(tc.Title)] = tc
		}
	}

	for _, raw := range incoming {
		rawStatusSpecified := strings.TrimSpace(string(raw.Status)) != ""
		tc := model.NormalizeTestCase(raw)
		if tc.Title == "" {
			continue
		}

		prev, hasPrev := existingByID[tc.ID]
		if !hasPrev {
			prev, hasPrev = existingByTitle[strings.ToLower(tc.Title)]
		}
		if hasPrev {
			if tc.ID == "" {
				tc.ID = prev.ID
			}
			if !rawStatusSpecified && prev.Status != "" && prev.Status != model.TestStatusPending {
				tc.Status = prev.Status
				if tc.Evidence == "" {
					tc.Evidence = prev.Evidence
				}
			}
		}
		if tc.ID == "" {
			tc.ID = fmt.Sprintf("tc-%s", shortRand())
		}
		if tc.UpdatedAt == "" {
			tc.UpdatedAt = "just now"
		}

		if !replace {
			if idx := findIndex(tc.ID, tc.Title); idx != -1 {
				next[idx] = tc
				continue
			}
		}
		next = append(next, tc)
	}

	s.snap.Tests[agentID] = next
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return cloneTests(next), nil
}

func (s *Store) UpdateTestsBatch(agentID string, updates []model.TestUpdateInput) ([]model.TestCase, int, error) {
	if len(updates) == 0 {
		return nil, 0, fmt.Errorf("%w: updates cannot be empty", ErrInvalidInput)
	}
	for _, u := range updates {
		status := model.TestStatus(strings.ToLower(strings.TrimSpace(string(u.Status))))
		if !model.ValidTestStatus(status) {
			return nil, 0, fmt.Errorf("%w: invalid test status %q", ErrInvalidInput, u.Status)
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, 0, ErrNotFound
	}

	tests := s.snap.Tests[agentID]
	matchedCount := 0
	newlyPassed := 0
	for _, u := range updates {
		status := model.TestStatus(strings.ToLower(strings.TrimSpace(string(u.Status))))
		matchIdx := -1
		if id := strings.TrimSpace(u.TestID); id != "" {
			for i := range tests {
				if tests[i].ID == id {
					matchIdx = i
					break
				}
			}
		}
		cleanTitle := strings.ToLower(strings.TrimSpace(u.Title))
		if matchIdx == -1 && cleanTitle != "" {
			for i := range tests {
				if strings.ToLower(strings.TrimSpace(tests[i].Title)) == cleanTitle {
					matchIdx = i
					break
				}
			}
		}
		if matchIdx == -1 && cleanTitle != "" {
			for i := range tests {
				t := strings.ToLower(strings.TrimSpace(tests[i].Title))
				if strings.Contains(t, cleanTitle) || strings.Contains(cleanTitle, t) {
					matchIdx = i
					break
				}
			}
		}
		if matchIdx == -1 {
			continue
		}
		if status == model.TestStatusPassed && tests[matchIdx].Status != model.TestStatusPassed {
			newlyPassed++
		}
		tests[matchIdx].Status = status
		if u.Evidence != nil {
			tests[matchIdx].Evidence = strings.TrimSpace(*u.Evidence)
		}
		tests[matchIdx].UpdatedAt = "just now"
		matchedCount++
	}

	if matchedCount == 0 {
		return nil, 0, fmt.Errorf("%w: no matching tests found", ErrNotFound)
	}

	if err := s.saveLocked(); err != nil {
		return nil, 0, err
	}
	for i := 0; i < newlyPassed; i++ {
		s.RecordActivity(ActivityTestPassed, agentID)
	}
	return cloneTests(tests), matchedCount, nil
}

func (s *Store) DeleteTest(agentID, testID string) ([]model.TestCase, error) {
	id := strings.TrimSpace(testID)
	if id == "" {
		return nil, fmt.Errorf("%w: test id is required", ErrInvalidInput)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}

	tests := s.snap.Tests[agentID]
	idx := -1
	for i := range tests {
		if tests[i].ID == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		return nil, ErrNotFound
	}
	tests = slices.Delete(tests, idx, idx+1)
	s.snap.Tests[agentID] = tests
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return cloneTests(tests), nil
}

func (s *Store) GetPRs(agentID string) ([]model.PullRequest, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	return clonePRs(s.snap.PRs[agentID]), nil
}

func buildTarget(in model.CreateTargetInput, fallbackSlug string) model.WorkspaceTarget {
	rawPath := strings.TrimSpace(in.Path)
	var inspected *git.DirInfo
	if rawPath != "" {
		d := git.InspectDir(rawPath)
		inspected = &d
	}

	kind := in.Kind
	if kind == "" {
		if inspected != nil && inspected.Exists {
			if inspected.IsWorktree {
				kind = model.TargetKindWorktree
			} else if inspected.IsGitRepo {
				kind = model.TargetKindRepo
			} else {
				kind = model.TargetKindFolder
			}
		} else {
			kind = model.TargetKindWorktree
		}
	}

	name := strings.TrimSpace(in.Name)
	if name == "" && inspected != nil && inspected.Name != "" {
		name = inspected.Name
	}
	slug := slugify(name, fallbackSlug)
	if name == "" {
		name = slug
	}

	path := rawPath
	if inspected != nil {
		path = inspected.Path
	} else {
		base := git.DefaultBaseDir()
		if kind == model.TargetKindWorktree {
			path = filepath.Join(base, ".harbor", "worktrees", slug)
		} else {
			path = filepath.Join(base, slug)
		}
	}

	var branch, baseBranch string
	if kind != model.TargetKindFolder {
		branch = strings.TrimSpace(in.Branch)
		if branch == "" && inspected != nil && inspected.Branch != "" {
			branch = inspected.Branch
		}
		if branch == "" && (inspected == nil || !inspected.Exists) {
			branch = "agent/" + slug
		}
		baseBranch = strings.TrimSpace(in.BaseBranch)
		if baseBranch == "" && strings.TrimSpace(in.Branch) != "" {
			baseBranch = "main"
		}
	}

	return model.WorkspaceTarget{
		ID:         fmt.Sprintf("tgt-%s-%s", slug, shortRand()),
		Name:       name,
		Path:       path,
		Kind:       kind,
		Branch:     branch,
		BaseBranch: baseBranch,
	}
}

func slugify(value, fallback string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(value)) {
		if (r >= 'a' && r <= 'z') || unicode.IsDigit(r) {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return fallback
	}
	return out
}

func shortRand() string {
	var buf [4]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "00000000"
	}
	return hex.EncodeToString(buf[:])
}

func cloneTarget(t model.WorkspaceTarget) model.WorkspaceTarget {
	if t.PRNumber != nil {
		n := *t.PRNumber
		t.PRNumber = &n
	}
	return t
}

func cloneAgent(a model.Agent) model.Agent {
	targets := make([]model.WorkspaceTarget, len(a.Targets))
	for i, t := range a.Targets {
		targets[i] = cloneTarget(t)
	}
	a.Targets = targets
	if a.TouchedRepos != nil {
		cp := make(map[string]model.SessionRepoTouch, len(a.TouchedRepos))
		for k, v := range a.TouchedRepos {
			cp[k] = model.SessionRepoTouch{
				Files:    slices.Clone(v.Files),
				AllFiles: v.AllFiles,
			}
		}
		a.TouchedRepos = cp
	}
	return a
}

func cloneAgents(list []model.Agent) []model.Agent {
	out := make([]model.Agent, len(list))
	for i, a := range list {
		out[i] = cloneAgent(a)
	}
	return out
}

func cloneDiffFiles(files []model.DiffFile) []model.DiffFile {
	if len(files) == 0 {
		return []model.DiffFile{}
	}
	out := make([]model.DiffFile, len(files))
	for i, f := range files {
		hunks := make([]model.DiffHunk, len(f.Hunks))
		for j, h := range f.Hunks {
			lines := make([]model.DiffLine, len(h.Lines))
			for k, l := range h.Lines {
				if l.OldLine != nil {
					v := *l.OldLine
					l.OldLine = &v
				}
				if l.NewLine != nil {
					v := *l.NewLine
					l.NewLine = &v
				}
				lines[k] = l
			}
			h.Lines = lines
			hunks[j] = h
		}
		f.Hunks = hunks
		out[i] = f
	}
	return out
}

func clonePlan(p model.AgentPlan) model.AgentPlan {
	p.Questions = slices.Clone(p.Questions)
	if p.Questions == nil {
		p.Questions = []string{}
	}
	if p.DecisionOptions != nil {
		opts := make([]model.PlanDecisionOption, len(p.DecisionOptions))
		for i, o := range p.DecisionOptions {
			o.Options = slices.Clone(o.Options)
			opts[i] = o
		}
		p.DecisionOptions = opts
	}
	p.Risks = slices.Clone(p.Risks)
	if p.Risks == nil {
		p.Risks = []string{}
	}
	p.Verification = slices.Clone(p.Verification)
	steps := make([]model.PlanStep, len(p.Steps))
	for i, st := range p.Steps {
		if st.Files != nil {
			files := make([]model.PlanStepFile, len(st.Files))
			for j, f := range st.Files {
				if f.LineNumber != nil {
					v := *f.LineNumber
					f.LineNumber = &v
				}
				files[j] = f
			}
			st.Files = files
		}
		steps[i] = st
	}
	p.Steps = steps
	return p
}

func cloneIssues(list []model.ReviewIssue) []model.ReviewIssue {
	if len(list) == 0 {
		return []model.ReviewIssue{}
	}
	return slices.Clone(list)
}

func cloneTests(list []model.TestCase) []model.TestCase {
	if len(list) == 0 {
		return []model.TestCase{}
	}
	out := make([]model.TestCase, len(list))
	for i, tc := range list {
		tc.Steps = slices.Clone(tc.Steps)
		out[i] = tc
	}
	return out
}

func clonePRs(list []model.PullRequest) []model.PullRequest {
	if len(list) == 0 {
		return []model.PullRequest{}
	}
	out := make([]model.PullRequest, len(list))
	for i, pr := range list {
		pr.ApprovedBy = slices.Clone(pr.ApprovedBy)
		pr.ChangesRequestedBy = slices.Clone(pr.ChangesRequestedBy)
		pr.Checks = slices.Clone(pr.Checks)
		if pr.Checks == nil {
			pr.Checks = []model.CICheck{}
		}
		pr.Threads = slices.Clone(pr.Threads)
		if pr.Threads == nil {
			pr.Threads = []model.PRThread{}
		}
		for j := range pr.Threads {
			pr.Threads[j].Replies = slices.Clone(pr.Threads[j].Replies)
		}
		out[i] = pr
	}
	return out
}
