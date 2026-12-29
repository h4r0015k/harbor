import type { ConnectorsAPI } from './connectorsApi';
import type {
  Agent,
  AgentPlan,
  CreateAgentInput,
  DeployProvider,
  DeploymentRun,
  DiffFile,
  DiffMode,
  DirBrowseResponse,
  DispatchDeploymentInput,
  FeedbackItem,
  JenkinsConfig,
  JenkinsDiscoverResult,
  JenkinsJobMapping,
  JenkinsJobSummary,
  JenkinsTestResult,
  PlanStep,
  PullRequest,
  RepoDeployments,
  ReviewIssue,
  SecretApprovalRequest,
  SecretAuditEntry,
  SecretEntry,
  TestCase,
  TestStatus,
  UpsertSecretInput,
  UpsertTestsInput,
} from '../../types';

export interface UploadedAttachment {
  path: string;
  name: string;
  size: number;
  mimeType: string;
}

export interface AgentFileMatch {
  path: string;
  fullPath: string;
  targetName: string;
}

export interface VersionInfo {
  version: string;
  commit?: string;
  buildDate?: string;
}

/**
 * HarborAPI is the narrow contract between the SolidJS UI and the Go daemon.
 */
export interface HarborAPI extends ConnectorsAPI {
  getVersion(): Promise<VersionInfo>;
  listAgents(): Promise<Agent[]>;
  createAgent(input: CreateAgentInput): Promise<Agent>;
  browseDirs(path?: string): Promise<DirBrowseResponse>;
  renameAgent(id: string, name: string): Promise<Agent>;
  setAgentParent(id: string, parentId: string | null): Promise<Agent>;
  archiveAgent(id: string): Promise<Agent>;
  restoreAgent(id: string): Promise<Agent>;
  touchAgent(id: string): Promise<Agent>;
  deleteAgent(id: string): Promise<void>;
  removeTarget(agentId: string, targetId: string): Promise<void>;
  restartAgent(
    id: string,
    opts?: { fresh?: boolean; handoff?: boolean },
  ): Promise<Agent>;
  discardDiffFile(
    agentId: string,
    targetId: string,
    filePath: string,
  ): Promise<void>;
  getDiff(agentId: string, mode: DiffMode): Promise<DiffFile[]>;
  getSingleFileDiff(
    agentId: string,
    targetId: string,
    path: string,
    mode: DiffMode,
  ): Promise<DiffFile>;
  getPlan(agentId: string): Promise<AgentPlan | null>;
  getPlanHistory(agentId: string): Promise<AgentPlan[]>;
  submitPlan(
    agentId: string,
    plan: AgentPlan,
    opts?: { syncSteps?: boolean },
  ): Promise<AgentPlan>;
  updatePlanStep(
    agentId: string,
    stepId: string,
    status: PlanStep['status'],
  ): Promise<AgentPlan>;
  sendPlanFeedback(
    agentId: string,
    prompt: string,
  ): Promise<{ injected?: boolean }>;
  getPRs(agentId: string, opts?: { refresh?: boolean }): Promise<PullRequest[]>;
  getIssues(agentId: string): Promise<ReviewIssue[]>;
  updateIssueStatus(
    agentId: string,
    issueId: string,
    status: 'open' | 'fixed' | 'dismissed',
  ): Promise<void>;
  getTests(agentId: string): Promise<TestCase[]>;
  upsertTests(agentId: string, input: UpsertTestsInput): Promise<TestCase[]>;
  updateTest(
    agentId: string,
    testId: string,
    patch: { status: TestStatus; evidence?: string },
  ): Promise<TestCase[]>;
  deleteTest(agentId: string, testId: string): Promise<TestCase[]>;
  postIssueGitHubComment(
    agentId: string,
    issueId: string,
    payload: {
      body: string;
      path?: string;
      line?: number;
      startLine?: number;
      side?: 'RIGHT' | 'LEFT';
      fallbackGeneral?: boolean;
    },
  ): Promise<{ issue: ReviewIssue; commentId: number; commentUrl: string }>;
  postIssuesGitHubReview(
    agentId: string,
    payload: {
      issueIds: string[];
      event: 'PENDING' | 'COMMENT';
      body?: string;
      commentBodies?: Record<string, string>;
    },
  ): Promise<{
    reviewId: number;
    reviewUrl: string;
    state: string;
    count: number;
    issues: ReviewIssue[];
  }>;
  sendFeedback(
    agentId: string,
    items: FeedbackItem[],
    prompt?: string,
  ): Promise<{ formattedPrompt: string; injected?: boolean }>;
  sendPrompt(
    agentId: string,
    prompt: string,
    opts?: { submit?: boolean },
  ): Promise<{ injected?: boolean }>;
  uploadAttachment(agentId: string, file: File): Promise<UploadedAttachment>;
  searchAgentFiles(agentId: string, query: string): Promise<AgentFileMatch[]>;
  getDeployments(
    agentId: string,
    opts?: { refresh?: boolean },
  ): Promise<RepoDeployments[]>;
  dispatchDeployment(
    agentId: string,
    input: DispatchDeploymentInput,
  ): Promise<DeploymentRun>;
  reviewDeploymentApproval(
    agentId: string,
    payload: {
      repo: string;
      runId: number;
      environmentId: number;
      state: 'approved' | 'rejected';
      comment?: string;
    },
  ): Promise<void>;
  rerunDeploymentRun(
    agentId: string,
    payload: {
      repo: string;
      runId: number;
      failedOnly?: boolean;
      provider?: DeployProvider;
      workflowPath?: string;
      buildNumber?: number;
    },
  ): Promise<DeploymentRun>;
  cancelDeploymentRun(
    agentId: string,
    payload: {
      repo: string;
      runId: number;
      provider?: DeployProvider;
      workflowPath?: string;
      buildNumber?: number;
    },
  ): Promise<void>;
  sendDeploymentFailureToAgent(
    agentId: string,
    payload: {
      repo: string;
      runId: number;
      prompt: string;
      provider?: DeployProvider;
      workflowPath?: string;
      buildNumber?: number;
    },
  ): Promise<{ injected?: boolean }>;
  getJenkinsConfig(): Promise<JenkinsConfig>;
  saveJenkinsConfig(input: {
    secretId: string;
    proxySecretId?: string;
    repoJobs: Record<string, JenkinsJobMapping[]>;
  }): Promise<JenkinsConfig>;
  testJenkinsConnection(
    secretId: string,
    proxySecretId?: string,
  ): Promise<JenkinsTestResult>;
  listJenkinsJobs(
    secretId?: string,
    proxySecretId?: string,
  ): Promise<JenkinsJobSummary[]>;
  discoverJenkinsMappings(
    secretId: string,
    repos: string[],
    proxySecretId?: string,
  ): Promise<JenkinsDiscoverResult>;
  listSecrets(): Promise<{
    secrets: SecretEntry[];
    keyBackend?: string;
    locked?: boolean;
    passphraseProtected?: boolean;
  }>;
  unlockSecrets(passphrase: string): Promise<{
    unlocked: boolean;
    keyBackend?: string;
    locked?: boolean;
    passphraseProtected?: boolean;
  }>;
  lockSecrets(): Promise<{
    locked: boolean;
    keyBackend?: string;
    passphraseProtected?: boolean;
  }>;
  setSecretsPassphrase(
    newPassphrase: string,
    currentPassphrase?: string,
  ): Promise<{
    keyBackend?: string;
    locked?: boolean;
    passphraseProtected?: boolean;
  }>;
  removeSecretsPassphrase(currentPassphrase: string): Promise<{
    keyBackend?: string;
    locked?: boolean;
    passphraseProtected?: boolean;
  }>;
  listSecretApprovals(): Promise<SecretApprovalRequest[]>;
  listSecretAudit(): Promise<SecretAuditEntry[]>;
  resolveSecretApproval(
    id: string,
    decision: 'allow_once' | 'allow_session' | 'deny',
  ): Promise<void>;
  createSecret(input: UpsertSecretInput): Promise<SecretEntry>;
  updateSecret(
    id: string,
    patch: Partial<UpsertSecretInput>,
  ): Promise<SecretEntry>;
  deleteSecret(id: string): Promise<void>;
  revealSecret(id: string): Promise<string>;
}
