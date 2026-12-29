import type {
  Agent,
  AgentPlan,
  DeploymentRun,
  DiffFile,
  DirBrowseResponse,
  JenkinsConfig,
  JenkinsDiscoverResult,
  JenkinsJobSummary,
  JenkinsTestResult,
  PullRequest,
  RepoDeployments,
  ReviewIssue,
  SecretApprovalRequest,
  SecretAuditEntry,
  SecretEntry,
  TestCase,
} from '../../types';
import { apiUrl, jsonRequest } from './config';
import { httpConnectorsApi } from './connectorsApi';
import type {
  AgentFileMatch,
  HarborAPI,
  UploadedAttachment,
  VersionInfo,
} from './types';

export const httpApi: HarborAPI = {
  ...httpConnectorsApi,
  getVersion() {
    return jsonRequest<VersionInfo>(apiUrl('/api/version'));
  },
  listAgents() {
    return jsonRequest<Agent[]>(apiUrl('/api/agents'));
  },

  createAgent(input) {
    return jsonRequest<Agent>(apiUrl('/api/agents'), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  browseDirs(path) {
    const query = path ? `?path=${encodeURIComponent(path)}` : '';
    return jsonRequest<DirBrowseResponse>(apiUrl(`/api/fs/dirs${query}`));
  },

  renameAgent(id, name) {
    return jsonRequest<Agent>(apiUrl(`/api/agents/${encodeURIComponent(id)}`), {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
  },

  setAgentParent(id, parentId) {
    return jsonRequest<Agent>(apiUrl(`/api/agents/${encodeURIComponent(id)}`), {
      method: 'PATCH',
      body: JSON.stringify({ parentId: parentId ?? '' }),
    });
  },

  archiveAgent(id) {
    return jsonRequest<Agent>(
      apiUrl(`/api/agents/${encodeURIComponent(id)}/archive`),
      { method: 'POST' },
    );
  },

  restoreAgent(id) {
    return jsonRequest<Agent>(
      apiUrl(`/api/agents/${encodeURIComponent(id)}/restore`),
      { method: 'POST' },
    );
  },

  touchAgent(id) {
    return jsonRequest<Agent>(
      apiUrl(`/api/agents/${encodeURIComponent(id)}/touch`),
      { method: 'POST' },
    );
  },

  deleteAgent(id) {
    return jsonRequest<void>(apiUrl(`/api/agents/${encodeURIComponent(id)}`), {
      method: 'DELETE',
    });
  },

  removeTarget(agentId, targetId) {
    return jsonRequest<void>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/targets/${encodeURIComponent(targetId)}`,
      ),
      { method: 'DELETE' },
    );
  },

  restartAgent(id, opts) {
    const params = new URLSearchParams();
    if (opts?.fresh) params.set('fresh', '1');
    if (opts?.handoff) params.set('handoff', '1');
    const qs = params.toString();
    return jsonRequest<Agent>(
      apiUrl(`/api/agents/${encodeURIComponent(id)}/restart${qs ? `?${qs}` : ''}`),
      {
        method: 'POST',
      },
    );
  },

  discardDiffFile(agentId, targetId, filePath) {
    return jsonRequest<void>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/diff/discard`),
      {
        method: 'POST',
        body: JSON.stringify({ targetId, filePath }),
      },
    );
  },

  getDiff(agentId, mode) {
    return jsonRequest<DiffFile[]>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/diff?mode=${encodeURIComponent(mode)}`,
      ),
    );
  },

  getSingleFileDiff(agentId, targetId, path, mode) {
    const qs = new URLSearchParams({
      targetId,
      path,
      mode,
    });
    return jsonRequest<DiffFile>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/diff/file?${qs.toString()}`,
      ),
    );
  },

  getPlan(agentId) {
    return jsonRequest<AgentPlan | null>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/plan`),
    );
  },

  getPlanHistory(agentId) {
    return jsonRequest<AgentPlan[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/plan/history`),
    );
  },

  submitPlan(agentId, plan, opts) {
    const qs = opts?.syncSteps ? '?syncSteps=1' : '';
    return jsonRequest<AgentPlan>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/plan${qs}`),
      {
        method: 'POST',
        body: JSON.stringify(plan),
      },
    );
  },

  updatePlanStep(agentId, stepId, status) {
    return jsonRequest<AgentPlan>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/plan/steps/${encodeURIComponent(stepId)}`,
      ),
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  },

  sendPlanFeedback(agentId, prompt) {
    return jsonRequest<{ injected?: boolean }>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/plan/feedback`),
      {
        method: 'POST',
        body: JSON.stringify({ prompt }),
      },
    );
  },

  getPRs(agentId, opts) {
    const qs = opts?.refresh ? '?refresh=1' : '';
    return jsonRequest<PullRequest[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/prs${qs}`),
    );
  },

  getIssues(agentId) {
    return jsonRequest<ReviewIssue[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/issues`),
    );
  },

  updateIssueStatus(agentId, issueId, status) {
    return jsonRequest<void>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/issues/${encodeURIComponent(issueId)}`,
      ),
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  },

  getTests(agentId) {
    return jsonRequest<TestCase[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/tests`),
    );
  },

  upsertTests(agentId, input) {
    return jsonRequest<TestCase[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/tests`),
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  updateTest(agentId, testId, patch) {
    return jsonRequest<TestCase[]>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/tests/${encodeURIComponent(testId)}`,
      ),
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },

  deleteTest(agentId, testId) {
    return jsonRequest<TestCase[]>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/tests/${encodeURIComponent(testId)}`,
      ),
      {
        method: 'DELETE',
      },
    );
  },

  postIssueGitHubComment(agentId, issueId, payload) {
    return jsonRequest<{
      issue: ReviewIssue;
      commentId: number;
      commentUrl: string;
    }>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/issues/${encodeURIComponent(issueId)}/github-comment`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  postIssuesGitHubReview(agentId, payload) {
    return jsonRequest<{
      reviewId: number;
      reviewUrl: string;
      state: string;
      count: number;
      issues: ReviewIssue[];
    }>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/issues/github-review`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  sendFeedback(agentId, items, prompt) {
    return jsonRequest<{ formattedPrompt: string; injected?: boolean }>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/feedback`),
      {
        method: 'POST',
        body: JSON.stringify({ items, prompt }),
      },
    );
  },

  sendPrompt(agentId, prompt, opts) {
    return jsonRequest<{ injected?: boolean }>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/prompt`),
      {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          ...(opts?.submit !== undefined ? { submit: opts.submit } : {}),
        }),
      },
    );
  },

  uploadAttachment(agentId, file) {
    const fd = new FormData();
    fd.append('file', file);
    return jsonRequest<UploadedAttachment>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/attachments`),
      {
        method: 'POST',
        body: fd,
      },
    );
  },

  searchAgentFiles(agentId, query) {
    return jsonRequest<AgentFileMatch[]>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/files?q=${encodeURIComponent(query)}`,
      ),
    );
  },

  getDeployments(agentId, opts) {
    const qs = opts?.refresh ? '?refresh=1' : '';
    return jsonRequest<RepoDeployments[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/deployments${qs}`),
    );
  },

  dispatchDeployment(agentId, input) {
    return jsonRequest<DeploymentRun>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/deployments/dispatch`),
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  reviewDeploymentApproval(agentId, payload) {
    return jsonRequest<void>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/deployments/approvals`),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  rerunDeploymentRun(agentId, payload) {
    return jsonRequest<DeploymentRun>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/deployments/runs/${encodeURIComponent(String(payload.runId))}/rerun`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  cancelDeploymentRun(agentId, payload) {
    return jsonRequest<void>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/deployments/runs/${encodeURIComponent(String(payload.runId))}/cancel`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  sendDeploymentFailureToAgent(agentId, payload) {
    return jsonRequest<{ injected?: boolean }>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/deployments/runs/${encodeURIComponent(String(payload.runId))}/send-logs`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  listSecrets() {
    return jsonRequest<{
      secrets: SecretEntry[];
      keyBackend?: string;
      locked?: boolean;
      passphraseProtected?: boolean;
    }>(apiUrl('/api/secrets'));
  },

  unlockSecrets(passphrase) {
    return jsonRequest(apiUrl('/api/secrets/unlock'), {
      method: 'POST',
      body: JSON.stringify({ passphrase }),
    });
  },

  lockSecrets() {
    return jsonRequest(apiUrl('/api/secrets/lock'), {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  setSecretsPassphrase(newPassphrase, currentPassphrase) {
    return jsonRequest(apiUrl('/api/secrets/passphrase'), {
      method: 'POST',
      body: JSON.stringify({
        newPassphrase,
        currentPassphrase: currentPassphrase ?? '',
      }),
    });
  },

  removeSecretsPassphrase(currentPassphrase) {
    return jsonRequest(apiUrl('/api/secrets/passphrase/remove'), {
      method: 'POST',
      body: JSON.stringify({ currentPassphrase }),
    });
  },

  listSecretApprovals() {
    return jsonRequest<{ approvals: SecretApprovalRequest[] }>(
      apiUrl('/api/secrets/approvals'),
    ).then((res) => res.approvals ?? []);
  },

  listSecretAudit() {
    return jsonRequest<{ entries: SecretAuditEntry[] }>(
      apiUrl('/api/secrets/audit'),
    ).then((res) => res.entries ?? []);
  },

  resolveSecretApproval(id, decision) {
    return jsonRequest<void>(
      apiUrl(`/api/secrets/approvals/${encodeURIComponent(id)}`),
      {
        method: 'POST',
        body: JSON.stringify({ decision }),
      },
    );
  },

  createSecret(input) {
    return jsonRequest<SecretEntry>(apiUrl('/api/secrets'), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateSecret(id, patch) {
    return jsonRequest<SecretEntry>(
      apiUrl(`/api/secrets/${encodeURIComponent(id)}`),
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },

  deleteSecret(id) {
    return jsonRequest<void>(apiUrl(`/api/secrets/${encodeURIComponent(id)}`), {
      method: 'DELETE',
    });
  },

  revealSecret(id) {
    return jsonRequest<{ value: string }>(
      apiUrl(`/api/secrets/${encodeURIComponent(id)}/reveal`),
    ).then((res) => res.value);
  },

  getJenkinsConfig() {
    return jsonRequest<JenkinsConfig>(apiUrl('/api/jenkins/config'));
  },

  saveJenkinsConfig(input) {
    return jsonRequest<JenkinsConfig>(apiUrl('/api/jenkins/config'), {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },

  testJenkinsConnection(secretId, proxySecretId) {
    return jsonRequest<JenkinsTestResult>(apiUrl('/api/jenkins/test'), {
      method: 'POST',
      body: JSON.stringify({
        secretId,
        ...(proxySecretId ? { proxySecretId } : {}),
      }),
    });
  },

  listJenkinsJobs(secretId, proxySecretId) {
    const params = new URLSearchParams();
    if (secretId) params.set('secretId', secretId);
    if (proxySecretId) params.set('proxySecretId', proxySecretId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return jsonRequest<JenkinsJobSummary[]>(apiUrl(`/api/jenkins/jobs${qs}`));
  },

  discoverJenkinsMappings(secretId, repos, proxySecretId) {
    return jsonRequest<JenkinsDiscoverResult>(apiUrl('/api/jenkins/discover'), {
      method: 'POST',
      body: JSON.stringify({
        secretId,
        repos,
        ...(proxySecretId ? { proxySecretId } : {}),
      }),
    });
  },
};

