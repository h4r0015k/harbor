package store

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"

	"harbor/internal/git"
	"harbor/internal/model"
)

func (s *Store) ListAgents() []model.Agent {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := cloneAgents(s.snap.Agents)
	slices.SortStableFunc(out, func(a, b model.Agent) int {
		ta, tb := agentRecencyTime(a), agentRecencyTime(b)
		switch {
		case tb.After(ta):
			return 1
		case ta.After(tb):
			return -1
		default:
			return 0
		}
	})
	return out
}

// TouchAgent updates a session's LastUsedAt and UpdatedAt timestamps to promote it in MRU order.
// When the agent is already strictly the most recently used active session and minInterval has not elapsed,
// TouchAgent is a no-op and returns changed=false.
func (s *Store) TouchAgent(id string, minInterval time.Duration) (model.Agent, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(id)
	if idx == -1 {
		return model.Agent{}, false, ErrNotFound
	}

	curTime := agentRecencyTime(s.snap.Agents[idx])
	isTop := !curTime.IsZero() && !s.snap.Agents[idx].Archived
	if isTop {
		for i := range s.snap.Agents {
			if i == idx || s.snap.Agents[i].Archived {
				continue
			}
			if !curTime.After(agentRecencyTime(s.snap.Agents[i])) {
				isTop = false
				break
			}
		}
	}
	if isTop && minInterval > 0 && time.Since(curTime) < minInterval {
		return cloneAgent(s.snap.Agents[idx]), false, nil
	}

	ts := s.nextTimestampLocked()
	s.snap.Agents[idx].LastUsedAt = ts
	s.snap.Agents[idx].UpdatedAt = ts
	if err := s.saveLocked(); err != nil {
		return model.Agent{}, false, err
	}
	return cloneAgent(s.snap.Agents[idx]), true, nil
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
		ParentID:       strings.TrimSpace(in.ParentID),
		Name:           name,
		NameSource:     nameSource,
		Cwd:            cwd,
		Command:        strings.TrimSpace(in.Command),
		Model:          strings.TrimSpace(in.Model),
		Targets:        targets,
		PermissionMode: strings.TrimSpace(in.PermissionMode),
		InitialPrompt:  strings.TrimSpace(in.InitialPrompt),
		HookSource:     in.HookSource,
		Status:         status,
		StatusDetail:   detail,
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	ts := s.nextTimestampLocked()
	agent.UpdatedAt = ts
	agent.LastUsedAt = ts

	if agent.ParentID != "" {
		pIdx := s.agentIndexLocked(agent.ParentID)
		if pIdx == -1 {
			return model.Agent{}, fmt.Errorf("%w: parent session %q not found", ErrInvalidInput, agent.ParentID)
		}
		if s.snap.Agents[pIdx].Archived {
			return model.Agent{}, fmt.Errorf("%w: parent session %q is archived", ErrInvalidInput, agent.ParentID)
		}
		if grandParent := strings.TrimSpace(s.snap.Agents[pIdx].ParentID); grandParent != "" {
			if gpIdx := s.agentIndexLocked(grandParent); gpIdx != -1 && s.snap.Agents[gpIdx].Archived {
				return model.Agent{}, fmt.Errorf("%w: parent session %q is archived", ErrInvalidInput, grandParent)
			}
			agent.ParentID = grandParent
		}
	}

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
	agent, _, err := s.UpdateAgentWithChildren(id, in)
	return agent, err
}

// UpdateAgentWithChildren updates an agent and returns both the updated agent and any reparented child sessions.
func (s *Store) UpdateAgentWithChildren(id string, in model.UpdateAgentInput) (model.Agent, []model.Agent, error) {
	if in.ParentID == nil &&
		in.Name == nil &&
		in.Model == nil &&
		in.Archived == nil &&
		in.ContextPercent == nil &&
		in.ContextTokens == nil &&
		in.Status == nil &&
		in.StatusDetail == nil &&
		in.ClaudeSessionID == nil &&
		in.InitialPrompt == nil &&
		in.CanaryStatus == nil &&
		in.CanaryMisses == nil &&
		!in.TouchLastUsed {
		return model.Agent{}, nil, fmt.Errorf("%w: no fields to update", ErrInvalidInput)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(id)
	if idx == -1 {
		return model.Agent{}, nil, ErrNotFound
	}

	prev := s.snap.Agents[idx]
	agent := prev

	// Validate inputs before mutating agent or reparenting sibling sessions.
	var resolvedParent string
	hasParentUpdate := in.ParentID != nil
	if hasParentUpdate {
		resolvedParent = strings.TrimSpace(*in.ParentID)
		if resolvedParent == id {
			return model.Agent{}, nil, fmt.Errorf("%w: session cannot be its own parent", ErrInvalidInput)
		}
		if resolvedParent != "" {
			pIdx := s.agentIndexLocked(resolvedParent)
			if pIdx == -1 {
				return model.Agent{}, nil, fmt.Errorf("%w: parent session %q not found", ErrInvalidInput, resolvedParent)
			}
			if s.snap.Agents[pIdx].Archived {
				return model.Agent{}, nil, fmt.Errorf("%w: parent session %q is archived", ErrInvalidInput, resolvedParent)
			}
			if grandParent := strings.TrimSpace(s.snap.Agents[pIdx].ParentID); grandParent != "" {
				if gpIdx := s.agentIndexLocked(grandParent); gpIdx != -1 && s.snap.Agents[gpIdx].Archived {
					return model.Agent{}, nil, fmt.Errorf("%w: parent session %q is archived", ErrInvalidInput, grandParent)
				}
				resolvedParent = grandParent
				if resolvedParent == id {
					return model.Agent{}, nil, fmt.Errorf("%w: session cannot be its own parent", ErrInvalidInput)
				}
			}
		}
	}
	if in.Name != nil {
		trimmed := strings.TrimSpace(*in.Name)
		if trimmed == "" {
			return model.Agent{}, nil, fmt.Errorf("%w: agent name cannot be empty", ErrInvalidInput)
		}
		agent.Name = trimmed
		agent.NameSource = model.AgentNameSourceManual
	}
	if in.Status != nil {
		if !model.ValidAgentStatus(*in.Status) {
			return model.Agent{}, nil, fmt.Errorf("%w: invalid agent status %q", ErrInvalidInput, *in.Status)
		}
		agent.Status = *in.Status
	}
	var reparented []model.Agent
	ts := s.nextTimestampLocked()
	shouldTouch := in.TouchLastUsed || in.Name != nil || hasParentUpdate || (in.Archived != nil && !*in.Archived)
	if hasParentUpdate {
		if resolvedParent != "" {
			for i := range s.snap.Agents {
				if s.snap.Agents[i].ParentID == id {
					s.snap.Agents[i].ParentID = resolvedParent
					s.snap.Agents[i].UpdatedAt = ts
					reparented = append(reparented, cloneAgent(s.snap.Agents[i]))
				}
			}
		}
		agent.ParentID = resolvedParent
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
	if in.StatusDetail != nil {
		agent.StatusDetail = strings.TrimSpace(*in.StatusDetail)
	}
	if in.ClaudeSessionID != nil {
		agent.ClaudeSessionID = strings.TrimSpace(*in.ClaudeSessionID)
	}
	if in.InitialPrompt != nil {
		agent.InitialPrompt = strings.TrimSpace(*in.InitialPrompt)
	}
	if in.CanaryStatus != nil {
		clean := strings.TrimSpace(*in.CanaryStatus)
		if clean != "" && clean != "ok" && clean != "missing" {
			return model.Agent{}, nil, fmt.Errorf("%w: invalid canary status %q", ErrInvalidInput, clean)
		}
		agent.CanaryStatus = clean
	}
	if in.CanaryMisses != nil {
		misses := *in.CanaryMisses
		if misses < 0 {
			misses = 0
		}
		agent.CanaryMisses = misses
	}
	if len(reparented) == 0 &&
		!shouldTouch &&
		agent.ParentID == prev.ParentID &&
		agent.Name == prev.Name &&
		agent.NameSource == prev.NameSource &&
		agent.Model == prev.Model &&
		agent.Archived == prev.Archived &&
		agent.ContextPercent == prev.ContextPercent &&
		agent.ContextTokens == prev.ContextTokens &&
		agent.Status == prev.Status &&
		agent.StatusDetail == prev.StatusDetail &&
		agent.ClaudeSessionID == prev.ClaudeSessionID &&
		agent.InitialPrompt == prev.InitialPrompt &&
		agent.CanaryStatus == prev.CanaryStatus &&
		agent.CanaryMisses == prev.CanaryMisses {
		return cloneAgent(prev), nil, nil
	}
	agent.UpdatedAt = ts
	if shouldTouch {
		agent.LastUsedAt = ts
	}
	s.snap.Agents[idx] = agent

	if err := s.saveLocked(); err != nil {
		return model.Agent{}, nil, err
	}
	return cloneAgent(agent), reparented, nil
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
	agent.UpdatedAt = s.nextTimestampLocked()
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
	for i := range s.snap.Agents {
		if s.snap.Agents[i].ParentID == id {
			s.snap.Agents[i].ParentID = ""
		}
	}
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
	ts := s.nextTimestampLocked()
	s.snap.Agents[idx].Targets = append(s.snap.Agents[idx].Targets, target)
	s.snap.Agents[idx].UpdatedAt = ts
	s.snap.Agents[idx].LastUsedAt = ts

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
	ts := s.nextTimestampLocked()
	s.snap.Agents[idx].UpdatedAt = ts
	s.snap.Agents[idx].LastUsedAt = ts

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

	s.snap.Agents[idx].UpdatedAt = s.nextTimestampLocked()
	_ = s.saveLocked()
	return cloneAgent(s.snap.Agents[idx]), true
}

func (s *Store) recordSessionTouchLocked(agentID, cleanRoot, normRel string, allFiles bool) (int, bool, bool, error) {
	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return -1, false, false, ErrNotFound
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
		dirInfo := git.InspectDir(cleanRoot)
		kind := model.TargetKindRepo
		if dirInfo.IsWorktree {
			kind = model.TargetKindWorktree
		}
		newTarget := buildTarget(model.CreateTargetInput{
			Name:   filepath.Base(cleanRoot),
			Path:   cleanRoot,
			Kind:   kind,
			Branch: dirInfo.Branch,
		}, "repo")
		agent.Targets = append(agent.Targets, newTarget)
		targetAdded = true
		changed = true
	}

	return idx, targetAdded, changed, nil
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

	idx, targetAdded, changed, err := s.recordSessionTouchLocked(agentID, cleanRoot, normRel, allFiles)
	if err != nil {
		return model.Agent{}, false, false, err
	}
	if !changed {
		return cloneAgent(s.snap.Agents[idx]), false, false, nil
	}

	s.snap.Agents[idx].UpdatedAt = s.nextTimestampLocked()
	if err := s.saveLocked(); err != nil {
		return model.Agent{}, false, false, err
	}
	return cloneAgent(s.snap.Agents[idx]), targetAdded, true, nil
}

// RecordMustReview marks a session-touched file as requiring careful human review with an optional reason.
func (s *Store) RecordMustReview(agentID, repoRoot, relPath, reason string) (model.Agent, bool, bool, error) {
	cleanRoot := filepath.Clean(model.ExpandHome(repoRoot))
	if cleanRoot == "" || cleanRoot == "." {
		return model.Agent{}, false, false, fmt.Errorf("%w: repoRoot is required", ErrInvalidInput)
	}
	normRel := filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(relPath), "./"))
	if normRel == "" || normRel == "." {
		return model.Agent{}, false, false, fmt.Errorf("%w: relPath is required for mustReview", ErrInvalidInput)
	}
	trimmedReason := strings.TrimSpace(reason)
	if trimmedReason == "" {
		trimmedReason = "Complex or sensitive change"
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	idx, targetAdded, changed, err := s.recordSessionTouchLocked(agentID, cleanRoot, normRel, false)
	if err != nil {
		return model.Agent{}, false, false, err
	}

	agent := &s.snap.Agents[idx]
	entry := agent.TouchedRepos[cleanRoot]
	if entry.MustReview == nil {
		entry.MustReview = make(map[string]string)
	}
	if entry.MustReview[normRel] != trimmedReason {
		entry.MustReview[normRel] = trimmedReason
		agent.TouchedRepos[cleanRoot] = entry
		changed = true
	}

	if !changed {
		return cloneAgent(*agent), targetAdded, false, nil
	}

	agent.UpdatedAt = s.nextTimestampLocked()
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

