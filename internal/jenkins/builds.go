package jenkins

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"harbor/internal/model"
)

var reQueueItemPath = regexp.MustCompile(`^/queue/item/([0-9]+)$`)

const (
	maxConsoleBytes = 2 << 20 // 2 MiB
	maxAPIBytes     = 4 << 20 // 4 MiB
)

type jenkinsParamDef struct {
	Name                  string   `json:"name"`
	Type                  string   `json:"type"`
	Description           string   `json:"description"`
	Choices               []string `json:"choices"`
	DefaultParameterValue struct {
		Value any `json:"value"`
	} `json:"defaultParameterValue"`
}

type jenkinsJobProperty struct {
	ParameterDefinitions []jenkinsParamDef `json:"parameterDefinitions"`
}

type jenkinsBuildAction struct {
	Causes []struct {
		UserName         string `json:"userName"`
		UserID           string `json:"userId"`
		ShortDescription string `json:"shortDescription"`
	} `json:"causes"`
	Parameters []struct {
		Name  string `json:"name"`
		Value any    `json:"value"`
	} `json:"parameters"`
	LastBuiltRevision struct {
		SHA1   string `json:"SHA1"`
		Branch []struct {
			Name string `json:"name"`
		} `json:"branch"`
	} `json:"lastBuiltRevision"`
}

type jenkinsBuildAPI struct {
	Number    int64                `json:"number"`
	Result    string               `json:"result"`
	Building  bool                 `json:"building"`
	Timestamp int64                `json:"timestamp"`
	Duration  int64                `json:"duration"`
	URL       string               `json:"url"`
	Actions   []jenkinsBuildAction `json:"actions"`
}

type jenkinsJobDetailAPI struct {
	Name      string               `json:"name"`
	FullName  string               `json:"fullName"`
	URL       string               `json:"url"`
	InQueue   bool                 `json:"inQueue"`
	Property  []jenkinsJobProperty `json:"property"`
	QueueItem *struct {
		ID  int64  `json:"id"`
		Why string `json:"why"`
	} `json:"queueItem"`
	Builds []jenkinsBuildAPI `json:"builds"`
}

// BuildInfo captures normalized details of a single Jenkins build.
type BuildInfo struct {
	Number       int64
	Result       string
	Building     bool
	State        model.DeploymentState
	TimestampMS  int64
	TimestampUTC string
	CreatedAt    string
	Duration     string
	URL          string
	Ref          string
	SHA          string
	FullSHA      string
	Actor        string
	UpstreamNum  int64
	Params       map[string]string
}

func paramValueString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case float64:
		if x == float64(int64(x)) {
			return strconv.FormatInt(int64(x), 10)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	default:
		return fmt.Sprintf("%v", x)
	}
}

func mapJenkinsBuildState(building bool, result string) model.DeploymentState {
	if building {
		return model.DeploymentStateInProgress
	}
	switch strings.ToUpper(strings.TrimSpace(result)) {
	case "SUCCESS":
		return model.DeploymentStateSuccess
	case "ABORTED", "NOT_BUILT":
		return model.DeploymentStateCancelled
	case "UNSTABLE", "FAILURE":
		return model.DeploymentStateFailure
	default:
		return model.DeploymentStateQueued
	}
}

func formatMillisRelative(ts int64) string {
	if ts <= 0 {
		return "unknown"
	}
	d := time.Since(time.UnixMilli(ts))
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
	default:
		return fmt.Sprintf("%dd ago", int(d.Hours()/24))
	}
}

func formatDurationMS(ms int64) string {
	if ms <= 0 {
		return ""
	}
	totalSec := ms / 1000
	if totalSec < 60 {
		return fmt.Sprintf("%ds", totalSec)
	}
	mins := totalSec / 60
	secs := totalSec % 60
	if secs == 0 {
		return fmt.Sprintf("%dm", mins)
	}
	return fmt.Sprintf("%dm %ds", mins, secs)
}

func shortCommit(sha string) string {
	s := strings.TrimSpace(sha)
	if len(s) > 7 {
		return s[:7]
	}
	return s
}

func parseBuildAPI(b jenkinsBuildAPI, jobURL string) BuildInfo {
	params := make(map[string]string)
	var actor, fullSHA, ref string
	var upstreamNum int64

	for _, act := range b.Actions {
		for _, p := range act.Parameters {
			val := paramValueString(p.Value)
			params[p.Name] = val
			if isBranchParamName(p.Name) {
				if ref == "" && val != "" {
					ref = val
				}
				continue
			}
			switch strings.ToLower(p.Name) {
			case "upstream_build_commit":
				if fullSHA == "" && val != "" {
					fullSHA = val
				}
			case "upstream_build":
				if upstreamNum == 0 {
					if n, err := strconv.ParseInt(strings.TrimSpace(val), 10, 64); err == nil && n > 0 {
						upstreamNum = n
					}
				}
			}
		}
		if fullSHA == "" && act.LastBuiltRevision.SHA1 != "" {
			fullSHA = act.LastBuiltRevision.SHA1
		}
		if ref == "" && len(act.LastBuiltRevision.Branch) > 0 {
			bName := strings.TrimSpace(act.LastBuiltRevision.Branch[0].Name)
			bName = strings.TrimPrefix(bName, "origin/")
			ref = bName
		}
		if actor == "" {
			for _, cause := range act.Causes {
				if cause.UserID != "" {
					actor = cause.UserID
					break
				}
				if cause.UserName != "" {
					actor = cause.UserName
					break
				}
			}
		}
	}

	fallbackURL := fmt.Sprintf("%s%d/", strings.TrimRight(jobURL, "/")+"/", b.Number)
	bURL := sanitizeHTTPURL(b.URL, fallbackURL)
	tsUTC := ""
	if b.Timestamp > 0 {
		tsUTC = time.UnixMilli(b.Timestamp).UTC().Format("2006-01-02 15:04:05 UTC")
	}

	return BuildInfo{
		Number:       b.Number,
		Result:       strings.TrimSpace(b.Result),
		Building:     b.Building,
		State:        mapJenkinsBuildState(b.Building, b.Result),
		TimestampMS:  b.Timestamp,
		TimestampUTC: tsUTC,
		CreatedAt:    formatMillisRelative(b.Timestamp),
		Duration:     formatDurationMS(b.Duration),
		URL:          bURL,
		Ref:          ref,
		SHA:          shortCommit(fullSHA),
		FullSHA:      fullSHA,
		Actor:        actor,
		UpstreamNum:  upstreamNum,
		Params:       params,
	}
}

const jobDetailTree = "name,fullName,url,inQueue,queueItem[id,why]," +
	"property[parameterDefinitions[name,type,description,choices,defaultParameterValue[value]]]," +
	"builds[number,result,building,timestamp,duration,url,actions[causes[userName,userId,shortDescription],parameters[name,value],lastBuiltRevision[SHA1,branch[name]]]]{0,6}"

func (c *Client) fetchJobDetail(ctx context.Context, jobPath string) (jenkinsJobDetailAPI, error) {
	if err := ValidateJobPath(jobPath); err != nil {
		return jenkinsJobDetailAPI{}, err
	}
	var detail jenkinsJobDetailAPI
	u := c.jobAPIURL(jobPath, "api/json?tree="+url.QueryEscape(jobDetailTree))
	if err := c.getJSON(ctx, u, &detail); err != nil {
		return jenkinsJobDetailAPI{}, err
	}
	return detail, nil
}

// GetBuildInfo fetches normalized details for a single Jenkins build number.
func (c *Client) GetBuildInfo(ctx context.Context, jobPath string, buildNumber int64) (BuildInfo, error) {
	if err := ValidateJobPath(jobPath); err != nil {
		return BuildInfo{}, err
	}
	var b jenkinsBuildAPI
	tree := "number,result,building,timestamp,duration,url,actions[causes[userName,userId,shortDescription],parameters[name,value],lastBuiltRevision[SHA1,branch[name]]]"
	u := c.jobAPIURL(jobPath, fmt.Sprintf("%d/api/json?tree=%s", buildNumber, url.QueryEscape(tree)))
	if err := c.getJSON(ctx, u, &b); err != nil {
		return BuildInfo{}, err
	}
	return parseBuildAPI(b, c.JobURL(jobPath)), nil
}

func mapParamInputs(props []jenkinsJobProperty) []model.WorkflowInputSpec {
	var out []model.WorkflowInputSpec
	seen := make(map[string]struct{})
	for _, prop := range props {
		for _, p := range prop.ParameterDefinitions {
			name := strings.TrimSpace(p.Name)
			if name == "" {
				continue
			}
			if _, dup := seen[name]; dup {
				continue
			}
			seen[name] = struct{}{}

			specType := "string"
			lowType := strings.ToLower(p.Type)
			switch {
			case strings.Contains(lowType, "boolean"):
				specType = "boolean"
			case strings.Contains(lowType, "choice") || len(p.Choices) > 0:
				specType = "choice"
			}
			out = append(out, model.WorkflowInputSpec{
				Name:        name,
				Description: strings.TrimSpace(p.Description),
				Type:        specType,
				Default:     paramValueString(p.DefaultParameterValue.Value),
				Options:     p.Choices,
			})
		}
	}
	return out
}

// FetchRecentArtifacts fetches up to 5 recent successful artifact builds for buildJobPath.
func (c *Client) FetchRecentArtifacts(ctx context.Context, buildJobPath string) ([]model.JenkinsArtifactBuild, error) {
	if strings.TrimSpace(buildJobPath) == "" {
		return nil, nil
	}
	if err := ValidateJobPath(buildJobPath); err != nil {
		return nil, err
	}
	artDetail, err := c.fetchJobDetail(ctx, buildJobPath)
	if err != nil {
		return nil, err
	}
	artURL := sanitizeHTTPURL(artDetail.URL, c.JobURL(buildJobPath))
	var artifacts []model.JenkinsArtifactBuild
	for _, ab := range artDetail.Builds {
		if ab.Building || !strings.EqualFold(ab.Result, "SUCCESS") {
			continue
		}
		info := parseBuildAPI(ab, artURL)
		artifacts = append(artifacts, model.JenkinsArtifactBuild{
			Number:    info.Number,
			Branch:    info.Ref,
			SHA:       info.SHA,
			Timestamp: info.TimestampUTC,
			CreatedAt: info.CreatedAt,
			URL:       info.URL,
		})
		if len(artifacts) >= 5 {
			break
		}
	}
	return artifacts, nil
}

// FetchJobDeployments inspects a mapped Jenkins job (and optional artifact build job) into Deploy models.
func (c *Client) FetchJobDeployments(
	ctx context.Context,
	mapping model.JenkinsJobMapping,
	defaultRef string,
	redact func(string) string,
) (model.DeploymentEnvironment, model.WorkflowOption, []model.DeploymentRun, error) {
	return c.FetchJobDeploymentsWithArtifacts(ctx, mapping, defaultRef, redact, nil, false)
}

// FetchJobDeploymentsWithArtifacts inspects a mapped Jenkins job using optional pre-fetched artifact builds.
func (c *Client) FetchJobDeploymentsWithArtifacts(
	ctx context.Context,
	mapping model.JenkinsJobMapping,
	defaultRef string,
	redact func(string) string,
	prefetchedArtifacts []model.JenkinsArtifactBuild,
	hasPrefetched bool,
) (model.DeploymentEnvironment, model.WorkflowOption, []model.DeploymentRun, error) {
	detail, err := c.fetchJobDetail(ctx, mapping.JobPath)
	if err != nil {
		return model.DeploymentEnvironment{}, model.WorkflowOption{}, nil, err
	}
	jobURL := sanitizeHTTPURL(detail.URL, c.JobURL(mapping.JobPath))
	displayName := strings.TrimSpace(detail.Name)
	if displayName == "" {
		displayName = path.Base(strings.TrimRight(mapping.JobPath, "/"))
	}

	wfName := "Jenkins · " + displayName
	if strings.TrimSpace(mapping.PipelineName) != "" {
		wfName = strings.TrimSpace(mapping.PipelineName)
	}

	wf := model.WorkflowOption{
		ID:           StableID("wf:" + mapping.JobPath),
		Provider:     "jenkins",
		Environment:  mapping.Environment,
		PipelineName: strings.TrimSpace(mapping.PipelineName),
		BuildJobPath: mapping.BuildJobPath,
		Name:         wfName,
		Path:         mapping.JobPath,
		DefaultRef:   defaultRef,
		Inputs:       mapParamInputs(detail.Property),
	}

	if mapping.BuildJobPath != "" {
		if hasPrefetched {
			wf.RecentArtifacts = prefetchedArtifacts
		} else if artifacts, artErr := c.FetchRecentArtifacts(ctx, mapping.BuildJobPath); artErr == nil {
			wf.RecentArtifacts = artifacts
		}
	}

	runs := make([]model.DeploymentRun, 0, len(detail.Builds)+1)
	if detail.InQueue && detail.QueueItem != nil {
		runs = append(runs, model.DeploymentRun{
			ID:            StableID(mapping.JobPath + "#queue:" + strconv.FormatInt(detail.QueueItem.ID, 10)),
			Provider:      "jenkins",
			Name:          displayName,
			WorkflowPath:  mapping.JobPath,
			Environment:   mapping.Environment,
			Ref:           defaultRef,
			Status:        model.DeploymentStateQueued,
			CreatedAt:     "queued now",
			CreatedAtUnix: time.Now().UnixMilli(),
			URL:           jobURL,
		})
	}

	fetchedFailedLog := false
	for _, b := range detail.Builds {
		if len(runs) >= 5 {
			break
		}
		info := parseBuildAPI(b, jobURL)
		var upstreamJobName, upstreamBuildURL string
		if mapping.BuildJobPath != "" && info.UpstreamNum > 0 {
			upstreamJobName = path.Base(strings.TrimRight(mapping.BuildJobPath, "/"))
			upstreamBuildURL = fmt.Sprintf("%s%d/", c.JobURL(mapping.BuildJobPath), info.UpstreamNum)
		}
		run := model.DeploymentRun{
			ID:                  StableID(fmt.Sprintf("%s#%d", mapping.JobPath, info.Number)),
			Provider:            "jenkins",
			BuildNumber:         info.Number,
			UpstreamBuildNumber: info.UpstreamNum,
			UpstreamJobName:     upstreamJobName,
			UpstreamBuildURL:    upstreamBuildURL,
			Name:                displayName,
			WorkflowPath:        mapping.JobPath,
			Environment:         mapping.Environment,
			Ref:                 info.Ref,
			SHA:                 info.SHA,
			Status:              info.State,
			Actor:               info.Actor,
			CreatedAt:           info.CreatedAt,
			CreatedAtUnix:       info.TimestampMS,
			Duration:            info.Duration,
			URL:                 info.URL,
		}
		if info.State == model.DeploymentStateFailure && !fetchedFailedLog {
			fetchedFailedLog = true
			if tail, tailErr := c.FetchConsoleTail(ctx, mapping.JobPath, info.Number, 150); tailErr == nil && tail != "" {
				if redact != nil {
					tail = redact(tail)
				}
				run.FailedLogSnippet = tail
			}
		}
		runs = append(runs, run)
	}

	envState := model.DeploymentStateInactive
	envRef := ""
	envSHA := ""
	envActor := ""
	envUpdated := "never"
	envURL := jobURL
	for _, r := range runs {
		if r.Status == model.DeploymentStateSuccess {
			envState = model.DeploymentStateActive
		} else {
			envState = r.Status
		}
		envRef = r.Ref
		envSHA = r.SHA
		envActor = r.Actor
		envUpdated = r.CreatedAt
		envURL = r.URL
		break
	}

	env := model.DeploymentEnvironment{
		ID:        StableID("env:" + mapping.Environment + ":" + mapping.JobPath),
		Provider:  "jenkins",
		Name:      mapping.Environment,
		Protected: mapping.Protected,
		State:     envState,
		Ref:       envRef,
		SHA:       envSHA,
		Actor:     envActor,
		UpdatedAt: envUpdated,
		URL:       envURL,
	}

	return env, wf, runs, nil
}

// TriggerBuild starts a Jenkins job with optional parameters and returns its queue URL.
func (c *Client) TriggerBuild(ctx context.Context, jobPath string, params map[string]string) (string, error) {
	if err := ValidateJobPath(jobPath); err != nil {
		return "", err
	}
	endpoint := "build"
	var body string
	var contentType string
	if len(params) > 0 {
		endpoint = "buildWithParameters"
		form := url.Values{}
		for k, v := range params {
			form.Set(k, v)
		}
		body = form.Encode()
		contentType = "application/x-www-form-urlencoded"
	}
	raw, hdr, status, err := c.doRequest(ctx, http.MethodPost, c.jobAPIURL(jobPath, endpoint), body, contentType)
	if err != nil {
		return "", err
	}
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return "", fmt.Errorf("jenkins permission denied triggering %s (HTTP %d)", jobPath, status)
	}
	if status == http.StatusConflict && endpoint == "buildWithParameters" {
		// Unparameterized job configured without parameters
		raw, hdr, status, err = c.doRequest(ctx, http.MethodPost, c.jobAPIURL(jobPath, "build"), "", "")
		if err != nil {
			return "", err
		}
	}
	if status >= 300 {
		return "", fmt.Errorf("jenkins failed to trigger %s (HTTP %d): %s", jobPath, status, truncateErrorBody(raw))
	}
	return strings.TrimSpace(hdr.Get("Location")), nil
}

// PollQueueItem checks a Jenkins queue item URL for the started build number.
func (c *Client) PollQueueItem(ctx context.Context, queueURL string) (buildNumber int64, buildURL string, cancelled bool, err error) {
	qURL, err := c.resolveQueueAPIURL(queueURL)
	if err != nil {
		return 0, "", false, err
	}
	var item struct {
		Cancelled  bool `json:"cancelled"`
		Executable *struct {
			Number int64  `json:"number"`
			URL    string `json:"url"`
		} `json:"executable"`
	}
	if err := c.getJSON(ctx, qURL, &item); err != nil {
		return 0, "", false, err
	}
	if item.Cancelled {
		return 0, "", true, nil
	}
	if item.Executable != nil && item.Executable.Number > 0 {
		return item.Executable.Number, strings.TrimSpace(item.Executable.URL), false, nil
	}
	return 0, "", false, nil
}

func (c *Client) resolveQueueAPIURL(rawLocation string) (string, error) {
	loc := strings.TrimSpace(rawLocation)
	if loc == "" {
		return "", fmt.Errorf("empty jenkins queue location")
	}
	parsed, err := url.Parse(loc)
	if err != nil {
		return "", err
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" || strings.Contains(parsed.Path, "..") {
		return "", fmt.Errorf("invalid jenkins queue location %q", rawLocation)
	}
	p := parsed.Path
	if c.basePath != "" && strings.HasPrefix(p, c.basePath+"/") {
		p = strings.TrimPrefix(p, c.basePath)
	}
	p = strings.TrimRight(p, "/")
	m := reQueueItemPath.FindStringSubmatch(p)
	if len(m) != 2 {
		return "", fmt.Errorf("invalid jenkins queue path %q", parsed.Path)
	}
	return c.baseURL + "/queue/item/" + m[1] + "/api/json", nil
}

func isBranchParamName(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "branch", "git_branch", "branch_name", "ref":
		return true
	default:
		return false
	}
}

func extractJobParams(props []jenkinsJobProperty) (defaults map[string]string, known map[string]struct{}, branchParam string) {
	defaults = make(map[string]string)
	known = make(map[string]struct{})
	for _, prop := range props {
		for _, p := range prop.ParameterDefinitions {
			name := strings.TrimSpace(p.Name)
			if name == "" {
				continue
			}
			known[name] = struct{}{}
			if defVal := paramValueString(p.DefaultParameterValue.Value); defVal != "" {
				defaults[name] = defVal
			} else if len(p.Choices) > 0 && p.Choices[0] != "" {
				defaults[name] = p.Choices[0]
			}
			if branchParam == "" && isBranchParamName(name) {
				branchParam = name
			}
		}
	}
	return defaults, known, branchParam
}

// BuildDeployParams computes parameters for triggering a deploy job from defaults, last build, optional artifact, and explicit inputs.
func (c *Client) BuildDeployParams(
	ctx context.Context,
	deployJobPath string,
	artifact *BuildInfo,
	ref string,
	extra map[string]string,
) (map[string]string, error) {
	detail, err := c.fetchJobDetail(ctx, deployJobPath)
	if err != nil {
		return nil, err
	}

	params, paramNames, branchParamName := extractJobParams(detail.Property)

	// Preserve non-transient defaults (such as ANSIBLE_ROLE / PIPELINE) from the latest build when missing.
	if len(detail.Builds) > 0 {
		lastInfo := parseBuildAPI(detail.Builds[0], c.JobURL(deployJobPath))
		for k, v := range lastInfo.Params {
			if params[k] == "" && v != "" {
				low := strings.ToLower(k)
				if low != "upstream_build" && low != "upstream_build_commit" && low != "build_timestamp_artifact" {
					params[k] = v
				}
			}
		}
	}

	for k, v := range extra {
		trimmedKey := strings.TrimSpace(k)
		if trimmedKey == "" || v == "" {
			continue
		}
		if artifact != nil {
			low := strings.ToLower(trimmedKey)
			if low == "upstream_build" || low == "upstream_build_commit" || low == "build_timestamp_artifact" {
				continue
			}
		}
		params[trimmedKey] = v
	}

	setIfKnown := func(key, val string) {
		if val == "" {
			return
		}
		if _, ok := paramNames[key]; ok || len(paramNames) == 0 {
			params[key] = val
		}
	}

	if artifact != nil {
		setIfKnown("UPSTREAM_BUILD", strconv.FormatInt(artifact.Number, 10))
		commit := artifact.FullSHA
		if commit == "" {
			commit = artifact.SHA
		}
		setIfKnown("UPSTREAM_BUILD_COMMIT", commit)
		setIfKnown("BUILD_TIMESTAMP_ARTIFACT", artifact.TimestampUTC)
		if ref == "" {
			ref = artifact.Ref
		}
	}

	if ref != "" {
		if branchParamName != "" {
			params[branchParamName] = ref
		} else if _, hasLower := paramNames["branch"]; hasLower {
			params["branch"] = ref
		}
	}
	return params, nil
}

// InjectBranchParam prepares parameters for triggering a single-stage job or artifact build job.
func (c *Client) InjectBranchParam(ctx context.Context, jobPath, ref string, extra map[string]string) (map[string]string, error) {
	detail, err := c.fetchJobDetail(ctx, jobPath)
	if err != nil {
		return nil, err
	}
	params, paramNames, branchParamName := extractJobParams(detail.Property)
	hasParams := len(paramNames) > 0
	if !hasParams && len(extra) == 0 {
		return nil, nil
	}
	for k, v := range extra {
		trimmedKey := strings.TrimSpace(k)
		if trimmedKey != "" && v != "" {
			params[trimmedKey] = v
		}
	}
	if ref != "" {
		if branchParamName != "" {
			params[branchParamName] = ref
		} else if !hasParams {
			params["branch"] = ref
		}
	}
	return params, nil
}

// Rebuild re-triggers a Jenkins job using the original build's parameters.
func (c *Client) Rebuild(ctx context.Context, jobPath string, buildNumber int64) (string, error) {
	info, err := c.GetBuildInfo(ctx, jobPath, buildNumber)
	if err != nil {
		return "", err
	}
	return c.TriggerBuild(ctx, jobPath, info.Params)
}

// StopBuild aborts a running Jenkins build.
func (c *Client) StopBuild(ctx context.Context, jobPath string, buildNumber int64) error {
	if err := ValidateJobPath(jobPath); err != nil {
		return err
	}
	raw, _, status, err := c.doRequest(ctx, http.MethodPost, c.jobAPIURL(jobPath, fmt.Sprintf("%d/stop", buildNumber)), "", "")
	if err != nil {
		return err
	}
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return fmt.Errorf("jenkins permission denied stopping #%d (HTTP %d)", buildNumber, status)
	}
	if status >= 400 && status != http.StatusFound {
		return fmt.Errorf("jenkins failed to stop #%d (HTTP %d): %s", buildNumber, status, truncateErrorBody(raw))
	}
	return nil
}

// FetchConsoleTail fetches build console output and returns the final maxLines lines.
func (c *Client) FetchConsoleTail(ctx context.Context, jobPath string, buildNumber int64, maxLines int) (string, error) {
	if err := ValidateJobPath(jobPath); err != nil {
		return "", err
	}
	raw, _, status, err := c.doRequest(ctx, http.MethodGet, c.jobAPIURL(jobPath, fmt.Sprintf("%d/consoleText", buildNumber)), "", "")
	if err != nil {
		return "", err
	}
	if status >= 300 {
		return "", fmt.Errorf("jenkins consoleText returned HTTP %d", status)
	}
	if len(raw) > maxConsoleBytes {
		raw = raw[len(raw)-maxConsoleBytes:]
	}
	text := strings.TrimSpace(strings.ReplaceAll(string(raw), "\r\n", "\n"))
	if text == "" {
		return "", nil
	}
	if maxLines <= 0 {
		return text, nil
	}
	lines := strings.Split(text, "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	return strings.TrimSpace(strings.Join(lines, "\n")), nil
}
