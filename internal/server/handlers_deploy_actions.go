package server

import (
	"context"
	"fmt"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"harbor/internal/events"
	"harbor/internal/jenkins"
	"harbor/internal/model"
	"harbor/internal/store"
)

func (s *Server) resolveAllowedJenkinsJob(repo, requestedPath string) (model.JenkinsJobMapping, string, bool) {
	mapping, allowed := s.jenkinsCfg.FindJobForRepo(repo, requestedPath)
	if !allowed {
		return model.JenkinsJobMapping{}, "", false
	}
	target := strings.Trim(strings.TrimSpace(requestedPath), "/")
	if mapping.BuildJobPath != "" && strings.EqualFold(mapping.BuildJobPath, target) {
		return mapping, mapping.BuildJobPath, true
	}
	return mapping, mapping.JobPath, true
}

func (s *Server) handleDispatchDeployment(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	var in model.DispatchDeploymentInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	in.Repo = strings.TrimSpace(in.Repo)
	in.Ref = strings.TrimSpace(in.Ref)
	in.Provider = strings.ToLower(strings.TrimSpace(in.Provider))
	in.Mode = strings.TrimSpace(in.Mode)
	in.WorkflowPath = strings.TrimSpace(in.WorkflowPath)
	in.BuildJobPath = strings.TrimSpace(in.BuildJobPath)
	in.JenkinsStrategy = strings.TrimSpace(in.JenkinsStrategy)
	in.Environment = strings.TrimSpace(in.Environment)

	isExistingArtifactDeploy := in.Provider == "jenkins" && in.JenkinsStrategy == "deploy_artifact" && in.ArtifactBuildNumber > 0
	if in.Repo == "" || (!isExistingArtifactDeploy && in.Ref == "") {
		writeError(w, http.StatusBadRequest, "repo and ref are required")
		return
	}
	if in.Mode == "" {
		in.Mode = "workflow"
	}
	if in.Mode != "workflow" && in.Mode != "deployment" {
		writeError(w, http.StatusBadRequest, "mode must be workflow or deployment")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	if in.Provider == "jenkins" {
		if in.WorkflowPath == "" {
			writeError(w, http.StatusBadRequest, "workflowPath is required for Jenkins deployment")
			return
		}
		mapping, allowed := s.jenkinsCfg.FindJobForRepo(matchedRepo.Repo, in.WorkflowPath)
		if !allowed {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("Jenkins job %q is not mapped for repository %q", in.WorkflowPath, matchedRepo.Repo))
			return
		}
		if in.BuildJobPath != "" && !strings.EqualFold(strings.Trim(in.BuildJobPath, "/"), mapping.BuildJobPath) {
			writeError(w, http.StatusBadRequest, "buildJobPath does not match mapped Jenkins job")
			return
		}
		client, _, err := s.activeJenkinsClient()
		if err != nil {
			writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
			return
		}

		// Step 1 only (non-auto-chain): trigger upstream artifact build without deploying
		if mapping.BuildJobPath != "" && in.JenkinsStrategy == "build_only" {
			buildParams, err := client.InjectBranchParam(ctx, mapping.BuildJobPath, in.Ref, in.Inputs)
			if err != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
				return
			}
			if _, err := client.TriggerBuild(ctx, mapping.BuildJobPath, buildParams); err != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
				return
			}
			s.invalidateDeployCache(id)
			s.store.RecordActivity(store.ActivityDeployTriggered, id)
			writeJSON(w, http.StatusOK, model.DeploymentRun{
				ID:           jenkins.StableID(fmt.Sprintf("%s:build:%d", mapping.BuildJobPath, time.Now().UnixNano())),
				Provider:     "jenkins",
				Name:         path.Base(mapping.BuildJobPath),
				WorkflowPath: mapping.BuildJobPath,
				Ref:          in.Ref,
				Status:       model.DeploymentStateQueued,
				CreatedAt:    "just now",
				URL:          client.JobURL(mapping.BuildJobPath),
			})
			return
		}

		// Two-stage auto-chain: Build Artifact -> Auto-Deploy
		if mapping.BuildJobPath != "" && in.JenkinsStrategy != "deploy_artifact" {
			run, err := s.jenkinsChains.Start(ctx, jenkins.ChainStartRequest{
				AgentID:     id,
				Repo:        matchedRepo.Repo,
				Mapping:     mapping,
				Ref:         in.Ref,
				ExtraInputs: in.Inputs,
				Client:      client,
				Redact:      s.vault.Redact,
				OnStateChange: func(agentID string) {
					s.invalidateDeployCache(agentID)
				},
			})
			if err != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
				return
			}
			s.invalidateDeployCache(id)
			s.store.RecordActivity(store.ActivityDeployTriggered, id)
			writeJSON(w, http.StatusOK, run)
			return
		}

		// Two-stage existing artifact deploy OR single-stage Jenkins build
		var artPtr *jenkins.BuildInfo
		var upstreamNum int64
		if mapping.BuildJobPath != "" && in.JenkinsStrategy == "deploy_artifact" {
			if in.ArtifactBuildNumber <= 0 {
				writeError(w, http.StatusBadRequest, "artifactBuildNumber must be positive")
				return
			}
			artInfo, err := client.GetBuildInfo(ctx, mapping.BuildJobPath, in.ArtifactBuildNumber)
			if err != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
				return
			}
			artPtr = &artInfo
			upstreamNum = artInfo.Number
			if in.Ref == "" {
				in.Ref = artInfo.Ref
			}
		}

		params, err := client.BuildDeployParams(ctx, mapping.JobPath, artPtr, in.Ref, in.Inputs)
		if err != nil {
			writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
			return
		}
		if _, err := client.TriggerBuild(ctx, mapping.JobPath, params); err != nil {
			writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
			return
		}
		s.invalidateDeployCache(id)
		s.store.RecordActivity(store.ActivityDeployTriggered, id)
		var stage, upstreamJobName, upstreamBuildURL string
		if upstreamNum > 0 {
			stage = "deploying"
			upstreamJobName = path.Base(strings.TrimRight(mapping.BuildJobPath, "/"))
			if artPtr != nil && artPtr.URL != "" {
				upstreamBuildURL = artPtr.URL
			} else {
				upstreamBuildURL = fmt.Sprintf("%s%d/", client.JobURL(mapping.BuildJobPath), upstreamNum)
			}
		}
		writeJSON(w, http.StatusOK, model.DeploymentRun{
			ID:                  jenkins.StableID(fmt.Sprintf("%s:dispatch:%d", mapping.JobPath, time.Now().UnixNano())),
			Provider:            "jenkins",
			ChainStage:          stage,
			UpstreamBuildNumber: upstreamNum,
			UpstreamJobName:     upstreamJobName,
			UpstreamBuildURL:    upstreamBuildURL,
			Name:                path.Base(mapping.JobPath),
			WorkflowPath:        mapping.JobPath,
			Environment:         mapping.Environment,
			Ref:                 in.Ref,
			Status:              model.DeploymentStateQueued,
			CreatedAt:           "just now",
			URL:                 client.JobURL(mapping.JobPath),
		})
		return
	}

	if in.Mode == "deployment" {
		if in.Environment == "" {
			writeError(w, http.StatusBadRequest, "environment is required for deployment mode")
			return
		}
		run, err := s.deployAPI.CreateGitHubDeployment(ctx, matchedRepo.Repo, in.Ref, in.Environment, in.Description)
		if err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		s.invalidateDeployCache(id)
		s.store.RecordActivity(store.ActivityDeployTriggered, id)
		writeJSON(w, http.StatusOK, run)
		return
	}

	if in.WorkflowPath == "" {
		writeError(w, http.StatusBadRequest, "workflowPath is required for workflow dispatch")
		return
	}
	if err := s.deployAPI.DispatchWorkflow(ctx, matchedRepo.Repo, in.WorkflowPath, in.Ref, in.Inputs); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.invalidateDeployCache(id)
	s.store.RecordActivity(store.ActivityDeployTriggered, id)

	envName := in.Environment
	if envName == "" && in.Inputs != nil {
		envName = strings.TrimSpace(in.Inputs["environment"])
	}
	writeJSON(w, http.StatusOK, model.DeploymentRun{
		ID:           time.Now().UnixMilli(),
		Name:         path.Base(in.WorkflowPath),
		WorkflowPath: in.WorkflowPath,
		Environment:  envName,
		Ref:          in.Ref,
		Status:       model.DeploymentStateQueued,
		CreatedAt:    "just now",
		URL:          fmt.Sprintf("https://github.com/%s/actions", matchedRepo.Repo),
	})
}

func (s *Server) handleReviewDeploymentApproval(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	var in struct {
		Repo          string `json:"repo"`
		RunID         int64  `json:"runId"`
		EnvironmentID int64  `json:"environmentId"`
		State         string `json:"state"`
		Comment       string `json:"comment,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.RunID <= 0 || in.EnvironmentID <= 0 {
		writeError(w, http.StatusBadRequest, "runId and environmentId must be positive")
		return
	}
	state := strings.ToLower(strings.TrimSpace(in.State))
	if state != "approved" && state != "rejected" {
		writeError(w, http.StatusBadRequest, "state must be approved or rejected")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	if err := s.deployAPI.ReviewPendingDeployment(ctx, matchedRepo.Repo, in.RunID, in.EnvironmentID, state, in.Comment); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.invalidateDeployCache(id)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRerunDeploymentRun(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	runID, err := strconv.ParseInt(r.PathValue("runId"), 10, 64)
	if err != nil || runID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid runId")
		return
	}

	var in struct {
		Repo         string `json:"repo"`
		FailedOnly   bool   `json:"failedOnly"`
		Provider     string `json:"provider,omitempty"`
		WorkflowPath string `json:"workflowPath,omitempty"`
		BuildNumber  int64  `json:"buildNumber,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	if strings.EqualFold(strings.TrimSpace(in.Provider), "jenkins") {
		if in.BuildNumber <= 0 {
			writeError(w, http.StatusBadRequest, "buildNumber must be positive for Jenkins rebuild")
			return
		}
		mapping, jobPath, allowed := s.resolveAllowedJenkinsJob(matchedRepo.Repo, in.WorkflowPath)
		if !allowed {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("Jenkins job %q is not mapped for repository %q", in.WorkflowPath, matchedRepo.Repo))
			return
		}
		client, _, err := s.activeJenkinsClient()
		if err != nil {
			writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
			return
		}
		if _, err := client.Rebuild(ctx, jobPath, in.BuildNumber); err != nil {
			writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
			return
		}
		s.invalidateDeployCache(id)
		writeJSON(w, http.StatusOK, model.DeploymentRun{
			ID:           runID,
			Provider:     "jenkins",
			BuildNumber:  in.BuildNumber,
			Name:         path.Base(jobPath),
			WorkflowPath: jobPath,
			Environment:  mapping.Environment,
			Status:       model.DeploymentStateQueued,
			CreatedAt:    "just now",
			URL:          client.JobURL(jobPath),
		})
		return
	}

	if err := s.deployAPI.RerunWorkflow(ctx, matchedRepo.Repo, runID, in.FailedOnly); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.invalidateDeployCache(id)
	writeJSON(w, http.StatusOK, model.DeploymentRun{
		ID:        runID,
		Name:      fmt.Sprintf("Run #%d", runID),
		Status:    model.DeploymentStateQueued,
		CreatedAt: "just now",
		URL:       fmt.Sprintf("https://github.com/%s/actions/runs/%d", matchedRepo.Repo, runID),
	})
}

func (s *Server) handleCancelDeploymentRun(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	runID, err := strconv.ParseInt(r.PathValue("runId"), 10, 64)
	if err != nil || runID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid runId")
		return
	}

	var in struct {
		Repo         string `json:"repo"`
		Provider     string `json:"provider,omitempty"`
		WorkflowPath string `json:"workflowPath,omitempty"`
		BuildNumber  int64  `json:"buildNumber,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	if strings.EqualFold(strings.TrimSpace(in.Provider), "jenkins") {
		if s.jenkinsChains != nil && s.jenkinsChains.Cancel(ctx, id, runID) {
			s.invalidateDeployCache(id)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		_, jobPath, allowed := s.resolveAllowedJenkinsJob(matchedRepo.Repo, in.WorkflowPath)
		if !allowed {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("Jenkins job %q is not mapped for repository %q", in.WorkflowPath, matchedRepo.Repo))
			return
		}
		if in.BuildNumber <= 0 {
			writeError(w, http.StatusBadRequest, "buildNumber must be positive to stop a Jenkins build")
			return
		}
		client, _, err := s.activeJenkinsClient()
		if err != nil {
			writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
			return
		}
		if err := client.StopBuild(ctx, jobPath, in.BuildNumber); err != nil {
			writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
			return
		}
		s.invalidateDeployCache(id)
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if err := s.deployAPI.CancelWorkflowRun(ctx, matchedRepo.Repo, runID); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.invalidateDeployCache(id)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleSendDeploymentFailureLogs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	runID, err := strconv.ParseInt(r.PathValue("runId"), 10, 64)
	if err != nil || runID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid runId")
		return
	}

	var in struct {
		Repo         string `json:"repo"`
		Prompt       string `json:"prompt"`
		Provider     string `json:"provider,omitempty"`
		WorkflowPath string `json:"workflowPath,omitempty"`
		BuildNumber  int64  `json:"buildNumber,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	displayNum := runID
	if in.BuildNumber > 0 {
		displayNum = in.BuildNumber
	}

	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		if strings.EqualFold(strings.TrimSpace(in.Provider), "jenkins") {
			if in.BuildNumber <= 0 {
				writeError(w, http.StatusBadRequest, "buildNumber must be positive to fetch Jenkins logs")
				return
			}
			_, jobPath, allowed := s.resolveAllowedJenkinsJob(matchedRepo.Repo, in.WorkflowPath)
			if !allowed {
				writeError(w, http.StatusBadRequest, fmt.Sprintf("Jenkins job %q is not mapped for repository %q", in.WorkflowPath, matchedRepo.Repo))
				return
			}
			client, _, err := s.activeJenkinsClient()
			if err != nil {
				writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
				return
			}
			logs, logErr := client.FetchConsoleTail(ctx, jobPath, in.BuildNumber, 150)
			if logErr != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(logErr.Error()))
				return
			}
			logs = s.vault.Redact(logs)
			if logs != "" {
				prompt = fmt.Sprintf("Investigate failed Jenkins build #%d for %s (%s):\n\nFailed log excerpt:\n%s\n\nLocate the root cause and fix it.", in.BuildNumber, matchedRepo.Repo, jobPath, logs)
			} else {
				prompt = fmt.Sprintf("Investigate failed Jenkins build #%d for %s (%s) and locate the root cause.", in.BuildNumber, matchedRepo.Repo, jobPath)
			}
		} else {
			logs, logErr := s.deployAPI.FetchRunFailedLogs(ctx, matchedRepo.Repo, runID)
			if logErr != nil {
				writeError(w, http.StatusBadGateway, logErr.Error())
				return
			}
			logs = s.vault.Redact(logs)
			if logs != "" {
				prompt = fmt.Sprintf("Investigate failed GitHub deployment run #%d for %s:\n\nFailed log excerpt:\n%s\n\nLocate the root cause and fix it.", runID, matchedRepo.Repo, logs)
			} else {
				prompt = fmt.Sprintf("Investigate failed GitHub deployment run #%d for %s and locate the root cause.", runID, matchedRepo.Repo)
			}
		}
	} else {
		prompt = s.vault.Redact(prompt)
	}

	injected := s.term.SubmitPrompt(id, prompt) == nil
	if injected {
		status := model.AgentStatusWorking
		detail := fmt.Sprintf("Investigating failed deploy #%d", displayNum)
		if updated, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
			Status:        &status,
			StatusDetail:  &detail,
			TouchLastUsed: true,
		}); err == nil {
			s.broker.Publish(events.Event{
				Type:    "agent.updated",
				AgentID: id,
				Payload: updated,
			})
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"injected": injected,
	})
}
