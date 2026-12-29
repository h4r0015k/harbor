package mcp

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/model"
)

const (
	maxActiveChildSessions = 12
	maxParentContextBytes  = 1800
)

func sessionToolDefinitions() []toolDefinition {
	return []toolDefinition{
		{
			Name:        "harbor_spawn_child_session",
			Description: "Spawn and launch a linked Harbor child session under the current parent session (for parallel subtasks, tickets, or repo work). Harbor creates the session, starts Claude with initialPrompt, and shows it nested under this session in the sidebar.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name": map[string]any{
						"type":        "string",
						"description": "Short child session title (e.g. \"JUNO-3333 webhook retry\").",
					},
					"initialPrompt": map[string]any{
						"type":        "string",
						"description": "Standalone starting prompt delivered to the child Claude session on launch.",
					},
					"cwd": map[string]any{
						"type":        "string",
						"description": "Optional working directory path (defaults to current session cwd).",
					},
					"targets": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "Optional extra repo or folder paths to attach (--add-dir).",
					},
					"inheritTargets": map[string]any{
						"type":        "boolean",
						"description": "When true and targets is empty, inherit existing targets from the current session.",
					},
					"includeParentContext": map[string]any{
						"type":        "boolean",
						"description": "When true, prepend a brief summary of the parent session's active Harbor plan above initialPrompt.",
					},
					"permissionMode": map[string]any{
						"type":        "string",
						"enum":        []string{"manual", "plan", "auto", "acceptEdits"},
						"description": "Permission mode for the child session (defaults to current session permissionMode).",
					},
					"model": map[string]any{
						"type":        "string",
						"description": "Optional Claude model override (defaults to current session model).",
					},
				},
				"required": []string{"name", "initialPrompt"},
			},
		},
		{
			Name:        "harbor_list_child_sessions",
			Description: "List linked sibling/child Harbor sessions in the same epic group as the current session (id, name, status, statusDetail, cwd, targets) so you can check progress or avoid duplicates.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"includeArchived": map[string]any{
						"type":        "boolean",
						"description": "Include archived child sessions (default false).",
					},
				},
			},
		},
	}
}

func resolveGroupRootID(agent model.Agent) string {
	if strings.TrimSpace(agent.ParentID) != "" {
		return strings.TrimSpace(agent.ParentID)
	}
	return agent.ID
}

func inspectDirTarget(rawPath string) (model.CreateTargetInput, error) {
	info := git.InspectDir(rawPath)
	if !info.Exists || !info.IsDir {
		return model.CreateTargetInput{}, fmt.Errorf("directory %q does not exist", rawPath)
	}
	kind := model.TargetKindFolder
	if info.IsWorktree {
		kind = model.TargetKindWorktree
	} else if info.IsGitRepo {
		kind = model.TargetKindRepo
	}
	name := info.Name
	if name == "" || name == "." || name == string(filepath.Separator) {
		name = "workspace"
	}
	return model.CreateTargetInput{
		Name:   name,
		Path:   info.Path,
		Kind:   kind,
		Branch: info.Branch,
	}, nil
}

func formatParentContextPrefix(parentName string, plan *model.AgentPlan) string {
	var b strings.Builder
	fmt.Fprintf(&b, "[Parent context from %q]\n", parentName)
	if plan != nil {
		fmt.Fprintf(&b, "Parent Plan v%d (%s): %s\n", plan.Version, plan.Status, plan.Title)
		if strings.TrimSpace(plan.Summary) != "" {
			fmt.Fprintf(&b, "Summary: %s\n", strings.TrimSpace(plan.Summary))
		}
		remCount := 0
		for _, st := range plan.Steps {
			if st.Status != "pending" && st.Status != "in_progress" {
				continue
			}
			if remCount == 0 {
				b.WriteString("Remaining steps:\n")
			}
			fmt.Fprintf(&b, "- %s [%s]: %s\n", st.ID, st.Status, st.Title)
			remCount++
			if remCount >= 8 {
				break
			}
		}
	}
	out := strings.TrimSpace(b.String())
	if len(out) > maxParentContextBytes {
		out = out[:maxParentContextBytes-3] + "..."
	}
	return out
}

func (h *Handler) toolSpawnChildSession(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Name                 string   `json:"name"`
		InitialPrompt        string   `json:"initialPrompt"`
		Cwd                  string   `json:"cwd"`
		Targets              []string `json:"targets"`
		InheritTargets       bool     `json:"inheritTargets"`
		IncludeParentContext bool     `json:"includeParentContext"`
		PermissionMode       string   `json:"permissionMode"`
		Model                string   `json:"model"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}

	name := strings.TrimSpace(args.Name)
	initialPrompt := strings.TrimSpace(args.InitialPrompt)
	if name == "" || initialPrompt == "" {
		return "name and initialPrompt are required", true
	}

	rootParentID := resolveGroupRootID(agent)
	activeChildren := 0
	for _, existing := range h.store.ListAgents() {
		if !existing.Archived && existing.ParentID == rootParentID {
			activeChildren++
		}
	}
	if activeChildren >= maxActiveChildSessions {
		return fmt.Sprintf("limit reached: at most %d active child sessions per parent", maxActiveChildSessions), true
	}

	rawCwd := strings.TrimSpace(args.Cwd)
	if rawCwd == "" {
		rawCwd = strings.TrimSpace(agent.Cwd)
	}
	expandedCwd := filepath.Clean(model.ExpandHome(rawCwd))
	primaryTarget, err := inspectDirTarget(expandedCwd)
	if err != nil {
		return fmt.Sprintf("invalid cwd: %v", err), true
	}

	targets := []model.CreateTargetInput{primaryTarget}
	seenPaths := map[string]struct{}{
		filepath.Clean(primaryTarget.Path): {},
	}
	for _, rawTarget := range args.Targets {
		cleanRaw := strings.TrimSpace(rawTarget)
		if cleanRaw == "" {
			continue
		}
		expanded := filepath.Clean(model.ExpandHome(cleanRaw))
		if _, dup := seenPaths[expanded]; dup {
			continue
		}
		tgt, tErr := inspectDirTarget(expanded)
		if tErr != nil {
			return fmt.Sprintf("invalid target %q: %v", rawTarget, tErr), true
		}
		seenPaths[filepath.Clean(tgt.Path)] = struct{}{}
		targets = append(targets, tgt)
	}
	if len(args.Targets) == 0 && args.InheritTargets {
		for _, parentTgt := range agent.Targets {
			clean := filepath.Clean(model.ExpandHome(parentTgt.Path))
			if _, dup := seenPaths[clean]; dup {
				continue
			}
			if st, statErr := os.Stat(clean); statErr != nil || !st.IsDir() {
				continue
			}
			seenPaths[clean] = struct{}{}
			targets = append(targets, model.CreateTargetInput{
				Name:       parentTgt.Name,
				Path:       clean,
				Kind:       parentTgt.Kind,
				Branch:     parentTgt.Branch,
				BaseBranch: parentTgt.BaseBranch,
			})
		}
	}

	permMode := strings.TrimSpace(args.PermissionMode)
	if permMode == "" {
		permMode = agent.PermissionMode
	}
	if !model.ValidPermissionMode(permMode) {
		return fmt.Sprintf("invalid permissionMode %q", permMode), true
	}

	modelName := strings.TrimSpace(args.Model)
	if modelName == "" {
		modelName = agent.Model
	}

	prompt := initialPrompt
	if args.IncludeParentContext {
		parentName := agent.Name
		if rootAgent, ok := h.store.GetAgent(rootParentID); ok {
			parentName = rootAgent.Name
		}
		plan, _ := h.store.GetPlan(rootParentID)
		if plan == nil && rootParentID != agent.ID {
			plan, _ = h.store.GetPlan(agent.ID)
		}
		prefix := formatParentContextPrefix(parentName, plan)
		prompt = prefix + "\n\n" + initialPrompt
	}

	created, err := h.store.CreateAgent(model.CreateAgentInput{
		ParentID:       agent.ID,
		Name:           name,
		Cwd:            expandedCwd,
		Model:          modelName,
		Targets:        targets,
		PermissionMode: permMode,
		InitialPrompt:  prompt,
	})
	if err != nil {
		return fmt.Sprintf("failed to create child session: %v", err), true
	}

	if h.startSession != nil {
		if startErr := h.startSession(created); startErr != nil {
			_ = h.store.DeleteAgent(created.ID)
			return fmt.Sprintf("failed to start child session: %v", startErr), true
		}
	}

	empty := ""
	if updated, uErr := h.store.UpdateAgent(created.ID, model.UpdateAgentInput{InitialPrompt: &empty}); uErr == nil {
		created = updated
	} else {
		created.InitialPrompt = ""
	}

	if h.watcher != nil {
		h.watcher.SyncAgent(created)
	}
	if h.refreshDiff != nil {
		go h.refreshDiff(created.ID)
	}
	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type:    "agent.created",
			AgentID: created.ID,
			Payload: created,
		})
	}

	out, _ := json.MarshalIndent(map[string]any{
		"id":       created.ID,
		"parentId": created.ParentID,
		"name":     created.Name,
		"cwd":      created.Cwd,
		"status":   created.Status,
		"targets":  created.Targets,
	}, "", "  ")
	return string(out), false
}

func (h *Handler) toolListChildSessions(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		IncludeArchived bool `json:"includeArchived"`
	}
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return fmt.Sprintf("invalid arguments: %v", err), true
		}
	}

	rootParentID := resolveGroupRootID(agent)
	type childSummary struct {
		ID           string                  `json:"id"`
		Name         string                  `json:"name"`
		Status       model.AgentStatus       `json:"status"`
		StatusDetail string                  `json:"statusDetail,omitempty"`
		Cwd          string                  `json:"cwd"`
		Archived     bool                    `json:"archived,omitempty"`
		Targets      []model.WorkspaceTarget `json:"targets"`
	}
	out := make([]childSummary, 0)
	for _, item := range h.store.ListAgents() {
		if item.ParentID != rootParentID {
			continue
		}
		if item.Archived && !args.IncludeArchived {
			continue
		}
		out = append(out, childSummary{
			ID:           item.ID,
			Name:         item.Name,
			Status:       item.Status,
			StatusDetail: item.StatusDetail,
			Cwd:          item.Cwd,
			Archived:     item.Archived,
			Targets:      item.Targets,
		})
	}
	raw, _ := json.MarshalIndent(out, "", "  ")
	return string(raw), false
}
