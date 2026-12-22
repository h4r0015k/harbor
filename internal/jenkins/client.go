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
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"harbor/internal/model"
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
	if force {
		c.loggedIn = false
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
	isHTMLResp := strings.Contains(strings.ToLower(hdr.Get("Content-Type")), "text/html")
	needsAuthRetry := status == http.StatusForbidden ||
		status == http.StatusUnauthorized ||
		(c.useProxyAuth() && (status == http.StatusFound || status == http.StatusMovedPermanently || (isHTMLResp && !strings.HasSuffix(fullURL, "/consoleText"))))
	if needsAuthRetry {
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
	out := make([]model.JenkinsJobSummary, 0)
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
