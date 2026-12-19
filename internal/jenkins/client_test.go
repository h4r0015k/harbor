package jenkins

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"harbor/internal/model"
)

func TestConfigStorePersistenceAndAllowlist(t *testing.T) {
	dir := t.TempDir()
	cs, err := NewConfigStore(dir)
	if err != nil {
		t.Fatalf("NewConfigStore: %v", err)
	}

	saved, err := cs.Save("sec_123", "sec_proxy", map[string][]model.JenkinsJobMapping{
		"org/cp-junomoney-restapi": {
			{
				Environment:  " dev ",
				JobPath:      "/1-cp-junomoney-restapi-feature-deploy-to-dev/",
				BuildJobPath: " cp-junomoney-restapi-feature-artifact ",
			},
			{
				Environment: "",
				JobPath:     "ignored-incomplete",
			},
		},
	})
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if saved.SecretID != "sec_123" || saved.ProxySecretID != "sec_proxy" || len(saved.RepoJobs["org/cp-junomoney-restapi"]) != 1 {
		t.Fatalf("unexpected saved config: %+v", saved)
	}

	info, err := os.Stat(filepath.Join(dir, "jenkins.json"))
	if err != nil {
		t.Fatalf("stat jenkins.json: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("jenkins.json mode = %o, want 0600", info.Mode().Perm())
	}

	reloaded, err := NewConfigStore(dir)
	if err != nil {
		t.Fatalf("reload ConfigStore: %v", err)
	}
	if _, ok := reloaded.FindJobForRepo("ORG/CP-JUNOMONEY-RESTAPI", "1-cp-junomoney-restapi-feature-deploy-to-dev"); !ok {
		t.Fatalf("expected case-insensitive deploy job lookup to match")
	}
	if _, ok := reloaded.FindJobForRepo("org/cp-junomoney-restapi", "cp-junomoney-restapi-feature-artifact"); !ok {
		t.Fatalf("expected buildJobPath lookup to match")
	}
	if _, ok := reloaded.FindJobForRepo("org/cp-junomoney-restapi", "arbitrary-unmapped-job"); ok {
		t.Fatalf("expected unmapped job to be rejected")
	}
}

func TestClientCrumb403RetryFolderURLAndListJobs(t *testing.T) {
	var mu sync.Mutex
	crumbCount := 0
	var triggeredPaths []string
	var triggeredBodies []string

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != "nikhil" || pass != "tok_123" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		mu.Lock()
		defer mu.Unlock()

		switch r.URL.Path {
		case "/crumbIssuer/api/json":
			crumbCount++
			val := "crumb-stale"
			if crumbCount >= 2 {
				val = "crumb-fresh"
			}
			_ = json.NewEncoder(w).Encode(map[string]string{
				"crumbRequestField": "Jenkins-Crumb",
				"crumb":             val,
			})
		case "/api/json":
			tree := r.URL.Query().Get("tree")
			if strings.Contains(tree, "nodeName") && !strings.Contains(tree, "jobs") {
				_ = json.NewEncoder(w).Encode(map[string]string{
					"mode":     "NORMAL",
					"nodeName": "built-in",
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jobs": []map[string]any{
					{
						"_class":   "com.cloudbees.hudson.plugins.folder.Folder",
						"name":     "team",
						"fullName": "team",
						"jobs": []map[string]any{
							{
								"_class":   "hudson.model.FreeStyleProject",
								"name":     "my service",
								"fullName": "team/my service",
							},
						},
					},
					{
						"_class":   "hudson.model.FreeStyleProject",
						"name":     "restapi-dev",
						"fullName": "restapi-dev",
					},
				},
			})
		case "/job/team/job/my service/buildWithParameters":
			if r.Header.Get("Jenkins-Crumb") != "crumb-fresh" {
				http.Error(w, "invalid crumb", http.StatusForbidden)
				return
			}
			body := make([]byte, 512)
			n, _ := r.Body.Read(body)
			triggeredPaths = append(triggeredPaths, r.URL.EscapedPath())
			triggeredBodies = append(triggeredBodies, string(body[:n]))
			w.Header().Set("Location", "http://example.invalid/queue/item/42/")
			w.WriteHeader(http.StatusCreated)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	client, err := NewClient(Credentials{
		BaseURL:  ts.URL,
		Username: "nikhil",
		Token:    "tok_123",
	}, ts.Client())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}

	if got := client.JobURL("team/my service"); got != ts.URL+"/job/team/job/my%20service/" {
		t.Fatalf("JobURL = %q", got)
	}

	res := client.TestConnection(context.Background())
	if !res.OK || res.NodeName != "built-in" {
		t.Fatalf("TestConnection = %+v", res)
	}

	jobs, err := client.ListJobs(context.Background())
	if err != nil {
		t.Fatalf("ListJobs: %v", err)
	}
	if len(jobs) != 2 || jobs[0].FullName != "team/my service" || jobs[1].FullName != "restapi-dev" {
		t.Fatalf("ListJobs = %+v", jobs)
	}

	loc, err := client.TriggerBuild(context.Background(), "team/my service", map[string]string{"branch": "JUNO-3455"})
	if err != nil {
		t.Fatalf("TriggerBuild: %v", err)
	}
	if !strings.HasSuffix(loc, "/queue/item/42/") {
		t.Fatalf("unexpected Location %q", loc)
	}
	if crumbCount != 2 || len(triggeredPaths) != 1 || !strings.Contains(triggeredBodies[0], "branch=JUNO-3455") {
		t.Fatalf("crumb retry failed: crumbCount=%d paths=%v bodies=%v", crumbCount, triggeredPaths, triggeredBodies)
	}
}

func TestFetchJobDeploymentsDiscoverAndChain(t *testing.T) {
	var mu sync.Mutex
	artifactPolls := 0
	deployPolls := 0
	var lastDeployParams url.Values

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()

		switch r.URL.Path {
		case "/crumbIssuer/api/json":
			_ = json.NewEncoder(w).Encode(map[string]string{
				"crumbRequestField": "Jenkins-Crumb",
				"crumb":             "c1",
			})
		case "/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jobs": []map[string]any{
					{
						"_class":   "hudson.model.FreeStyleProject",
						"name":     "cp-junomoney-restapi-feature-artifact",
						"fullName": "cp-junomoney-restapi-feature-artifact",
						"scm": map[string]any{
							"userRemoteConfigs": []map[string]string{
								{"url": "git@github.com:acme/cp-junomoney-restapi.git"},
							},
						},
						"downstreamProjects": []map[string]string{
							{"name": "1-cp-junomoney-restapi-feature-deploy-to-dev", "fullName": "1-cp-junomoney-restapi-feature-deploy-to-dev"},
							{"name": "1a-cp-junomoney-restapi-kb-reindex-dev", "fullName": "1a-cp-junomoney-restapi-kb-reindex-dev"},
						},
					},
					{
						"_class":   "hudson.model.FreeStyleProject",
						"name":     "1-cp-junomoney-restapi-feature-deploy-to-dev",
						"fullName": "1-cp-junomoney-restapi-feature-deploy-to-dev",
						"upstreamProjects": []map[string]string{
							{"name": "cp-junomoney-restapi-feature-artifact", "fullName": "cp-junomoney-restapi-feature-artifact"},
						},
					},
					{
						"_class":   "hudson.model.FreeStyleProject",
						"name":     "1a-cp-junomoney-restapi-kb-reindex-dev",
						"fullName": "1a-cp-junomoney-restapi-kb-reindex-dev",
					},
					{
						"_class":   "hudson.model.FreeStyleProject",
						"name":     "1-cp-junomoney-restapi-deploy-to-prod",
						"fullName": "1-cp-junomoney-restapi-deploy-to-prod",
					},
				},
				"views": []map[string]any{
					{
						"name": "cp-junomoney-restapi-feature-pipeline",
						"jobs": []map[string]string{
							{"name": "cp-junomoney-restapi-feature-artifact", "fullName": "cp-junomoney-restapi-feature-artifact"},
							{"name": "1-cp-junomoney-restapi-feature-deploy-to-dev", "fullName": "1-cp-junomoney-restapi-feature-deploy-to-dev"},
						},
					},
				},
			})
		case "/job/cp-junomoney-restapi-feature-artifact/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name": "cp-junomoney-restapi-feature-artifact",
				"property": []map[string]any{
					{
						"parameterDefinitions": []map[string]any{
							{
								"name":                  "branch",
								"type":                  "StringParameterDefinition",
								"defaultParameterValue": map[string]any{"value": "master"},
							},
						},
					},
				},
				"builds": []map[string]any{
					{
						"number":    2194,
						"result":    "SUCCESS",
						"building":  false,
						"timestamp": time.Now().Add(-2 * time.Minute).UnixMilli(),
						"duration":  166000,
						"actions": []map[string]any{
							{"parameters": []map[string]any{{"name": "branch", "value": "JUNO-3421"}}},
							{"lastBuiltRevision": map[string]any{"SHA1": "3bda93e4a351b936b0dde7fc2f137382c43b791a"}},
						},
					},
				},
			})
		case "/job/1-cp-junomoney-restapi-feature-deploy-to-dev/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name": "1-cp-junomoney-restapi-feature-deploy-to-dev",
				"property": []map[string]any{
					{
						"parameterDefinitions": []map[string]any{
							{"name": "UPSTREAM_BUILD", "type": "StringParameterDefinition", "defaultParameterValue": map[string]any{"value": ""}},
							{"name": "UPSTREAM_BUILD_COMMIT", "type": "StringParameterDefinition", "defaultParameterValue": map[string]any{"value": ""}},
							{"name": "BUILD_TIMESTAMP_ARTIFACT", "type": "StringParameterDefinition", "defaultParameterValue": map[string]any{"value": ""}},
							{"name": "branch", "type": "StringParameterDefinition", "defaultParameterValue": map[string]any{"value": "master"}},
							{"name": "ANSIBLE_ROLE", "type": "StringParameterDefinition", "defaultParameterValue": map[string]any{"value": "cp-junomoney-restapi"}},
						},
					},
				},
				"builds": []map[string]any{
					{
						"number":    2429,
						"result":    "FAILURE",
						"building":  false,
						"timestamp": time.Now().Add(-5 * time.Minute).UnixMilli(),
						"duration":  40000,
						"actions": []map[string]any{
							{
								"causes": []map[string]string{{"userId": "chetan_kumar"}},
								"parameters": []map[string]any{
									{"name": "branch", "value": "JUNO-3455"},
									{"name": "UPSTREAM_BUILD", "value": "2193"},
									{"name": "UPSTREAM_BUILD_COMMIT", "value": "3bda93e4a351"},
								},
							},
						},
					},
				},
			})
		case "/job/1-cp-junomoney-restapi-feature-deploy-to-dev/2429/consoleText":
			_, _ = w.Write([]byte("line1\nsecret=super_tok_999\nboom error\n"))
		case "/job/cp-junomoney-restapi-feature-artifact/buildWithParameters":
			w.Header().Set("Location", "http://wrong-host/queue/item/100/")
			w.WriteHeader(http.StatusCreated)
		case "/queue/item/100/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"executable": map[string]any{"number": 2195},
			})
		case "/job/cp-junomoney-restapi-feature-artifact/2195/api/json":
			artifactPolls++
			building := artifactPolls < 2
			result := ""
			if !building {
				result = "SUCCESS"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number":    2195,
				"building":  building,
				"result":    result,
				"timestamp": 1765255193000,
				"actions": []map[string]any{
					{"parameters": []map[string]any{{"name": "branch", "value": "JUNO-3455"}}},
					{"lastBuiltRevision": map[string]any{"SHA1": "deadbeef12345678"}},
				},
			})
		case "/job/1-cp-junomoney-restapi-feature-deploy-to-dev/buildWithParameters":
			raw := make([]byte, 2048)
			n, _ := r.Body.Read(raw)
			lastDeployParams, _ = url.ParseQuery(string(raw[:n]))
			w.Header().Set("Location", "/queue/item/200/")
			w.WriteHeader(http.StatusCreated)
		case "/queue/item/200/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"executable": map[string]any{"number": 2430},
			})
		case "/job/1-cp-junomoney-restapi-feature-deploy-to-dev/2430/api/json":
			deployPolls++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number":    2430,
				"building":  false,
				"result":    "SUCCESS",
				"timestamp": time.Now().UnixMilli(),
				"duration":  35000,
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	client, err := NewClient(Credentials{BaseURL: ts.URL, Username: "nikhil", Token: "t"}, ts.Client())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}

	// 1. Auto-discovery
	disc, err := client.DiscoverMappings(context.Background(), []string{"acme/cp-junomoney-restapi"})
	if err != nil {
		t.Fatalf("DiscoverMappings: %v", err)
	}
	rows := disc.RepoJobs["acme/cp-junomoney-restapi"]
	if len(rows) != 2 {
		t.Fatalf("discovered rows = %+v, want 2 (feature-dev + prod, ignoring kb-reindex)", rows)
	}
	if rows[0].Environment != "feature-dev" || rows[0].BuildJobPath != "cp-junomoney-restapi-feature-artifact" || rows[0].PipelineName != "cp-junomoney-restapi-feature-pipeline" {
		t.Fatalf("unexpected feature-dev mapping: %+v", rows[0])
	}
	if rows[1].Environment != "prod" || !rows[1].Protected {
		t.Fatalf("expected prod mapping to be protected: %+v", rows[1])
	}

	// 2. FetchJobDeployments + redaction
	redact := func(s string) string {
		return strings.ReplaceAll(s, "super_tok_999", "[REDACTED:SEC]")
	}
	env, wf, runs, err := client.FetchJobDeployments(context.Background(), rows[0], "JUNO-3455", redact)
	if err != nil {
		t.Fatalf("FetchJobDeployments: %v", err)
	}
	if env.Provider != "jenkins" || env.Name != "feature-dev" || wf.Name != "cp-junomoney-restapi-feature-pipeline" || len(wf.RecentArtifacts) != 1 || wf.RecentArtifacts[0].Number != 2194 {
		t.Fatalf("unexpected env/wf: env=%+v wf=%+v", env, wf)
	}
	if len(runs) != 1 || runs[0].UpstreamBuildNumber != 2193 || !strings.Contains(runs[0].FailedLogSnippet, "[REDACTED:SEC]") {
		t.Fatalf("unexpected runs: %+v", runs)
	}

	// 3. ChainManager 2-stage auto-chain
	cm := NewChainManager()
	cm.SetTimingsForTest(15*time.Millisecond, 3*time.Second)

	doneCh := make(chan struct{}, 2)
	initial, err := cm.Start(context.Background(), ChainStartRequest{
		AgentID: "agent-1",
		Repo:    "acme/cp-junomoney-restapi",
		Mapping: rows[0],
		Ref:     "JUNO-3455",
		Client:  client,
		OnStateChange: func(_ string) {
			select {
			case doneCh <- struct{}{}:
			default:
			}
		},
	})
	if err != nil {
		t.Fatalf("ChainManager.Start: %v", err)
	}
	if initial.ChainStage != "building_artifact" || initial.UpstreamJobName != "cp-junomoney-restapi-feature-artifact" {
		t.Fatalf("unexpected initial chain run: %+v", initial)
	}

	deadline := time.Now().Add(2 * time.Second)
	var completed *model.DeploymentRun
	for time.Now().Before(deadline) {
		active := cm.ActiveRuns("agent-1", "acme/cp-junomoney-restapi")
		if len(active) == 1 && active[0].ChainStage == "chained_complete" && active[0].Status == model.DeploymentStateSuccess {
			cp := active[0]
			completed = &cp
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if completed == nil {
		t.Fatalf("chain did not reach chained_complete in time; active=%+v", cm.ActiveRuns("agent-1", "acme/cp-junomoney-restapi"))
	}
	if completed.UpstreamBuildNumber != 2195 || completed.BuildNumber != 2430 {
		t.Fatalf("unexpected chained build numbers: %+v", completed)
	}
	if completed.UpstreamJobName != "cp-junomoney-restapi-feature-artifact" || !strings.Contains(completed.UpstreamBuildURL, "/2195") {
		t.Fatalf("expected upstream job & URL on completed chain: %+v", completed)
	}
	mu.Lock()
	gotUpstream := lastDeployParams.Get("UPSTREAM_BUILD")
	gotCommit := lastDeployParams.Get("UPSTREAM_BUILD_COMMIT")
	gotRole := lastDeployParams.Get("ANSIBLE_ROLE")
	gotBranch := lastDeployParams.Get("branch")
	mu.Unlock()
	if gotUpstream != "2195" || gotCommit != "deadbeef12345678" || gotRole != "cp-junomoney-restapi" || gotBranch != "JUNO-3455" {
		t.Fatalf("deploy params mismatch: upstream=%q commit=%q role=%q branch=%q", gotUpstream, gotCommit, gotRole, gotBranch)
	}
}

func TestChainManagerAbortsOnArtifactFailure(t *testing.T) {
	deployTriggered := false
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/crumbIssuer/api/json":
			_ = json.NewEncoder(w).Encode(map[string]string{"crumbRequestField": "Jenkins-Crumb", "crumb": "c1"})
		case "/job/art/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "art"})
		case "/job/art/build":
			w.Header().Set("Location", "/queue/item/9/")
			w.WriteHeader(http.StatusCreated)
		case "/queue/item/9/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{"executable": map[string]any{"number": 7}})
		case "/job/art/7/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{"number": 7, "building": false, "result": "FAILURE"})
		case "/job/art/7/consoleText":
			_, _ = w.Write([]byte("compile error: secret=secret_val_123"))
		case "/job/deploy/build", "/job/deploy/buildWithParameters":
			deployTriggered = true
			w.WriteHeader(http.StatusCreated)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	client, _ := NewClient(Credentials{BaseURL: ts.URL, Username: "u", Token: "t"}, ts.Client())
	cm := NewChainManager()
	cm.SetTimingsForTest(15*time.Millisecond, 2*time.Second)

	_, err := cm.Start(context.Background(), ChainStartRequest{
		AgentID: "a1",
		Repo:    "acme/repo",
		Mapping: model.JenkinsJobMapping{Environment: "dev", JobPath: "deploy", BuildJobPath: "art"},
		Ref:     "feat",
		Client:  client,
		Redact:  func(s string) string { return strings.ReplaceAll(s, "secret_val_123", "[REDACTED]") },
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		runs := cm.ActiveRuns("a1", "acme/repo")
		if len(runs) == 1 && runs[0].Status == model.DeploymentStateFailure {
			if deployTriggered {
				t.Fatalf("deploy job should NOT be triggered when artifact build fails")
			}
			if !strings.Contains(runs[0].FailedLogSnippet, "[REDACTED]") {
				t.Fatalf("expected redacted console snippet, got %q", runs[0].FailedLogSnippet)
			}
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("expected chained run to fail cleanly; got %+v", cm.ActiveRuns("a1", "acme/repo"))
}

func TestClientProxyBasicAuthAndJenkinsFormLogin(t *testing.T) {
	var mu sync.Mutex
	triggered := false

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Simulate nginx HTTP Basic Auth gate in front of Jenkins.
		pUser, pPass, ok := r.BasicAuth()
		if !ok || pUser != "nginx_user" || pPass != "nginx_pass" {
			w.Header().Set("WWW-Authenticate", `Basic realm="Authentication"`)
			http.Error(w, "401 Authorization Required", http.StatusUnauthorized)
			return
		}

		switch r.URL.Path {
		case "/login":
			http.SetCookie(w, &http.Cookie{Name: "JSESSIONID", Value: "pre-session", Path: "/"})
			w.WriteHeader(http.StatusOK)
		case "/j_spring_security_check":
			_ = r.ParseForm()
			if r.FormValue("j_username") == "nikhil" && r.FormValue("j_password") == "jenkins_pass" {
				http.SetCookie(w, &http.Cookie{Name: "JSESSIONID", Value: "authed-session", Path: "/"})
				w.Header().Set("Location", "/")
				w.WriteHeader(http.StatusFound)
				return
			}
			w.Header().Set("Location", "/loginError")
			w.WriteHeader(http.StatusFound)
		default:
			cookie, err := r.Cookie("JSESSIONID")
			if err != nil || cookie.Value != "authed-session" {
				http.Error(w, "jenkins session required", http.StatusForbidden)
				return
			}
			switch r.URL.Path {
			case "/api/json":
				_ = json.NewEncoder(w).Encode(map[string]string{
					"mode":     "NORMAL",
					"nodeName": "proxied-node",
				})
			case "/crumbIssuer/api/json":
				_ = json.NewEncoder(w).Encode(map[string]string{
					"crumbRequestField": "Jenkins-Crumb",
					"crumb":             "proxy-crumb",
				})
			case "/job/restapi-dev/buildWithParameters":
				if r.Header.Get("Jenkins-Crumb") != "proxy-crumb" {
					http.Error(w, "missing crumb", http.StatusForbidden)
					return
				}
				mu.Lock()
				triggered = true
				mu.Unlock()
				w.Header().Set("Location", "/queue/item/55/")
				w.WriteHeader(http.StatusCreated)
			default:
				http.NotFound(w, r)
			}
		}
	}))
	defer ts.Close()

	// 1. Valid proxy creds + valid Jenkins creds succeed via session cookie.
	client, err := NewClient(Credentials{
		BaseURL:       ts.URL,
		Username:      "nikhil",
		Token:         "jenkins_pass",
		ProxyUsername: "nginx_user",
		ProxyPassword: "nginx_pass",
	}, ts.Client())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	res := client.TestConnection(context.Background())
	if !res.OK || res.NodeName != "proxied-node" {
		t.Fatalf("expected proxied connection to succeed, got %+v", res)
	}
	if _, err := client.TriggerBuild(context.Background(), "restapi-dev", map[string]string{"branch": "JUNO-3455"}); err != nil {
		t.Fatalf("TriggerBuild via proxy: %v", err)
	}
	mu.Lock()
	didTrigger := triggered
	mu.Unlock()
	if !didTrigger {
		t.Fatalf("expected proxied TriggerBuild to succeed")
	}

	// 2. Bad Jenkins password surfaces clear form-login error.
	badJenkins, err := NewClient(Credentials{
		BaseURL:       ts.URL,
		Username:      "nikhil",
		Token:         "wrong_jenkins_pw",
		ProxyUsername: "nginx_user",
		ProxyPassword: "nginx_pass",
	}, ts.Client())
	if err != nil {
		t.Fatalf("NewClient badJenkins: %v", err)
	}
	resBadJ := badJenkins.TestConnection(context.Background())
	if resBadJ.OK || !strings.Contains(strings.ToLower(resBadJ.Error), "jenkins login failed") {
		t.Fatalf("expected jenkins login failed error, got %+v", resBadJ)
	}

	// 3. Bad proxy creds surface clear 401 proxy error.
	badProxy, err := NewClient(Credentials{
		BaseURL:       ts.URL,
		Username:      "nikhil",
		Token:         "jenkins_pass",
		ProxyUsername: "nginx_user",
		ProxyPassword: "wrong_proxy_pw",
	}, ts.Client())
	if err != nil {
		t.Fatalf("NewClient badProxy: %v", err)
	}
	resBadP := badProxy.TestConnection(context.Background())
	if resBadP.OK || !strings.Contains(strings.ToLower(resBadP.Error), "401") {
		t.Fatalf("expected 401 reverse proxy error, got %+v", resBadP)
	}
}

func TestExtractDeployEnv(t *testing.T) {
	cases := []struct {
		jobPath string
		wantEnv string
		wantOK  bool
	}{
		{"1-cp-junomoney-admin-ui-deploy-to-dev", "dev", true},
		{"1-cp-junomoney-admin-ui-dev1-deploy-to-dev", "dev1", true},
		{"1-cp-junomoney-admin-ui-dev2-deploy-to-dev", "dev2", true},
		{"1-cp-junomoney-admin-ui-feature-deploy-to-dev", "feature-dev", true},
		{"3-cp-junomoney-admin-ui-deploy-to-stg", "stg", true},
		{"4-cp-junomoney-admin-ui-deploy-to-prod", "prod", true},
		{"1a-cp-junomoney-restapi-kb-reindex-dev", "", false},
	}
	for _, tc := range cases {
		env, ok := extractDeployEnv(tc.jobPath)
		if ok != tc.wantOK || env != tc.wantEnv {
			t.Fatalf("extractDeployEnv(%q) = (%q, %v), want (%q, %v)", tc.jobPath, env, ok, tc.wantEnv, tc.wantOK)
		}
	}
}

func TestFetchRecentArtifactsAndPrefetchedDeployments(t *testing.T) {
	var artHits int
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/job/art-job/api/json":
			artHits++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name": "art-job",
				"builds": []map[string]any{
					{"number": 102, "result": "", "building": true},
					{"number": 101, "result": "SUCCESS", "building": false, "actions": []map[string]any{{"parameters": []map[string]any{{"name": "branch", "value": "feat-x"}}}}},
					{"number": 100, "result": "FAILURE", "building": false},
				},
			})
		case "/job/deploy-job/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name":   "deploy-job",
				"builds": []map[string]any{},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	client, err := NewClient(Credentials{BaseURL: ts.URL, Username: "u", Token: "t"}, ts.Client())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}

	arts, err := client.FetchRecentArtifacts(context.Background(), "art-job")
	if err != nil {
		t.Fatalf("FetchRecentArtifacts: %v", err)
	}
	if len(arts) != 1 || arts[0].Number != 101 || arts[0].Branch != "feat-x" {
		t.Fatalf("unexpected artifacts: %+v", arts)
	}

	mapping := model.JenkinsJobMapping{
		Environment:  "dev",
		JobPath:      "deploy-job",
		BuildJobPath: "art-job",
		PipelineName: "my-pipeline",
	}
	_, wf, _, err := client.FetchJobDeploymentsWithArtifacts(context.Background(), mapping, "main", nil, arts, true)
	if err != nil {
		t.Fatalf("FetchJobDeploymentsWithArtifacts: %v", err)
	}
	if artHits != 1 {
		t.Fatalf("expected prefetched artifacts to avoid refetching art-job; artHits=%d", artHits)
	}
	if len(wf.RecentArtifacts) != 1 || wf.RecentArtifacts[0].Number != 101 || wf.Name != "my-pipeline" {
		t.Fatalf("unexpected workflow result: %+v", wf)
	}
}

func TestValidateJobPathRejectsTraversal(t *testing.T) {
	bad := []string{
		"",
		"/",
		"../script",
		"folder/../script",
		"folder/..",
		"./job",
		"job?foo=bar",
		"job#frag",
		"job\\evil",
		"job%2e%2e",
	}
	for _, p := range bad {
		if err := ValidateJobPath(p); err == nil {
			t.Fatalf("ValidateJobPath(%q) succeeded, expected error", p)
		}
	}
	for _, p := range []string{"my-job", "folder/my-job_1", "/folder/nested/deploy/"} {
		if err := ValidateJobPath(p); err != nil {
			t.Fatalf("ValidateJobPath(%q) returned unexpected error: %v", p, err)
		}
	}
}

func TestNewClientRefusesCrossOriginRedirects(t *testing.T) {
	var evilHit bool
	evilTS := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		evilHit = true
		w.WriteHeader(http.StatusOK)
	}))
	defer evilTS.Close()

	jenkinsTS := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, evilTS.URL+"/steal-creds", http.StatusFound)
	}))
	defer jenkinsTS.Close()

	for _, proxyUser := range []string{"", "nginx_user"} {
		creds := Credentials{BaseURL: jenkinsTS.URL, Username: "nikhil", Token: "secret_tok"}
		if proxyUser != "" {
			creds.ProxyUsername = proxyUser
			creds.ProxyPassword = "nginx_pass"
		}
		client, err := NewClient(creds, jenkinsTS.Client())
		if err != nil {
			t.Fatalf("NewClient(%q): %v", proxyUser, err)
		}
		res := client.TestConnection(context.Background())
		if res.OK {
			t.Fatalf("expected cross-origin redirect to fail (proxyUser=%q)", proxyUser)
		}
		if evilHit {
			t.Fatalf("cross-origin redirect target was contacted (proxyUser=%q)", proxyUser)
		}
	}
}

func TestResolveQueueAPIURLAndSanitizeHTTPURL(t *testing.T) {
	c, err := NewClient(Credentials{
		BaseURL:  "https://ci.example.com/jenkins",
		Username: "u",
		Token:    "t",
	}, nil)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}

	got, err := c.resolveQueueAPIURL("https://ci.example.com/jenkins/queue/item/42/")
	if err != nil || got != "https://ci.example.com/jenkins/queue/item/42/api/json" {
		t.Fatalf("resolveQueueAPIURL valid subpath = (%q, %v)", got, err)
	}
	// Reverse-proxied Jenkins instances often emit an internal host/scheme in Location; verify rewrite stays pinned to baseURL.
	rewritten, err := c.resolveQueueAPIURL("http://internal-jenkins:8080/jenkins/queue/item/42/")
	if err != nil || rewritten != "https://ci.example.com/jenkins/queue/item/42/api/json" {
		t.Fatalf("resolveQueueAPIURL internal proxy host rewrite = (%q, %v)", rewritten, err)
	}

	badQueue := []string{
		"https://ci.example.com/script",
		"https://ci.example.com/jenkins/queue/item/42/../../script",
		"/queue/item/42?foo=bar",
		"/queue/item/abc",
	}
	for _, q := range badQueue {
		if _, err := c.resolveQueueAPIURL(q); err == nil {
			t.Fatalf("resolveQueueAPIURL(%q) succeeded, expected error", q)
		}
	}

	fallback := c.JobURL("my-job")
	if gotURL := sanitizeHTTPURL("javascript:alert(1)", fallback); gotURL != fallback {
		t.Fatalf("sanitizeHTTPURL allowed unsafe scheme: %q", gotURL)
	}
	if gotURL := sanitizeHTTPURL("data:text/html,hi", fallback); gotURL != fallback {
		t.Fatalf("sanitizeHTTPURL allowed data URI: %q", gotURL)
	}
	if gotURL := sanitizeHTTPURL("https://ci.example.com/jenkins/job/my-job/5/", fallback); gotURL != "https://ci.example.com/jenkins/job/my-job/5/" {
		t.Fatalf("sanitizeHTTPURL rejected valid URL: %q", gotURL)
	}
}

func TestBuildDeployParamsPreservesArtifactWhenExtraEmpty(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/job/deploy-job/api/json") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{
				"property": [{"parameterDefinitions": [
					{"name": "UPSTREAM_BUILD", "defaultParameterValue": {"value": ""}},
					{"name": "UPSTREAM_BUILD_COMMIT", "defaultParameterValue": {"value": ""}},
					{"name": "BUILD_TIMESTAMP_ARTIFACT", "defaultParameterValue": {"value": ""}},
					{"name": "branch", "defaultParameterValue": {"value": "main"}},
					{"name": "ANSIBLE_ROLE", "defaultParameterValue": {"value": ""}}
				]}],
				"builds": [{"number": 10, "actions": [{"parameters": [
					{"name": "ANSIBLE_ROLE", "value": "web-api"}
				]}]}]
			}`)
			return
		}
		http.NotFound(w, r)
	}))
	defer ts.Close()

	c, err := NewClient(Credentials{BaseURL: ts.URL, Username: "u", Token: "t"}, nil)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}

	params, err := c.BuildDeployParams(context.Background(), "deploy-job", &BuildInfo{
		Number:       42,
		SHA:          "abc1234",
		FullSHA:      "abc1234567890",
		TimestampUTC: "2026-12-19T00:00:00Z",
		Ref:          "feat/login",
	}, "feat/login", map[string]string{
		"UPSTREAM_BUILD":           "",
		"UPSTREAM_BUILD_COMMIT":    "stale",
		"BUILD_TIMESTAMP_ARTIFACT": "",
		"ANSIBLE_ROLE":             "",
		"branch":                   "",
	})
	if err != nil {
		t.Fatalf("BuildDeployParams: %v", err)
	}
	if params["UPSTREAM_BUILD"] != "42" || params["UPSTREAM_BUILD_COMMIT"] != "abc1234567890" || params["BUILD_TIMESTAMP_ARTIFACT"] != "2026-12-19T00:00:00Z" {
		t.Fatalf("computed artifact params clobbered: %+v", params)
	}
	if params["ANSIBLE_ROLE"] != "web-api" {
		t.Fatalf("expected preserved ANSIBLE_ROLE=web-api, got %q", params["ANSIBLE_ROLE"])
	}
	if params["branch"] != "feat/login" {
		t.Fatalf("expected branch=feat/login, got %q", params["branch"])
	}
}
