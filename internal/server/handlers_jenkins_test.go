package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"harbor/internal/github"
	"harbor/internal/model"
)

func TestJenkinsConfigTestDiscoverAndDeployMerge(t *testing.T) {
	var mu sync.Mutex
	failJenkins := false
	var triggeredJob string
	var rebuiltNum int64
	var stoppedNum int64

	jenkinsTS := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		shouldFail := failJenkins
		mu.Unlock()
		if shouldFail {
			http.Error(w, "jenkins down", http.StatusInternalServerError)
			return
		}

		switch r.URL.Path {
		case "/crumbIssuer/api/json":
			_ = json.NewEncoder(w).Encode(map[string]string{"crumbRequestField": "Jenkins-Crumb", "crumb": "c1"})
		case "/api/json":
			if r.URL.Query().Get("tree") == "mode,nodeName" {
				_ = json.NewEncoder(w).Encode(map[string]string{"mode": "NORMAL", "nodeName": "main-ctrl"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jobs": []map[string]any{
					{
						"_class":   "hudson.model.FreeStyleProject",
						"name":     "1-restapi-deploy-to-dev",
						"fullName": "1-restapi-deploy-to-dev",
					},
					{
						"_class":   "hudson.model.FreeStyleProject",
						"name":     "restapi-feature-artifact",
						"fullName": "restapi-feature-artifact",
					},
				},
			})
		case "/job/1-restapi-deploy-to-dev/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name": "1-restapi-deploy-to-dev",
				"property": []map[string]any{
					{"parameterDefinitions": []map[string]any{{"name": "branch", "type": "StringParameterDefinition", "defaultParameterValue": map[string]any{"value": "master"}}}},
				},
				"builds": []map[string]any{
					{
						"number":   501,
						"result":   "SUCCESS",
						"building": false,
						"actions":  []map[string]any{{"parameters": []map[string]any{{"name": "branch", "value": "JUNO-3455"}}}},
					},
				},
			})
		case "/job/1-restapi-deploy-to-dev/501/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number":  501,
				"result":  "SUCCESS",
				"actions": []map[string]any{{"parameters": []map[string]any{{"name": "branch", "value": "JUNO-3455"}}}},
			})
		case "/job/1-restapi-deploy-to-dev/buildWithParameters":
			mu.Lock()
			triggeredJob = "1-restapi-deploy-to-dev"
			mu.Unlock()
			w.Header().Set("Location", "/queue/item/77/")
			w.WriteHeader(http.StatusCreated)
		case "/job/restapi-feature-artifact/api/json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name": "restapi-feature-artifact",
				"property": []map[string]any{
					{"parameterDefinitions": []map[string]any{{"name": "branch", "type": "StringParameterDefinition", "defaultParameterValue": map[string]any{"value": "master"}}}},
				},
			})
		case "/job/restapi-feature-artifact/buildWithParameters":
			mu.Lock()
			triggeredJob = "restapi-feature-artifact"
			mu.Unlock()
			w.Header().Set("Location", "/queue/item/78/")
			w.WriteHeader(http.StatusCreated)
		case "/job/1-restapi-deploy-to-dev/501/stop":
			mu.Lock()
			stoppedNum = 501
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
		default:
			if r.URL.Path == "/job/1-restapi-deploy-to-dev/502/api/json" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"number":  502,
					"actions": []map[string]any{{"parameters": []map[string]any{{"name": "branch", "value": "JUNO-3455"}}}},
				})
				return
			}
			http.NotFound(w, r)
		}
	}))
	defer jenkinsTS.Close()

	srv, st := newTestServer(t, "")
	srv.jenkinsHTTPClient = jenkinsTS.Client()
	srv.deployAPI = &fakeDeployClient{
		repos: []github.RepoDeploymentsRequest{
			{
				TargetID:      "tgt-restapi",
				TargetName:    "restapi",
				Repo:          "acme/restapi",
				CurrentBranch: "JUNO-3455",
				DefaultBranch: "master",
			},
		},
	}

	sec, err := srv.vault.Create(model.UpsertSecretInput{
		Key:      "JENKINS_TOKEN",
		Env:      "ci",
		URL:      jenkinsTS.URL,
		Username: "nikhil",
		Value:    "secret_tok_abc",
	})
	if err != nil {
		t.Fatalf("Create secret: %v", err)
	}

	agent, err := st.CreateAgent(model.CreateAgentInput{
		Name: "jenkins-test",
		Cwd:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	ts := httptest.NewServer(srv)
	defer ts.Close()

	// 1. PUT /api/jenkins/config saves non-secret mapping and enriches secretKey/serverUrl
	cfgBody, _ := json.Marshal(map[string]any{
		"secretId": sec.ID,
		"repoJobs": map[string]any{
			"acme/restapi": []map[string]any{
				{"environment": "dev", "jobPath": "1-restapi-deploy-to-dev"},
			},
		},
	})
	putReq, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/jenkins/config", bytes.NewReader(cfgBody))
	putResp, err := http.DefaultClient.Do(putReq)
	if err != nil {
		t.Fatalf("PUT config: %v", err)
	}
	var savedCfg model.JenkinsConfig
	_ = json.NewDecoder(putResp.Body).Decode(&savedCfg)
	putResp.Body.Close()
	if putResp.StatusCode != http.StatusOK || savedCfg.SecretKey != "JENKINS_TOKEN" || savedCfg.ServerURL != jenkinsTS.URL {
		t.Fatalf("unexpected PUT config status=%d cfg=%+v", putResp.StatusCode, savedCfg)
	}

	// 2. POST /api/jenkins/test & /api/jenkins/discover
	testBody, _ := json.Marshal(map[string]string{"secretId": sec.ID})
	testResp, err := http.Post(ts.URL+"/api/jenkins/test", "application/json", bytes.NewReader(testBody))
	if err != nil {
		t.Fatalf("POST test: %v", err)
	}
	var testRes model.JenkinsTestResult
	_ = json.NewDecoder(testResp.Body).Decode(&testRes)
	testResp.Body.Close()
	if !testRes.OK || testRes.NodeName != "main-ctrl" {
		t.Fatalf("unexpected test result: %+v", testRes)
	}

	discBody, _ := json.Marshal(map[string]any{"secretId": sec.ID, "repos": []string{"acme/restapi"}})
	discResp, err := http.Post(ts.URL+"/api/jenkins/discover", "application/json", bytes.NewReader(discBody))
	if err != nil {
		t.Fatalf("POST discover: %v", err)
	}
	var discRes model.JenkinsDiscoverResult
	_ = json.NewDecoder(discResp.Body).Decode(&discRes)
	discResp.Body.Close()
	if discRes.MatchedCount != 1 || len(discRes.RepoJobs["acme/restapi"]) != 1 {
		t.Fatalf("unexpected discover result: %+v", discRes)
	}

	// 3. GET /api/agents/{id}/deployments merges Jenkins envs, workflows, runs
	depResp, err := http.Get(ts.URL + "/api/agents/" + agent.ID + "/deployments")
	if err != nil {
		t.Fatalf("GET deployments: %v", err)
	}
	var list []model.RepoDeployments
	_ = json.NewDecoder(depResp.Body).Decode(&list)
	depResp.Body.Close()
	if len(list) != 1 || len(list[0].Environments) != 1 || list[0].Environments[0].Provider != "jenkins" || len(list[0].Runs) != 1 || list[0].Runs[0].BuildNumber != 501 {
		t.Fatalf("unexpected merged deployments: %+v", list)
	}

	// 4. Reject unmapped Jenkins job trigger
	badDispatch, _ := json.Marshal(model.DispatchDeploymentInput{
		Repo:         "acme/restapi",
		Provider:     "jenkins",
		Mode:         "workflow",
		WorkflowPath: "unmapped-evil-job",
		Ref:          "JUNO-3455",
	})
	badResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/dispatch", "application/json", bytes.NewReader(badDispatch))
	if err != nil {
		t.Fatalf("bad dispatch: %v", err)
	}
	badResp.Body.Close()
	if badResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for unmapped Jenkins job, got %d", badResp.StatusCode)
	}

	// 5. Dispatch mapped Jenkins job
	goodDispatch, _ := json.Marshal(model.DispatchDeploymentInput{
		Repo:         "acme/restapi",
		Provider:     "jenkins",
		Mode:         "workflow",
		WorkflowPath: "1-restapi-deploy-to-dev",
		Environment:  "dev",
		Ref:          "JUNO-3455",
	})
	goodResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/dispatch", "application/json", bytes.NewReader(goodDispatch))
	if err != nil {
		t.Fatalf("good dispatch: %v", err)
	}
	var dispatchedRun model.DeploymentRun
	_ = json.NewDecoder(goodResp.Body).Decode(&dispatchedRun)
	goodResp.Body.Close()
	if goodResp.StatusCode != http.StatusOK || dispatchedRun.Provider != "jenkins" {
		t.Fatalf("unexpected good dispatch status=%d run=%+v", goodResp.StatusCode, dispatchedRun)
	}

	mu.Lock()
	gotTriggered := triggeredJob
	triggeredJob = ""
	mu.Unlock()
	if gotTriggered != "1-restapi-deploy-to-dev" {
		t.Fatalf("expected Jenkins job to trigger, got %q", gotTriggered)
	}

	// 6. Rerun & Stop mapped Jenkins build
	rerunBody, _ := json.Marshal(map[string]any{
		"repo":         "acme/restapi",
		"provider":     "jenkins",
		"workflowPath": "1-restapi-deploy-to-dev",
		"buildNumber":  501,
	})
	rerunResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/runs/123/rerun", "application/json", bytes.NewReader(rerunBody))
	if err != nil {
		t.Fatalf("rerun: %v", err)
	}
	rerunResp.Body.Close()
	if rerunResp.StatusCode != http.StatusOK {
		t.Fatalf("rerun status = %d", rerunResp.StatusCode)
	}
	mu.Lock()
	if triggeredJob == "1-restapi-deploy-to-dev" {
		rebuiltNum = 501
	}
	mu.Unlock()
	if rebuiltNum != 501 {
		t.Fatalf("expected rebuild of #501 to trigger Jenkins")
	}

	cancelResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/runs/123/cancel", "application/json", bytes.NewReader(rerunBody))
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	cancelResp.Body.Close()
	if cancelResp.StatusCode != http.StatusNoContent || stoppedNum != 501 {
		t.Fatalf("cancel status=%d stoppedNum=%d", cancelResp.StatusCode, stoppedNum)
	}

	// 7. Jenkins failure degrades gracefully via repo.JenkinsError
	mu.Lock()
	failJenkins = true
	mu.Unlock()
	degResp, err := http.Get(ts.URL + "/api/agents/" + agent.ID + "/deployments?refresh=1")
	if err != nil {
		t.Fatalf("GET degraded deployments: %v", err)
	}
	var degraded []model.RepoDeployments
	_ = json.NewDecoder(degResp.Body).Decode(&degraded)
	degResp.Body.Close()
	if degResp.StatusCode != http.StatusOK || len(degraded) != 1 || degraded[0].JenkinsError == "" {
		t.Fatalf("expected non-fatal jenkinsError, got status=%d list=%+v", degResp.StatusCode, degraded)
	}

	// 9. Reject tampered buildJobPath that does not match server config
	tamperedBody, _ := json.Marshal(model.DispatchDeploymentInput{
		Repo:         "acme/restapi",
		Provider:     "jenkins",
		Mode:         "workflow",
		WorkflowPath: "1-restapi-deploy-to-dev",
		BuildJobPath: "evil-unmapped-job",
		Environment:  "dev",
		Ref:          "JUNO-3455",
	})
	mu.Lock()
	triggeredJob = ""
	mu.Unlock()
	tampResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/dispatch", "application/json", bytes.NewReader(tamperedBody))
	if err != nil {
		t.Fatalf("tampered buildJobPath dispatch: %v", err)
	}
	tampResp.Body.Close()
	mu.Lock()
	gotTriggeredTamper := triggeredJob
	mu.Unlock()
	if tampResp.StatusCode != http.StatusBadRequest || gotTriggeredTamper != "" {
		t.Fatalf("expected 400 and no trigger for tampered buildJobPath; got status=%d triggered=%q", tampResp.StatusCode, gotTriggeredTamper)
	}

	// 8. build_only triggers ONLY BuildJobPath (does not trigger deploy job)
	mu.Lock()
	failJenkins = false
	triggeredJob = ""
	mu.Unlock()
	cfg2Body, _ := json.Marshal(map[string]any{
		"secretId": sec.ID,
		"repoJobs": map[string]any{
			"acme/restapi": []map[string]any{
				{
					"environment":  "dev",
					"jobPath":      "1-restapi-deploy-to-dev",
					"buildJobPath": "restapi-feature-artifact",
				},
			},
		},
	})
	putReq2, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/jenkins/config", bytes.NewReader(cfg2Body))
	putResp2, err := http.DefaultClient.Do(putReq2)
	if err != nil {
		t.Fatalf("PUT config2: %v", err)
	}
	putResp2.Body.Close()

	buildOnlyBody, _ := json.Marshal(model.DispatchDeploymentInput{
		Repo:            "acme/restapi",
		Provider:        "jenkins",
		Mode:            "workflow",
		WorkflowPath:    "1-restapi-deploy-to-dev",
		BuildJobPath:    "restapi-feature-artifact",
		JenkinsStrategy: "build_only",
		Environment:     "dev",
		Ref:             "JUNO-3455",
	})
	boResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/dispatch", "application/json", bytes.NewReader(buildOnlyBody))
	if err != nil {
		t.Fatalf("build_only dispatch: %v", err)
	}
	var boRun model.DeploymentRun
	_ = json.NewDecoder(boResp.Body).Decode(&boRun)
	boResp.Body.Close()
	mu.Lock()
	gotTriggered2 := triggeredJob
	mu.Unlock()
	if boResp.StatusCode != http.StatusOK || gotTriggered2 != "restapi-feature-artifact" || boRun.ChainStage != "" {
		t.Fatalf("expected build_only to trigger artifact only, got status=%d triggered=%q run=%+v", boResp.StatusCode, gotTriggered2, boRun)
	}
}

func TestJenkinsClientCachingAndSecretRotation(t *testing.T) {
	srv, _ := newTestServer(t, "")
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer ts.Close()
	srv.jenkinsHTTPClient = ts.Client()

	sec, err := srv.vault.Create(model.UpsertSecretInput{
		Key:      "JENKINS_CACHE_TEST",
		Env:      "ci",
		URL:      ts.URL,
		Username: "nikhil",
		Value:    "token_v1",
	})
	if err != nil {
		t.Fatalf("Create secret: %v", err)
	}

	c1, _, err := srv.jenkinsClientForSecrets(sec.ID, "")
	if err != nil {
		t.Fatalf("first jenkinsClientForSecrets: %v", err)
	}
	c2, _, err := srv.jenkinsClientForSecrets(sec.ID, "")
	if err != nil {
		t.Fatalf("second jenkinsClientForSecrets: %v", err)
	}
	if c1 != c2 {
		t.Fatalf("expected identical secret to reuse cached *jenkins.Client")
	}

	// Rotating the secret value must invalidate the cache and build a new client.
	newVal := "token_v2"
	if _, err := srv.vault.Update(sec.ID, model.UpdateSecretInput{Value: &newVal}); err != nil {
		t.Fatalf("Update secret: %v", err)
	}
	c3, _, err := srv.jenkinsClientForSecrets(sec.ID, "")
	if err != nil {
		t.Fatalf("third jenkinsClientForSecrets: %v", err)
	}
	if c3 == c1 {
		t.Fatalf("expected rotated secret value to produce a fresh *jenkins.Client")
	}
}
