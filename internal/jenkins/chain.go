package jenkins

import (
	"context"
	"fmt"
	"maps"
	"path"
	"strings"
	"sync"
	"time"

	"harbor/internal/model"
)

const (
	defaultChainTimeout = 30 * time.Minute
	defaultPollInterval = 4 * time.Second
	finishedKeepTTL     = 30 * time.Second
)

// ChainStartRequest describes a 2-stage Build -> Auto-Deploy run.
type ChainStartRequest struct {
	AgentID       string
	Repo          string
	Mapping       model.JenkinsJobMapping
	Ref           string
	ExtraInputs   map[string]string
	Client        *Client
	Redact        func(string) string
	OnStateChange func(agentID string)
}

type chainEntry struct {
	agentID      string
	repo         string
	mapping      model.JenkinsJobMapping
	client       *Client
	redact       func(string) string
	cancel       context.CancelFunc
	run          model.DeploymentRun
	activeJob    string
	activeBuild  int64
	finishedAt   time.Time
}

// ChainManager orchestrates 2-stage Jenkins builds (artifact build -> downstream deploy).
type ChainManager struct {
	mu           sync.Mutex
	entries      map[int64]*chainEntry
	pollInterval time.Duration
	chainTimeout time.Duration
}

// NewChainManager creates a ChainManager with default polling intervals.
func NewChainManager() *ChainManager {
	return &ChainManager{
		entries:      make(map[int64]*chainEntry),
		pollInterval: defaultPollInterval,
		chainTimeout: defaultChainTimeout,
	}
}

// SetTimingsForTest overrides polling interval and safety timeout for deterministic tests.
func (m *ChainManager) SetTimingsForTest(pollInterval, chainTimeout time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if pollInterval > 0 {
		m.pollInterval = pollInterval
	}
	if chainTimeout > 0 {
		m.chainTimeout = chainTimeout
	}
}

// Start triggers the upstream artifact build and launches background monitoring to auto-trigger the deploy job.
func (m *ChainManager) Start(ctx context.Context, req ChainStartRequest) (model.DeploymentRun, error) {
	if req.Client == nil {
		return model.DeploymentRun{}, fmt.Errorf("jenkins client is required")
	}
	if strings.TrimSpace(req.Mapping.BuildJobPath) == "" || strings.TrimSpace(req.Mapping.JobPath) == "" {
		return model.DeploymentRun{}, fmt.Errorf("both buildJobPath and deploy jobPath are required")
	}

	buildParams, err := req.Client.InjectBranchParam(ctx, req.Mapping.BuildJobPath, req.Ref, req.ExtraInputs)
	if err != nil {
		return model.DeploymentRun{}, err
	}
	queueURL, err := req.Client.TriggerBuild(ctx, req.Mapping.BuildJobPath, buildParams)
	if err != nil {
		return model.DeploymentRun{}, err
	}

	runID := StableID(fmt.Sprintf("chain:%s:%s:%d", req.AgentID, req.Mapping.JobPath, time.Now().UnixNano()))
	displayName := path.Base(strings.TrimRight(req.Mapping.JobPath, "/"))
	upstreamJobName := path.Base(strings.TrimRight(req.Mapping.BuildJobPath, "/"))
	initialRun := model.DeploymentRun{
		ID:              runID,
		Provider:        "jenkins",
		ChainStage:      "building_artifact",
		UpstreamJobName: upstreamJobName,
		Name:            displayName,
		WorkflowPath:    req.Mapping.JobPath,
		Environment:     req.Mapping.Environment,
		Ref:             req.Ref,
		Status:          model.DeploymentStateInProgress,
		CreatedAt:       "just now",
		URL:             req.Client.JobURL(req.Mapping.BuildJobPath),
	}

	m.mu.Lock()
	pollInt := m.pollInterval
	timeout := m.chainTimeout
	bgCtx, cancel := context.WithTimeout(context.Background(), timeout)
	entry := &chainEntry{
		agentID:   req.AgentID,
		repo:      req.Repo,
		mapping:   req.Mapping,
		client:    req.Client,
		redact:    req.Redact,
		cancel:    cancel,
		run:       initialRun,
		activeJob: req.Mapping.BuildJobPath,
	}
	m.entries[runID] = entry
	m.mu.Unlock()

	extraClone := maps.Clone(req.ExtraInputs)
	go m.runChain(bgCtx, entry, queueURL, extraClone, pollInt, req.OnStateChange)
	return initialRun, nil
}

func (m *ChainManager) waitQueueAndBuild(
	ctx context.Context,
	entry *chainEntry,
	jobPath string,
	queueURL string,
	pollInt time.Duration,
	onUpdate func(BuildInfo),
) (BuildInfo, bool, error) {
	var buildNum int64
	if strings.TrimSpace(queueURL) != "" {
		for buildNum == 0 {
			num, _, cancelled, err := entry.client.PollQueueItem(ctx, queueURL)
			if cancelled {
				return BuildInfo{}, true, nil
			}
			if err == nil && num > 0 {
				buildNum = num
				break
			}
			select {
			case <-ctx.Done():
				return BuildInfo{}, false, ctx.Err()
			case <-time.After(pollInt):
			}
		}
	}

	// Fallback if queue Location was omitted by controller
	if buildNum == 0 {
		detail, err := entry.client.fetchJobDetail(ctx, jobPath)
		if err != nil {
			return BuildInfo{}, false, err
		}
		if len(detail.Builds) == 0 {
			return BuildInfo{}, false, fmt.Errorf("no build started for %s", jobPath)
		}
		buildNum = detail.Builds[0].Number
	}

	m.mu.Lock()
	entry.activeJob = jobPath
	entry.activeBuild = buildNum
	m.mu.Unlock()

	for {
		info, err := entry.client.GetBuildInfo(ctx, jobPath, buildNum)
		if err == nil {
			onUpdate(info)
			if !info.Building && info.Result != "" {
				return info, info.State == model.DeploymentStateCancelled, nil
			}
		}
		select {
		case <-ctx.Done():
			return BuildInfo{}, false, ctx.Err()
		case <-time.After(pollInt):
		}
	}
}

func (m *ChainManager) finishEntry(entry *chainEntry, status model.DeploymentState, summary string, logSnippet string, onChange func(string)) {
	m.mu.Lock()
	entry.run.Status = status
	if summary != "" {
		entry.run.FailedSummary = summary
	}
	if logSnippet != "" {
		entry.run.FailedLogSnippet = logSnippet
	}
	entry.finishedAt = time.Now()
	m.mu.Unlock()
	if onChange != nil {
		onChange(entry.agentID)
	}
}

func (m *ChainManager) runChain(
	ctx context.Context,
	entry *chainEntry,
	buildQueueURL string,
	extraInputs map[string]string,
	pollInt time.Duration,
	onChange func(string),
) {
	defer entry.cancel()

	// Stage 1: Wait for upstream artifact build.
	artInfo, cancelled, err := m.waitQueueAndBuild(ctx, entry, entry.mapping.BuildJobPath, buildQueueURL, pollInt, func(info BuildInfo) {
		upURL := strings.TrimSpace(info.URL)
		if upURL == "" && info.Number > 0 {
			upURL = fmt.Sprintf("%s%d/", entry.client.JobURL(entry.mapping.BuildJobPath), info.Number)
		}
		m.mu.Lock()
		entry.run.UpstreamBuildNumber = info.Number
		if upURL != "" {
			entry.run.UpstreamBuildURL = upURL
			entry.run.URL = upURL
		}
		if info.SHA != "" {
			entry.run.SHA = info.SHA
		}
		if info.Actor != "" {
			entry.run.Actor = info.Actor
		}
		m.mu.Unlock()
	})
	if err != nil {
		if ctx.Err() != nil {
			m.finishEntry(entry, model.DeploymentStateCancelled, "Auto-chain cancelled", "", onChange)
		} else {
			m.finishEntry(entry, model.DeploymentStateFailure, err.Error(), "", onChange)
		}
		return
	}
	if cancelled || artInfo.State == model.DeploymentStateCancelled {
		m.finishEntry(entry, model.DeploymentStateCancelled, "Artifact build cancelled before deploy", "", onChange)
		return
	}
	if artInfo.State != model.DeploymentStateSuccess {
		var snippet string
		if tail, tErr := entry.client.FetchConsoleTail(ctx, entry.mapping.BuildJobPath, artInfo.Number, 150); tErr == nil && tail != "" {
			if entry.redact != nil {
				tail = entry.redact(tail)
			}
			snippet = tail
		}
		m.finishEntry(entry, model.DeploymentStateFailure, fmt.Sprintf("Artifact build #%d %s — skipped deploy", artInfo.Number, strings.ToLower(artInfo.Result)), snippet, onChange)
		return
	}

	// Stage 2: Build deploy parameters from artifact and trigger deploy job.
	deployParams, err := entry.client.BuildDeployParams(ctx, entry.mapping.JobPath, &artInfo, entry.run.Ref, extraInputs)
	if err != nil {
		m.finishEntry(entry, model.DeploymentStateFailure, err.Error(), "", onChange)
		return
	}
	deployQueueURL, err := entry.client.TriggerBuild(ctx, entry.mapping.JobPath, deployParams)
	if err != nil {
		m.finishEntry(entry, model.DeploymentStateFailure, err.Error(), "", onChange)
		return
	}

	artURL := strings.TrimSpace(artInfo.URL)
	if artURL == "" && artInfo.Number > 0 {
		artURL = fmt.Sprintf("%s%d/", entry.client.JobURL(entry.mapping.BuildJobPath), artInfo.Number)
	}
	m.mu.Lock()
	entry.run.ChainStage = "deploying"
	entry.run.UpstreamBuildNumber = artInfo.Number
	if artURL != "" {
		entry.run.UpstreamBuildURL = artURL
	}
	entry.run.URL = entry.client.JobURL(entry.mapping.JobPath)
	m.mu.Unlock()
	if onChange != nil {
		onChange(entry.agentID)
	}

	deployInfo, deployCancelled, err := m.waitQueueAndBuild(ctx, entry, entry.mapping.JobPath, deployQueueURL, pollInt, func(info BuildInfo) {
		m.mu.Lock()
		entry.run.BuildNumber = info.Number
		if info.URL != "" {
			entry.run.URL = info.URL
		}
		m.mu.Unlock()
	})
	if err != nil {
		if ctx.Err() != nil {
			m.finishEntry(entry, model.DeploymentStateCancelled, "Deploy cancelled", "", onChange)
		} else {
			m.finishEntry(entry, model.DeploymentStateFailure, err.Error(), "", onChange)
		}
		return
	}
	if deployCancelled || deployInfo.State == model.DeploymentStateCancelled {
		m.finishEntry(entry, model.DeploymentStateCancelled, "Deploy cancelled", "", onChange)
		return
	}
	if deployInfo.State != model.DeploymentStateSuccess {
		var snippet string
		if tail, tErr := entry.client.FetchConsoleTail(ctx, entry.mapping.JobPath, deployInfo.Number, 150); tErr == nil && tail != "" {
			if entry.redact != nil {
				tail = entry.redact(tail)
			}
			snippet = tail
		}
		m.finishEntry(entry, model.DeploymentStateFailure, fmt.Sprintf("Deploy #%d %s", deployInfo.Number, strings.ToLower(deployInfo.Result)), snippet, onChange)
		return
	}

	m.mu.Lock()
	entry.run.ChainStage = "chained_complete"
	entry.run.BuildNumber = deployInfo.Number
	entry.run.Duration = deployInfo.Duration
	if deployInfo.URL != "" {
		entry.run.URL = deployInfo.URL
	}
	m.mu.Unlock()
	m.finishEntry(entry, model.DeploymentStateSuccess, "", "", onChange)
}

// Cancel aborts a running 2-stage chain owned by agentID and stops whichever Jenkins build is active.
func (m *ChainManager) Cancel(ctx context.Context, agentID string, runID int64) bool {
	m.mu.Lock()
	entry, ok := m.entries[runID]
	if !ok || entry.agentID != agentID {
		m.mu.Unlock()
		return false
	}
	client := entry.client
	job := entry.activeJob
	buildNum := entry.activeBuild
	cancel := entry.cancel
	entry.run.Status = model.DeploymentStateCancelled
	entry.finishedAt = time.Now()
	m.mu.Unlock()

	cancel()
	if client != nil && job != "" && buildNum > 0 {
		_ = client.StopBuild(ctx, job, buildNum)
	}
	return true
}

// ActiveRuns returns active and recently completed chained runs for an agent and repository.
func (m *ChainManager) ActiveRuns(agentID, repo string) []model.DeploymentRun {
	now := time.Now()
	m.mu.Lock()
	defer m.mu.Unlock()

	var out []model.DeploymentRun
	for id, entry := range m.entries {
		if !entry.finishedAt.IsZero() && now.Sub(entry.finishedAt) > finishedKeepTTL {
			delete(m.entries, id)
			continue
		}
		if entry.agentID == agentID && strings.EqualFold(entry.repo, repo) {
			out = append(out, entry.run)
		}
	}
	return out
}
