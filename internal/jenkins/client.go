package jenkins

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"harbor/internal/model"
)

var reQueueItemPath = regexp.MustCompile(`^/queue/item/([0-9]+)$`)

const (
	maxConsoleBytes = 2 << 20 // 2 MiB
	maxAPIBytes     = 4 << 20 // 4 MiB
)

type Credentials struct {
	BaseURL       string
	Username      string
	Token         string
	ProxyUsername string
	ProxyPassword string
}

type crumbInfo struct {
	Field   string `json:"crumbRequestField"`
	Value   string `json:"crumb"`
	fetched bool
}

// Client is a pure Go HTTP client for the Jenkins REST API.
type Client struct {
	baseURL       string
	baseScheme    string
	baseHost      string
	basePath      string
	username      string
	token         string
	proxyUsername string
	proxyPassword string
	httpClient    *http.Client

	sessionMu sync.Mutex
	loggedIn  bool

	crumbMu sync.Mutex
	crumb   crumbInfo
}

// ValidateJobPath verifies that a Jenkins job path contains only safe folder/job segments.
func ValidateJobPath(jobPath string) error {
	clean := strings.Trim(strings.TrimSpace(jobPath), "/")
	if clean == "" {
		return fmt.Errorf("jenkins job path cannot be empty")
	}
	for _, r := range clean {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("invalid control character in jenkins job path")
		}
		switch r {
		case '?', '#', '\\', '%':
			return fmt.Errorf("invalid character %q in jenkins job path", r)
		}
	}
	for _, seg := range strings.Split(clean, "/") {
		trimmed := strings.TrimSpace(seg)
		if trimmed == "" || trimmed == "." || trimmed == ".." {
			return fmt.Errorf("invalid path segment in jenkins job path %q", jobPath)
		}
	}
	return nil
}

func sanitizeHTTPURL(raw, fallback string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return fallback
	}
	if !strings.EqualFold(parsed.Scheme, "http") && !strings.EqualFold(parsed.Scheme, "https") {
		return fallback
	}
	return trimmed
}

func truncateErrorBody(raw []byte) string {
	cleaned := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, string(raw))
	s := strings.Join(strings.Fields(cleaned), " ")
	const maxRunes = 240
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes]) + "..."
}

// NewClient constructs a Jenkins API client after validating base URL and credentials.
func NewClient(creds Credentials, httpClient *http.Client) (*Client, error) {
	rawURL := strings.TrimSpace(creds.BaseURL)
	if rawURL == "" {
		return nil, fmt.Errorf("jenkins base URL is required")
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, fmt.Errorf("invalid jenkins base URL %q", creds.BaseURL)
	}
	user := strings.TrimSpace(creds.Username)
	tok := strings.TrimSpace(creds.Token)
	if user == "" || tok == "" {
		return nil, fmt.Errorf("jenkins username and password/API token are required")
	}
	proxyUser := strings.TrimSpace(creds.ProxyUsername)
	proxyPass := strings.TrimSpace(creds.ProxyPassword)
	if (proxyUser != "") != (proxyPass != "") {
		return nil, fmt.Errorf("reverse proxy secret must include both username and password")
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
	}
	copied := *httpClient
	if proxyUser != "" {
		jar, _ := cookiejar.New(nil)
		copied.Jar = jar
	}
	baseScheme, baseHost := parsed.Scheme, parsed.Host
	basePath := strings.TrimRight(parsed.Path, "/")
	copied.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return fmt.Errorf("stopped after 5 redirects")
		}
		if !strings.EqualFold(req.URL.Scheme, baseScheme) || !strings.EqualFold(req.URL.Host, baseHost) {
			return fmt.Errorf("refused cross-origin jenkins redirect to %s://%s", req.URL.Scheme, req.URL.Host)
		}
		if proxyUser != "" {
			req.SetBasicAuth(proxyUser, proxyPass)
		} else {
			req.SetBasicAuth(user, tok)
		}
		return nil
	}
	return &Client{
		baseURL:       strings.TrimRight(rawURL, "/"),
		baseScheme:    baseScheme,
		baseHost:      baseHost,
		basePath:      basePath,
		username:      user,
		token:         tok,
		proxyUsername: proxyUser,
		proxyPassword: proxyPass,
		httpClient:    &copied,
	}, nil
}

func (c *Client) useProxyAuth() bool {
	return c.proxyUsername != "" && c.proxyPassword != ""
}

func (c *Client) applyAuth(req *http.Request) {
	if c.useProxyAuth() {
		req.SetBasicAuth(c.proxyUsername, c.proxyPassword)
		return
	}
	req.SetBasicAuth(c.username, c.token)
}

func (c *Client) ensureJenkinsSession(ctx context.Context, force bool) error {
	if !c.useProxyAuth() {
		return nil
	}
	c.sessionMu.Lock()
	defer c.sessionMu.Unlock()

	if !force && c.loggedIn {
		return nil
	}

	noRedirect := *c.httpClient
	noRedirect.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}

	// Step 1: Prime JSESSIONID cookie via /login through the proxy Basic Auth gate.
	loginGet, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/login", nil)
	if err != nil {
		return err
	}
	c.applyAuth(loginGet)
	getResp, err := noRedirect.Do(loginGet)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(getResp.Body, 64*1024))
	_ = getResp.Body.Close()
	if getResp.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("reverse proxy authentication failed (HTTP 401)")
	}

	// Step 2: Submit Jenkins form login so subsequent calls authenticate via session cookie.
	form := url.Values{
		"j_username": {c.username},
		"j_password": {c.token},
		"from":       {"/"},
		"Submit":     {"Sign in"},
	}
	loginPost, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		c.baseURL+"/j_spring_security_check",
		strings.NewReader(form.Encode()),
	)
	if err != nil {
		return err
	}
	c.applyAuth(loginPost)
	loginPost.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	postResp, err := noRedirect.Do(loginPost)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(postResp.Body, 64*1024))
	_ = postResp.Body.Close()

	if postResp.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("reverse proxy authentication failed (HTTP 401)")
	}
	loc := strings.ToLower(postResp.Header.Get("Location"))
	if strings.Contains(loc, "loginerror") || postResp.StatusCode >= 400 {
		return fmt.Errorf("jenkins login failed — check Jenkins username and password")
	}

	c.loggedIn = true
	c.crumbMu.Lock()
	c.crumb = crumbInfo{}
	c.crumbMu.Unlock()
	return nil
}

// StableID hashes arbitrary strings into a deterministic positive int64 for UI run keys.
func StableID(key string) int64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(key))
	v := int64(h.Sum64() & 0x7fffffffffffffff)
	if v == 0 {
		return 1
	}
	return v
}

// JobURL returns the canonical browser URL for a Jenkins job path (supports folders).
func (c *Client) JobURL(jobPath string) string {
	clean := strings.Trim(strings.TrimSpace(jobPath), "/")
	if clean == "" {
		return c.baseURL + "/"
	}
	parts := strings.Split(clean, "/")
	var b strings.Builder
	b.WriteString(c.baseURL)
	for _, seg := range parts {
		seg = strings.TrimSpace(seg)
		if seg == "" {
			continue
		}
		b.WriteString("/job/")
		b.WriteString(url.PathEscape(seg))
	}
	b.WriteByte('/')
	return b.String()
}

func (c *Client) jobAPIURL(jobPath, suffix string) string {
	return c.JobURL(jobPath) + strings.TrimLeft(suffix, "/")
}

func (c *Client) getCrumb(ctx context.Context, forceRefresh bool) (crumbInfo, error) {
	c.crumbMu.Lock()
	if !forceRefresh && c.crumb.fetched {
		cached := c.crumb
		c.crumbMu.Unlock()
		return cached, nil
	}
	c.crumbMu.Unlock()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/crumbIssuer/api/json", nil)
	if err != nil {
		return crumbInfo{}, err
	}
	c.applyAuth(req)
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return crumbInfo{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		info := crumbInfo{fetched: true}
		c.crumbMu.Lock()
		c.crumb = info
		c.crumbMu.Unlock()
		return info, nil
	}
	if resp.StatusCode == http.StatusUnauthorized && c.useProxyAuth() {
		return crumbInfo{}, fmt.Errorf("reverse proxy authentication failed (HTTP 401)")
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return crumbInfo{}, fmt.Errorf("jenkins authentication failed (HTTP %d)", resp.StatusCode)
	}
	if resp.StatusCode >= 300 {
		return crumbInfo{}, fmt.Errorf("jenkins crumbIssuer returned HTTP %d", resp.StatusCode)
	}

	var parsed crumbInfo
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(&parsed); err != nil {
		return crumbInfo{}, fmt.Errorf("decode jenkins crumb: %w", err)
	}
	parsed.fetched = true

	c.crumbMu.Lock()
	c.crumb = parsed
	c.crumbMu.Unlock()
	return parsed, nil
}

func (c *Client) doRequest(ctx context.Context, method, fullURL string, body string, contentType string) ([]byte, http.Header, int, error) {
	if err := c.ensureJenkinsSession(ctx, false); err != nil {
		return nil, nil, 0, err
	}

	var crumb crumbInfo
	if method != http.MethodGet && method != http.MethodHead {
		if ci, err := c.getCrumb(ctx, false); err == nil {
			crumb = ci
		}
	}

	attempt := func(ci crumbInfo) ([]byte, http.Header, int, error) {
		var bodyReader io.Reader
		if body != "" {
			bodyReader = strings.NewReader(body)
		}
		req, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
		if err != nil {
			return nil, nil, 0, err
		}
		c.applyAuth(req)
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		if ci.Field != "" && ci.Value != "" {
			req.Header.Set(ci.Field, ci.Value)
		}
		resp, err := c.httpClient.Do(req)
		if err != nil {
			return nil, nil, 0, err
		}
		defer resp.Body.Close()
		raw, err := io.ReadAll(io.LimitReader(resp.Body, maxAPIBytes))
		if err != nil {
			return nil, resp.Header, resp.StatusCode, err
		}
		return raw, resp.Header, resp.StatusCode, nil
	}

	raw, hdr, status, err := attempt(crumb)
	if err != nil {
		return nil, nil, 0, err
	}
	if status == http.StatusForbidden {
		retried := false
		nextCrumb := crumb
		if c.useProxyAuth() {
			if sErr := c.ensureJenkinsSession(ctx, true); sErr == nil {
				retried = true
			}
		}
		if method != http.MethodGet && method != http.MethodHead {
			if fresh, cErr := c.getCrumb(ctx, true); cErr == nil {
				nextCrumb = fresh
				retried = true
			}
		}
		if retried {
			raw, hdr, status, err = attempt(nextCrumb)
			if err != nil {
				return nil, nil, 0, err
			}
		}
	}
	return raw, hdr, status, nil
}

func (c *Client) getJSON(ctx context.Context, fullURL string, dst any) error {
	raw, _, status, err := c.doRequest(ctx, http.MethodGet, fullURL, "", "")
	if err != nil {
		return err
	}
	if status == http.StatusUnauthorized && c.useProxyAuth() {
		return fmt.Errorf("reverse proxy authentication failed (HTTP 401)")
	}
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return fmt.Errorf("jenkins authentication failed (HTTP %d)", status)
	}
	if status == http.StatusNotFound {
		return fmt.Errorf("jenkins resource not found (%s)", fullURL)
	}
	if status >= 300 {
		return fmt.Errorf("jenkins HTTP %d: %s", status, truncateErrorBody(raw))
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return fmt.Errorf("decode jenkins response: %w", err)
	}
	return nil
}

// TestConnection verifies credentials and base URL against /api/json.
func (c *Client) TestConnection(ctx context.Context) model.JenkinsTestResult {
	var resp struct {
		Mode     string `json:"mode"`
		NodeName string `json:"nodeName"`
	}
	if err := c.getJSON(ctx, c.baseURL+"/api/json?tree=mode,nodeName", &resp); err != nil {
		return model.JenkinsTestResult{
			OK:    false,
			URL:   c.baseURL,
			Error: err.Error(),
		}
	}
	return model.JenkinsTestResult{
		OK:       true,
		URL:      c.baseURL,
		NodeName: strings.TrimSpace(resp.NodeName),
	}
}

type jenkinsJobTreeItem struct {
	Class    string               `json:"_class"`
	Name     string               `json:"name"`
	FullName string               `json:"fullName"`
	URL      string               `json:"url"`
	Jobs     []jenkinsJobTreeItem `json:"jobs"`
}

func isFolderClass(cls string) bool {
	low := strings.ToLower(cls)
	return strings.Contains(low, "folder") || strings.Contains(low, "organizationfolder")
}

// ListJobs returns runnable jobs on the Jenkins controller (traversing up to 3 folder levels).
func (c *Client) ListJobs(ctx context.Context) ([]model.JenkinsJobSummary, error) {
	var root struct {
		Jobs []jenkinsJobTreeItem `json:"jobs"`
	}
	tree := "jobs[name,fullName,url,_class,jobs[name,fullName,url,_class,jobs[name,fullName,url,_class]]]"
	if err := c.getJSON(ctx, c.baseURL+"/api/json?tree="+url.QueryEscape(tree), &root); err != nil {
		return nil, err
	}
	var out []model.JenkinsJobSummary
	var walk func(prefix string, items []jenkinsJobTreeItem)
	walk = func(prefix string, items []jenkinsJobTreeItem) {
		for _, item := range items {
			full := strings.TrimSpace(item.FullName)
			if full == "" {
				if prefix != "" {
					full = prefix + "/" + item.Name
				} else {
					full = item.Name
				}
			}
			if len(item.Jobs) > 0 || isFolderClass(item.Class) {
				walk(full, item.Jobs)
				continue
			}
			jobURL := sanitizeHTTPURL(item.URL, c.JobURL(full))
			out = append(out, model.JenkinsJobSummary{
				Name:     item.Name,
				FullName: full,
				URL:      jobURL,
			})
		}
	}
	walk("", root.Jobs)
	return out, nil
}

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
	Name       string               `json:"name"`
	FullName   string               `json:"fullName"`
	URL        string               `json:"url"`
	InQueue    bool                 `json:"inQueue"`
	Property   []jenkinsJobProperty `json:"property"`
	QueueItem  *struct {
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
			ID:           StableID(mapping.JobPath + "#queue:" + strconv.FormatInt(detail.QueueItem.ID, 10)),
			Provider:     "jenkins",
			Name:         displayName,
			WorkflowPath: mapping.JobPath,
			Environment:  mapping.Environment,
			Ref:          defaultRef,
			Status:       model.DeploymentStateQueued,
			CreatedAt:    "queued now",
			URL:          jobURL,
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

	for k, v := range extra {
		if strings.TrimSpace(k) != "" {
			params[k] = v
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
	if ref != "" {
		if branchParamName != "" {
			params[branchParamName] = ref
		} else if !hasParams {
			params["branch"] = ref
		}
	}
	for k, v := range extra {
		if strings.TrimSpace(k) != "" {
			params[k] = v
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
