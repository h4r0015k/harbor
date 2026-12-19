package github

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"harbor/internal/model"
)

const (
	maxEnvStatusLookups   = 12
	maxWaitingRunLookups  = 5
	maxFailedRunLookups   = 3
	maxFailedLogLines     = 40
	maxFailedLogBytes     = 4096
	defaultRunsLimit      = 15
	defaultDeploysLimit   = 25
	defaultWorkflowsLimit = 50
)

var (
	repoSlugRe = regexp.MustCompile(`^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$`)
)

// RepoDeploymentsRequest identifies a target repository to inspect via GitHub CLI.
type RepoDeploymentsRequest struct {
	TargetID      string
	TargetName    string
	RepoRoot      string
	Repo          string
	CurrentBranch string
	DefaultBranch string
}

func classifyDeployGHError(err error) error {
	if err == nil {
		return nil
	}
	lower := strings.ToLower(err.Error())
	if strings.Contains(lower, "http 401") ||
		strings.Contains(lower, "http 403") ||
		strings.Contains(lower, "http 404") ||
		strings.Contains(lower, "could not resolve to a repository") ||
		strings.Contains(lower, "not logged into") ||
		strings.Contains(lower, "authentication") {
		return fmt.Errorf("%w: %s (check active account with `gh auth status` / `gh auth switch`)", ErrAuthOrNotFound, err.Error())
	}
	return err
}

func isHTTPStatus(err error, code string) bool {
	if err == nil {
		return false
	}
	return strings.Contains(strings.ToLower(err.Error()), "http "+code)
}

func validateRepoSlug(repo string) error {
	r := strings.TrimSpace(repo)
	if !repoSlugRe.MatchString(r) || strings.Contains(r, "..") {
		return fmt.Errorf("invalid GitHub repository slug %q", repo)
	}
	return nil
}

func validateSafeRef(ref string) error {
	r := strings.TrimSpace(ref)
	if r == "" || strings.HasPrefix(r, "-") || strings.Contains(r, "..") || strings.ContainsAny(r, " \t\r\n\x00") {
		return fmt.Errorf("invalid git ref %q", ref)
	}
	return nil
}

func validateWorkflowPath(wfPath string) error {
	p := strings.TrimSpace(wfPath)
	if p == "" || strings.HasPrefix(p, "-") || strings.Contains(p, "..") || strings.ContainsAny(p, "\r\n\x00") {
		return fmt.Errorf("invalid workflow path %q", wfPath)
	}
	return nil
}

func shortSHA(sha string) string {
	s := strings.TrimSpace(sha)
	if len(s) > 7 {
		return s[:7]
	}
	return s
}

func formatRelativeTime(iso string) string {
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(iso))
	if err != nil {
		return ""
	}
	d := time.Since(t)
	if d < 0 {
		d = 0
	}
	switch {
	case d < time.Minute:
		return "just now"
	case d < time.Hour:
		return fmt.Sprintf("%dm ago", int(d.Minutes()))
	case d < 24*time.Hour:
		return fmt.Sprintf("%dh ago", int(d.Hours()))
	case d < 30*24*time.Hour:
		return fmt.Sprintf("%dd ago", int(d.Hours()/24))
	default:
		return t.UTC().Format("2006-01-02")
	}
}

func formatDuration(startISO, endISO string) string {
	start, err1 := time.Parse(time.RFC3339, strings.TrimSpace(startISO))
	end, err2 := time.Parse(time.RFC3339, strings.TrimSpace(endISO))
	if err1 != nil || err2 != nil {
		return ""
	}
	d := end.Sub(start).Round(time.Second)
	if d <= 0 {
		return ""
	}
	if d < time.Minute {
		return fmt.Sprintf("%ds", int(d.Seconds()))
	}
	mins := int(d / time.Minute)
	secs := int((d % time.Minute) / time.Second)
	if secs == 0 {
		return fmt.Sprintf("%dm", mins)
	}
	return fmt.Sprintf("%dm %ds", mins, secs)
}

func mapRunState(status, conclusion string) model.DeploymentState {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "queued":
		return model.DeploymentStateQueued
	case "in_progress":
		return model.DeploymentStateInProgress
	case "waiting", "pending", "requested":
		return model.DeploymentStateWaiting
	case "completed":
		switch strings.ToLower(strings.TrimSpace(conclusion)) {
		case "success":
			return model.DeploymentStateSuccess
		case "cancelled", "skipped":
			return model.DeploymentStateCancelled
		case "failure", "timed_out", "action_required", "startup_failure":
			return model.DeploymentStateFailure
		default:
			return model.DeploymentStateFailure
		}
	default:
		return model.DeploymentStateInactive
	}
}

func mapDeploymentStatusState(state string) model.DeploymentState {
	switch strings.ToLower(strings.TrimSpace(state)) {
	case "success":
		return model.DeploymentStateActive
	case "in_progress":
		return model.DeploymentStateInProgress
	case "queued":
		return model.DeploymentStateQueued
	case "pending", "waiting":
		return model.DeploymentStateWaiting
	case "failure", "error":
		return model.DeploymentStateFailure
	case "inactive":
		return model.DeploymentStateInactive
	default:
		return model.DeploymentStateInactive
	}
}

func countIndent(line string) int {
	n := 0
	for _, r := range line {
		if r == ' ' {
			n++
		} else if r == '\t' {
			n += 2
		} else {
			break
		}
	}
	return n
}

func stripYAMLComment(s string) string {
	var quote byte
	for i := 0; i < len(s); i++ {
		c := s[i]
		if quote != 0 {
			if c == quote && (i == 0 || s[i-1] != '\\') {
				quote = 0
			}
			continue
		}
		if c == '\'' || c == '"' {
			quote = c
			continue
		}
		if c == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t') {
			return strings.TrimSpace(s[:i])
		}
	}
	return strings.TrimSpace(s)
}

func unquoteYAMLValue(raw string) string {
	s := stripYAMLComment(strings.TrimSpace(raw))
	if len(s) >= 2 {
		if (s[0] == '"' && s[len(s)-1] == '"') || (s[0] == '\'' && s[len(s)-1] == '\'') {
			return s[1 : len(s)-1]
		}
	}
	return s
}

func parseInlineYAMLList(raw string) []string {
	s := stripYAMLComment(strings.TrimSpace(raw))
	if !strings.HasPrefix(s, "[") || !strings.HasSuffix(s, "]") {
		return nil
	}
	inner := strings.TrimSpace(s[1 : len(s)-1])
	if inner == "" {
		return nil
	}
	parts := strings.Split(inner, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if val := unquoteYAMLValue(p); val != "" {
			out = append(out, val)
		}
	}
	return out
}

func splitYAMLKeyValue(trimmed string) (key, val string, ok bool) {
	idx := strings.IndexByte(trimmed, ':')
	if idx <= 0 {
		return "", "", false
	}
	key = unquoteYAMLValue(trimmed[:idx])
	val = strings.TrimSpace(trimmed[idx+1:])
	return key, val, key != ""
}

// ParseWorkflowDispatchYAML inspects a GitHub Actions workflow file for a workflow_dispatch trigger and its inputs.
func ParseWorkflowDispatchYAML(content string) (bool, []model.WorkflowInputSpec) {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")

	inOn := false
	onIndent := -1
	hasDispatch := false
	inDispatch := false
	dispatchIndent := -1
	inInputs := false
	inputsIndent := -1
	currentIdx := -1
	currentIndent := -1
	inOptionsList := false
	optionsIndent := -1

	var inputs []model.WorkflowInputSpec

	for _, rawLine := range lines {
		noComment := stripYAMLComment(rawLine)
		trimmed := strings.TrimSpace(noComment)
		if trimmed == "" || trimmed == "---" {
			continue
		}
		indent := countIndent(rawLine)

		if inOn && indent <= onIndent {
			inOn = false
			inDispatch = false
			inInputs = false
			currentIdx = -1
			inOptionsList = false
		}
		if inDispatch && indent <= dispatchIndent {
			inDispatch = false
			inInputs = false
			currentIdx = -1
			inOptionsList = false
		}
		if inInputs && indent <= inputsIndent {
			inInputs = false
			currentIdx = -1
			inOptionsList = false
		}
		if inOptionsList && indent <= optionsIndent && !strings.HasPrefix(trimmed, "- ") {
			inOptionsList = false
		}
		if currentIdx >= 0 && indent <= currentIndent {
			currentIdx = -1
			inOptionsList = false
		}

		if inOptionsList && currentIdx >= 0 && strings.HasPrefix(trimmed, "- ") {
			opt := unquoteYAMLValue(strings.TrimSpace(strings.TrimPrefix(trimmed, "- ")))
			if opt != "" {
				inputs[currentIdx].Options = append(inputs[currentIdx].Options, opt)
			}
			continue
		}

		if !inOn {
			key, val, ok := splitYAMLKeyValue(trimmed)
			if ok && key == "on" {
				if val == "" {
					inOn = true
					onIndent = indent
				} else if unquoteYAMLValue(val) == "workflow_dispatch" {
					hasDispatch = true
				} else {
					for _, item := range parseInlineYAMLList(val) {
						if item == "workflow_dispatch" {
							hasDispatch = true
						}
					}
				}
			}
			continue
		}

		if !inDispatch {
			if strings.HasPrefix(trimmed, "- ") {
				if unquoteYAMLValue(strings.TrimPrefix(trimmed, "- ")) == "workflow_dispatch" {
					hasDispatch = true
				}
				continue
			}
			key, val, ok := splitYAMLKeyValue(trimmed)
			if ok && key == "workflow_dispatch" {
				hasDispatch = true
				if val == "" {
					inDispatch = true
					dispatchIndent = indent
				}
			}
			continue
		}

		if !inInputs {
			key, val, ok := splitYAMLKeyValue(trimmed)
			if ok && key == "inputs" && val == "" {
				inInputs = true
				inputsIndent = indent
			}
			continue
		}

		if currentIdx < 0 {
			key, val, ok := splitYAMLKeyValue(trimmed)
			if ok && val == "" {
				inputs = append(inputs, model.WorkflowInputSpec{
					Name: key,
					Type: "string",
				})
				currentIdx = len(inputs) - 1
				currentIndent = indent
			}
			continue
		}

		key, val, ok := splitYAMLKeyValue(trimmed)
		if !ok {
			continue
		}
		switch key {
		case "description":
			inputs[currentIdx].Description = unquoteYAMLValue(val)
		case "required":
			inputs[currentIdx].Required = strings.EqualFold(unquoteYAMLValue(val), "true")
		case "type":
			switch strings.ToLower(unquoteYAMLValue(val)) {
			case "boolean":
				inputs[currentIdx].Type = "boolean"
			case "choice":
				inputs[currentIdx].Type = "choice"
			default:
				inputs[currentIdx].Type = "string"
			}
		case "default":
			inputs[currentIdx].Default = unquoteYAMLValue(val)
		case "options":
			if val == "" {
				inOptionsList = true
				optionsIndent = indent
			} else if opts := parseInlineYAMLList(val); len(opts) > 0 {
				inputs[currentIdx].Options = opts
			}
		}
	}

	return hasDispatch, inputs
}

type ghEnvironmentsResp struct {
	Environments []struct {
		ID              int64             `json:"id"`
		Name            string            `json:"name"`
		ProtectionRules []json.RawMessage `json:"protection_rules"`
	} `json:"environments"`
}

type ghDeploymentItem struct {
	ID          int64  `json:"id"`
	SHA         string `json:"sha"`
	Ref         string `json:"ref"`
	Environment string `json:"environment"`
	CreatedAt   string `json:"created_at"`
	UpdatedAt   string `json:"updated_at"`
	Creator     *struct {
		Login string `json:"login"`
	} `json:"creator"`
}

type ghDeploymentStatusItem struct {
	State          string `json:"state"`
	EnvironmentURL string `json:"environment_url"`
	TargetURL      string `json:"target_url"`
	CreatedAt      string `json:"created_at"`
}

type ghWorkflowsResp struct {
	Workflows []struct {
		ID    int64  `json:"id"`
		Name  string `json:"name"`
		Path  string `json:"path"`
		State string `json:"state"`
	} `json:"workflows"`
}

type ghRunsResp struct {
	WorkflowRuns []struct {
		ID           int64  `json:"id"`
		Name         string `json:"name"`
		Path         string `json:"path"`
		HeadBranch   string `json:"head_branch"`
		HeadSHA      string `json:"head_sha"`
		Status       string `json:"status"`
		Conclusion   string `json:"conclusion"`
		HTMLURL      string `json:"html_url"`
		CreatedAt    string `json:"created_at"`
		UpdatedAt    string `json:"updated_at"`
		RunStartedAt string `json:"run_started_at"`
		Actor        *struct {
			Login string `json:"login"`
		} `json:"actor"`
		TriggeringActor *struct {
			Login string `json:"login"`
		} `json:"triggering_actor"`
	} `json:"workflow_runs"`
}

type ghPendingDeploymentItem struct {
	Environment struct {
		ID   int64  `json:"id"`
		Name string `json:"name"`
	} `json:"environment"`
}

type ghRunJobsResp struct {
	Jobs []struct {
		Name       string `json:"name"`
		Conclusion string `json:"conclusion"`
		Steps      []struct {
			Name       string `json:"name"`
			Conclusion string `json:"conclusion"`
		} `json:"steps"`
	} `json:"jobs"`
}

func readWorkflowYAML(ctx context.Context, repo, repoRoot, wfPath string) (string, bool) {
	if repoRoot != "" && !strings.Contains(wfPath, "..") {
		localPath := filepath.Join(repoRoot, filepath.FromSlash(wfPath))
		if raw, err := os.ReadFile(localPath); err == nil {
			return string(raw), true
		}
	}

	parts := strings.Split(strings.TrimPrefix(wfPath, "/"), "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	endpoint := fmt.Sprintf("repos/%s/contents/%s", repo, strings.Join(parts, "/"))
	out, err := runGH(ctx, nil, "api", endpoint, "--jq", ".content")
	if err != nil {
		return "", false
	}
	b64 := strings.ReplaceAll(strings.TrimSpace(string(out)), "\n", "")
	b64 = strings.ReplaceAll(b64, "\r", "")
	decoded, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return "", false
	}
	return string(decoded), true
}

func trimFailedLogOutput(raw string) string {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	nonEmpty := make([]string, 0, len(lines))
	for _, l := range lines {
		if strings.TrimSpace(l) != "" {
			nonEmpty = append(nonEmpty, l)
		}
	}
	if len(nonEmpty) > maxFailedLogLines {
		nonEmpty = nonEmpty[len(nonEmpty)-maxFailedLogLines:]
	}
	joined := strings.Join(nonEmpty, "\n")
	if len(joined) > maxFailedLogBytes {
		joined = joined[len(joined)-maxFailedLogBytes:]
		if idx := strings.IndexByte(joined, '\n'); idx >= 0 && idx < len(joined)-1 {
			joined = joined[idx+1:]
		}
	}
	return joined
}

// FetchRunFailedLogs retrieves trimmed failed step output for a workflow run via `gh run view --log-failed`.
func FetchRunFailedLogs(ctx context.Context, repo string, runID int64) (string, error) {
	if err := validateRepoSlug(repo); err != nil {
		return "", err
	}
	if runID <= 0 {
		return "", errors.New("runId must be positive")
	}
	out, err := runGH(ctx, nil, "run", "view", fmt.Sprintf("%d", runID), "--repo", repo, "--log-failed")
	if err != nil {
		return "", classifyDeployGHError(err)
	}
	return trimFailedLogOutput(string(out)), nil
}

// FetchRepoDeployments aggregates GitHub environments, dispatchable workflows, pending approvals, and recent workflow runs.
func FetchRepoDeployments(ctx context.Context, req RepoDeploymentsRequest) (model.RepoDeployments, error) {
	repo := strings.TrimSpace(req.Repo)
	if err := validateRepoSlug(repo); err != nil {
		return model.RepoDeployments{}, err
	}

	res := model.RepoDeployments{
		TargetID:         req.TargetID,
		TargetName:       req.TargetName,
		Repo:             repo,
		DefaultBranch:    strings.TrimSpace(req.DefaultBranch),
		CurrentBranch:    strings.TrimSpace(req.CurrentBranch),
		Environments:     []model.DeploymentEnvironment{},
		Workflows:        []model.WorkflowOption{},
		PendingApprovals: []model.PendingDeploymentApproval{},
		Runs:             []model.DeploymentRun{},
		UpdatedAt:        "just now",
	}

	var (
		wg            sync.WaitGroup
		defaultBranch = res.DefaultBranch
		envsResp      ghEnvironmentsResp
		envsErr       error
		deploys       []ghDeploymentItem
		deploysErr    error
		workflowsResp ghWorkflowsResp
		runsResp      ghRunsResp
		runsErr       error
	)

	if defaultBranch == "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			out, err := runGH(ctx, nil, "api", fmt.Sprintf("repos/%s", repo), "--jq", ".default_branch")
			if err == nil {
				if b := strings.TrimSpace(string(out)); b != "" {
					defaultBranch = b
				}
			}
		}()
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := runGH(ctx, nil, "api", fmt.Sprintf("repos/%s/environments", repo))
		if err != nil {
			if !isHTTPStatus(err, "404") {
				envsErr = classifyDeployGHError(err)
			}
			return
		}
		envsErr = json.Unmarshal(out, &envsResp)
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := runGH(ctx, nil, "api", fmt.Sprintf("repos/%s/deployments?per_page=%d", repo, defaultDeploysLimit))
		if err != nil {
			deploysErr = classifyDeployGHError(err)
			return
		}
		deploysErr = json.Unmarshal(out, &deploys)
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := runGH(ctx, nil, "api", fmt.Sprintf("repos/%s/actions/workflows?per_page=%d", repo, defaultWorkflowsLimit))
		if err != nil {
			return
		}
		_ = json.Unmarshal(out, &workflowsResp)
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := runGH(ctx, nil, "api", fmt.Sprintf("repos/%s/actions/runs?per_page=%d", repo, defaultRunsLimit))
		if err != nil {
			runsErr = classifyDeployGHError(err)
			return
		}
		runsErr = json.Unmarshal(out, &runsResp)
	}()

	wg.Wait()

	if runsErr != nil && deploysErr != nil {
		if envsErr != nil {
			return res, envsErr
		}
		return res, runsErr
	}

	if defaultBranch == "" {
		defaultBranch = "main"
	}
	res.DefaultBranch = defaultBranch

	// 1. Environments merged with latest deployment per environment
	latestDeployByEnv := make(map[string]ghDeploymentItem)
	shaToEnv := make(map[string]string)
	envOrder := make([]string, 0)
	envByName := make(map[string]model.DeploymentEnvironment)

	for _, env := range envsResp.Environments {
		name := strings.TrimSpace(env.Name)
		if name == "" {
			continue
		}
		protected := len(env.ProtectionRules) > 0 || strings.EqualFold(name, "prod") || strings.EqualFold(name, "production")
		envOrder = append(envOrder, name)
		envByName[name] = model.DeploymentEnvironment{
			ID:        env.ID,
			Name:      name,
			Protected: protected,
			State:     model.DeploymentStateInactive,
			Ref:       defaultBranch,
			UpdatedAt: "never",
		}
	}

	for _, dep := range deploys {
		envName := strings.TrimSpace(dep.Environment)
		if envName == "" {
			continue
		}
		if s := shortSHA(dep.SHA); s != "" {
			if _, exists := shaToEnv[s]; !exists {
				shaToEnv[s] = envName
			}
		}
		if _, exists := latestDeployByEnv[envName]; !exists {
			latestDeployByEnv[envName] = dep
		}
		if _, exists := envByName[envName]; !exists {
			envOrder = append(envOrder, envName)
			envByName[envName] = model.DeploymentEnvironment{
				ID:        dep.ID,
				Name:      envName,
				Protected: strings.EqualFold(envName, "prod") || strings.EqualFold(envName, "production"),
				State:     model.DeploymentStateInactive,
			}
		}
	}

	type statusLookup struct {
		name  string
		depID int64
	}
	lookups := make([]statusLookup, 0, maxEnvStatusLookups)
	for _, envName := range envOrder {
		dep, hasDep := latestDeployByEnv[envName]
		if !hasDep || len(lookups) >= maxEnvStatusLookups {
			continue
		}
		entry := envByName[envName]
		entry.DeploymentID = dep.ID
		entry.Ref = dep.Ref
		entry.SHA = shortSHA(dep.SHA)
		if dep.Creator != nil {
			entry.Actor = dep.Creator.Login
		}
		if rel := formatRelativeTime(dep.UpdatedAt); rel != "" {
			entry.UpdatedAt = rel
		} else if rel := formatRelativeTime(dep.CreatedAt); rel != "" {
			entry.UpdatedAt = rel
		}
		envByName[envName] = entry
		lookups = append(lookups, statusLookup{name: envName, depID: dep.ID})
	}

	var statusMu sync.Mutex
	var statusWG sync.WaitGroup
	for _, item := range lookups {
		statusWG.Add(1)
		go func(name string, depID int64) {
			defer statusWG.Done()
			endpoint := fmt.Sprintf("repos/%s/deployments/%d/statuses?per_page=1", repo, depID)
			out, err := runGH(ctx, nil, "api", endpoint)
			if err != nil {
				return
			}
			var statuses []ghDeploymentStatusItem
			if err := json.Unmarshal(out, &statuses); err != nil || len(statuses) == 0 {
				return
			}
			st := statuses[0]
			statusMu.Lock()
			cur := envByName[name]
			cur.State = mapDeploymentStatusState(st.State)
			if st.EnvironmentURL != "" {
				cur.URL = st.EnvironmentURL
			} else if st.TargetURL != "" && cur.URL == "" {
				cur.URL = st.TargetURL
			}
			if rel := formatRelativeTime(st.CreatedAt); rel != "" {
				cur.UpdatedAt = rel
			}
			envByName[name] = cur
			statusMu.Unlock()
		}(item.name, item.depID)
	}
	statusWG.Wait()

	// 2. Active dispatchable workflows
	type wfCheckResult struct {
		idx int
		opt *model.WorkflowOption
	}
	wfCh := make(chan wfCheckResult, len(workflowsResp.Workflows))
	var wfWG sync.WaitGroup
	for i, wf := range workflowsResp.Workflows {
		if !strings.EqualFold(wf.State, "active") || !strings.HasPrefix(wf.Path, ".github/workflows/") {
			continue
		}
		wfWG.Add(1)
		go func(idx int, wfID int64, wfName, wfPath string) {
			defer wfWG.Done()
			yamlText, ok := readWorkflowYAML(ctx, repo, req.RepoRoot, wfPath)
			if !ok {
				return
			}
			hasDispatch, inputs := ParseWorkflowDispatchYAML(yamlText)
			if !hasDispatch {
				return
			}
			wfCh <- wfCheckResult{
				idx: idx,
				opt: &model.WorkflowOption{
					ID:         wfID,
					Name:       wfName,
					Path:       wfPath,
					DefaultRef: defaultBranch,
					Inputs:     inputs,
				},
			}
		}(i, wf.ID, wf.Name, wf.Path)
	}
	wfWG.Wait()
	close(wfCh)
	orderedWFs := make([]*model.WorkflowOption, len(workflowsResp.Workflows))
	for item := range wfCh {
		orderedWFs[item.idx] = item.opt
	}
	for _, opt := range orderedWFs {
		if opt != nil {
			res.Workflows = append(res.Workflows, *opt)
		}
	}

	// 3. Recent workflow runs + waiting pending deployments + failed logs
	rawRuns := runsResp.WorkflowRuns
	if len(rawRuns) > defaultRunsLimit {
		rawRuns = rawRuns[:defaultRunsLimit]
	}
	runs := make([]model.DeploymentRun, 0, len(rawRuns))
	for _, r := range rawRuns {
		actor := ""
		if r.TriggeringActor != nil && r.TriggeringActor.Login != "" {
			actor = r.TriggeringActor.Login
		} else if r.Actor != nil {
			actor = r.Actor.Login
		}
		sha := shortSHA(r.HeadSHA)
		state := mapRunState(r.Status, r.Conclusion)
		dur := ""
		if strings.EqualFold(r.Status, "completed") {
			dur = formatDuration(r.RunStartedAt, r.UpdatedAt)
		}
		created := formatRelativeTime(r.CreatedAt)
		if created == "" {
			created = "recent"
		}
		var createdUnix int64
		if ts, parseErr := time.Parse(time.RFC3339, r.CreatedAt); parseErr == nil {
			createdUnix = ts.UnixMilli()
		}
		runs = append(runs, model.DeploymentRun{
			ID:            r.ID,
			Name:          r.Name,
			WorkflowPath:  r.Path,
			Environment:   shaToEnv[sha],
			Ref:           r.HeadBranch,
			SHA:           sha,
			Status:        state,
			Actor:         actor,
			CreatedAt:     created,
			CreatedAtUnix: createdUnix,
			Duration:      dur,
			URL:           r.HTMLURL,
		})
	}

	var detailMu sync.Mutex
	var detailWG sync.WaitGroup
	waitingCount := 0
	failedCount := 0
	for i := range runs {
		switch runs[i].Status {
		case model.DeploymentStateWaiting:
			if waitingCount >= maxWaitingRunLookups {
				continue
			}
			waitingCount++
			detailWG.Add(1)
			go func(idx int) {
				defer detailWG.Done()
				run := runs[idx]
				out, err := runGH(ctx, nil, "api", fmt.Sprintf("repos/%s/actions/runs/%d/pending_deployments", repo, run.ID))
				if err != nil {
					return
				}
				var items []ghPendingDeploymentItem
				if err := json.Unmarshal(out, &items); err != nil || len(items) == 0 {
					return
				}
				detailMu.Lock()
				for _, item := range items {
					if runs[idx].Environment == "" {
						runs[idx].Environment = item.Environment.Name
					}
					res.PendingApprovals = append(res.PendingApprovals, model.PendingDeploymentApproval{
						ID:              fmt.Sprintf("%d-%d", run.ID, item.Environment.ID),
						RunID:           run.ID,
						RunName:         run.Name,
						WorkflowPath:    run.WorkflowPath,
						EnvironmentID:   item.Environment.ID,
						EnvironmentName: item.Environment.Name,
						Ref:             run.Ref,
						SHA:             run.SHA,
						Actor:           run.Actor,
						RequestedAt:     run.CreatedAt,
						URL:             run.URL,
					})
				}
				detailMu.Unlock()
			}(i)

		case model.DeploymentStateFailure:
			if failedCount >= maxFailedRunLookups {
				continue
			}
			failedCount++
			detailWG.Add(1)
			go func(idx int) {
				defer detailWG.Done()
				runID := runs[idx].ID
				var summary string
				if jobsOut, err := runGH(ctx, nil, "api", fmt.Sprintf("repos/%s/actions/runs/%d/jobs?per_page=20", repo, runID)); err == nil {
					var jr ghRunJobsResp
					if json.Unmarshal(jobsOut, &jr) == nil {
						for _, job := range jr.Jobs {
							if strings.EqualFold(job.Conclusion, "failure") {
								failedStep := ""
								for _, st := range job.Steps {
									if strings.EqualFold(st.Conclusion, "failure") {
										failedStep = st.Name
										break
									}
								}
								if failedStep != "" {
									summary = fmt.Sprintf("%s: %s", job.Name, failedStep)
								} else {
									summary = fmt.Sprintf("Job %q failed", job.Name)
								}
								break
							}
						}
					}
				}
				snippet, _ := FetchRunFailedLogs(ctx, repo, runID)
				detailMu.Lock()
				runs[idx].FailedSummary = summary
				runs[idx].FailedLogSnippet = snippet
				detailMu.Unlock()
			}(i)
		}
	}
	detailWG.Wait()

	// Filter out dead/inactive environments unless they have an active/non-inactive deployment,
	// a waiting approval gate, or are explicitly declared as a valid workflow environment option.
	workflowEnvNames := make(map[string]struct{})
	for _, wf := range res.Workflows {
		for _, spec := range wf.Inputs {
			if strings.EqualFold(spec.Name, "environment") {
				for _, opt := range spec.Options {
					if key := strings.ToLower(strings.TrimSpace(opt)); key != "" {
						workflowEnvNames[key] = struct{}{}
					}
				}
			}
		}
	}
	waitingEnvNames := make(map[string]struct{}, len(res.PendingApprovals))
	for _, appr := range res.PendingApprovals {
		if key := strings.ToLower(strings.TrimSpace(appr.EnvironmentName)); key != "" {
			waitingEnvNames[key] = struct{}{}
		}
	}
	for _, name := range envOrder {
		env := envByName[name]
		key := strings.ToLower(strings.TrimSpace(env.Name))
		_, isWorkflowOpt := workflowEnvNames[key]
		_, isWaiting := waitingEnvNames[key]
		hasLiveDeploy := env.DeploymentID > 0 && env.State != model.DeploymentStateInactive
		if !hasLiveDeploy && !isWaiting && !isWorkflowOpt {
			continue
		}
		res.Environments = append(res.Environments, env)
	}

	res.Runs = runs
	return res, nil
}

// DispatchWorkflow triggers a workflow_dispatch event on GitHub Actions.
func DispatchWorkflow(ctx context.Context, repo, workflowPath, ref string, inputs map[string]string) error {
	if err := validateRepoSlug(repo); err != nil {
		return err
	}
	if err := validateWorkflowPath(workflowPath); err != nil {
		return err
	}
	if err := validateSafeRef(ref); err != nil {
		return err
	}
	workflowFile := path.Base(filepath.ToSlash(strings.TrimSpace(workflowPath)))
	if workflowFile == "" || workflowFile == "." || workflowFile == "/" {
		return fmt.Errorf("invalid workflow path %q", workflowPath)
	}

	payload := map[string]any{
		"ref": strings.TrimSpace(ref),
	}
	if len(inputs) > 0 {
		cleanInputs := make(map[string]string, len(inputs))
		for k, v := range inputs {
			if strings.TrimSpace(k) != "" {
				cleanInputs[k] = v
			}
		}
		if len(cleanInputs) > 0 {
			payload["inputs"] = cleanInputs
		}
	}

	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	endpoint := fmt.Sprintf("repos/%s/actions/workflows/%s/dispatches", strings.TrimSpace(repo), url.PathEscape(workflowFile))
	if _, err := runGH(ctx, raw, "api", "--method", "POST", endpoint, "--input", "-"); err != nil {
		return classifyDeployGHError(err)
	}
	return nil
}

// CreateGitHubDeployment creates a GitHub Deployment resource via REST API.
func CreateGitHubDeployment(ctx context.Context, repo, ref, environment, description string) (model.DeploymentRun, error) {
	if err := validateRepoSlug(repo); err != nil {
		return model.DeploymentRun{}, err
	}
	if err := validateSafeRef(ref); err != nil {
		return model.DeploymentRun{}, err
	}
	env := strings.TrimSpace(environment)
	if env == "" {
		return model.DeploymentRun{}, errors.New("environment is required")
	}

	payload := map[string]any{
		"ref":         strings.TrimSpace(ref),
		"environment": env,
		"auto_merge":  false,
	}
	if desc := strings.TrimSpace(description); desc != "" {
		payload["description"] = desc
	}

	raw, err := json.Marshal(payload)
	if err != nil {
		return model.DeploymentRun{}, err
	}
	endpoint := fmt.Sprintf("repos/%s/deployments", strings.TrimSpace(repo))
	out, err := runGH(ctx, raw, "api", "--method", "POST", endpoint, "--input", "-")
	if err != nil {
		return model.DeploymentRun{}, classifyDeployGHError(err)
	}

	var dep ghDeploymentItem
	if err := json.Unmarshal(out, &dep); err != nil {
		return model.DeploymentRun{}, fmt.Errorf("parse deployment response: %w", err)
	}
	actor := ""
	if dep.Creator != nil {
		actor = dep.Creator.Login
	}
	return model.DeploymentRun{
		ID:            dep.ID,
		Name:          fmt.Sprintf("Deploy to %s", env),
		Environment:   env,
		Ref:           dep.Ref,
		SHA:           shortSHA(dep.SHA),
		Status:        model.DeploymentStateQueued,
		Actor:         actor,
		CreatedAt:     "just now",
		CreatedAtUnix: time.Now().UnixMilli(),
		URL:           fmt.Sprintf("https://github.com/%s/deployments", strings.TrimSpace(repo)),
	}, nil
}

// ReviewPendingDeployment approves or rejects an environment protection gate on a workflow run.
func ReviewPendingDeployment(ctx context.Context, repo string, runID, environmentID int64, state, comment string) error {
	if err := validateRepoSlug(repo); err != nil {
		return err
	}
	if runID <= 0 || environmentID <= 0 {
		return errors.New("runId and environmentId must be positive")
	}
	cleanState := strings.ToLower(strings.TrimSpace(state))
	if cleanState != "approved" && cleanState != "rejected" {
		return fmt.Errorf("state must be approved or rejected, got %q", state)
	}

	payload := map[string]any{
		"environment_ids": []int64{environmentID},
		"state":           cleanState,
		"comment":         strings.TrimSpace(comment),
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	endpoint := fmt.Sprintf("repos/%s/actions/runs/%d/pending_deployments", strings.TrimSpace(repo), runID)
	if _, err := runGH(ctx, raw, "api", "--method", "POST", endpoint, "--input", "-"); err != nil {
		return classifyDeployGHError(err)
	}
	return nil
}

// RerunWorkflow triggers a re-run of failed jobs (falling back to full re-run if unsupported).
func RerunWorkflow(ctx context.Context, repo string, runID int64, failedOnly bool) error {
	if err := validateRepoSlug(repo); err != nil {
		return err
	}
	if runID <= 0 {
		return errors.New("runId must be positive")
	}
	cleanRepo := strings.TrimSpace(repo)
	if failedOnly {
		endpoint := fmt.Sprintf("repos/%s/actions/runs/%d/rerun-failed-jobs", cleanRepo, runID)
		_, err := runGH(ctx, nil, "api", "--method", "POST", endpoint)
		if err == nil {
			return nil
		}
		if !isHTTPStatus(err, "403") && !isHTTPStatus(err, "422") {
			return classifyDeployGHError(err)
		}
	}
	endpoint := fmt.Sprintf("repos/%s/actions/runs/%d/rerun", cleanRepo, runID)
	if _, err := runGH(ctx, nil, "api", "--method", "POST", endpoint); err != nil {
		return classifyDeployGHError(err)
	}
	return nil
}

// CancelWorkflowRun cancels an in-progress or waiting workflow run.
func CancelWorkflowRun(ctx context.Context, repo string, runID int64) error {
	if err := validateRepoSlug(repo); err != nil {
		return err
	}
	if runID <= 0 {
		return errors.New("runId must be positive")
	}
	endpoint := fmt.Sprintf("repos/%s/actions/runs/%d/cancel", strings.TrimSpace(repo), runID)
	if _, err := runGH(ctx, nil, "api", "--method", "POST", endpoint); err != nil {
		return classifyDeployGHError(err)
	}
	return nil
}
