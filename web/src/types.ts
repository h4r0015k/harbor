export type AgentStatus =
  | 'starting'
  | 'working'
  | 'needs_attention'
  | 'idle'
  | 'exited';

export type PermissionMode = 'manual' | 'plan' | 'auto';
export type FontScale = 'compact' | 'default' | 'large';

export type TargetKind = 'worktree' | 'repo' | 'folder';

export interface WorkspaceTarget {
  id: string;
  name: string;
  path: string;
  kind: TargetKind;
  branch?: string;
  baseBranch?: string;
  additions: number;
  deletions: number;
  filesChanged: number;
  prNumber?: number;
}

export interface Agent {
  id: string;
  name: string;
  nameSource?: 'default' | 'auto' | 'manual';
  cwd: string;
  command?: string;
  model?: string;
  archived?: boolean;
  contextPercent?: number;
  contextTokens?: number;
  targets: WorkspaceTarget[];
  claudeSessionId?: string;
  permissionMode?: PermissionMode;
  status: AgentStatus;
  statusDetail?: string;
  updatedAt: string;
}

export type DiffMode = 'working' | 'branch';
export type DiffViewStyle = 'unified' | 'split';
export type ReviewSize = 'normal' | 'wide' | 'full';
type DiffLineType = 'context' | 'add' | 'del';
export type IssueSeverity = 'critical' | 'high' | 'medium' | 'low';
type IssueStatus = 'open' | 'fixed' | 'dismissed';

export interface ReviewIssue {
  id: string;
  agentId: string;
  targetId: string;
  targetName: string;
  filePath: string;
  lineNumber: number;
  endLine?: number;
  diffSide?: 'RIGHT' | 'LEFT';
  severity: IssueSeverity;
  category: 'bug' | 'security' | 'race' | 'edge-case' | 'perf' | 'quality' | string;
  title: string;
  detail: string;
  suggestion?: string;
  prComment?: string;
  prRepo?: string;
  prNumber?: number;
  prUrl?: string;
  commitSha?: string;
  githubCommentId?: number;
  githubCommentUrl?: string;
  status: IssueStatus;
  resolution?: string;
  createdAt: string;
}

export interface DiffLine {
  type: DiffLineType;
  oldLine?: number;
  newLine?: number;
  content: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffFile {
  targetId: string;
  targetName: string;
  targetBranch?: string;
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  binary?: boolean;
  generated?: boolean;
  tooLarge?: boolean;
  truncated?: boolean;
  omittedLines?: number;
  hunks: DiffHunk[];
}

export interface DraftComment {
  id: string;
  agentId: string;
  targetId: string;
  targetName: string;
  filePath: string;
  lineNumber?: number;
  side?: 'new' | 'old';
  codeSnippet?: string;
  body: string;
  createdAt: string;
}

export interface CICheck {
  name: string;
  status: 'pass' | 'fail' | 'pending';
  duration?: string;
}

export interface PRThreadReply {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  url?: string;
}

interface PRThread {
  id: string;
  kind?: 'inline' | 'comment' | 'review';
  reviewState?: string;
  author: string;
  filePath: string;
  lineNumber: number;
  body: string;
  codeSnippet: string;
  resolved: boolean;
  createdAt: string;
  url?: string;
  replies?: PRThreadReply[];
  replyCount?: number;
}

export interface PullRequest {
  targetId: string;
  targetName: string;
  targetBranch?: string;
  number: number;
  title: string;
  url: string;
  state: 'open' | 'draft' | 'merged';
  reviewDecision?: 'approved' | 'changes_requested' | 'review_required' | string;
  approvedBy?: string[];
  changesRequestedBy?: string[];
  checks: CICheck[];
  threads: PRThread[];
}

export interface CreateTargetInput {
  name: string;
  path: string;
  kind: TargetKind;
  branch?: string;
  baseBranch?: string;
}

export interface CreateAgentInput {
  name: string;
  cwd: string;
  command?: string;
  model?: string;
  targets: CreateTargetInput[];
  permissionMode?: PermissionMode;
  initialPrompt?: string;
}

export interface DirInfo {
  path: string;
  name: string;
  exists: boolean;
  isDir: boolean;
  isGitRepo: boolean;
  isWorktree: boolean;
  branch?: string;
  protectedBranch?: boolean;
}

export interface DirBrowseResponse {
  homeDir: string;
  current: DirInfo;
  browseDir: string;
  parent: string;
  entries: DirInfo[];
  recent: DirInfo[];
}

export interface FeedbackItem {
  source: 'local_diff' | 'pr_review';
  targetId: string;
  targetName: string;
  filePath: string;
  lineNumber?: number;
  codeSnippet?: string;
  body: string;
  author?: string;
}

export type PlanStatus = 'draft' | 'approved' | 'executing' | 'completed';
export type PlanNoteKind = 'suggestion' | 'question';

export interface PlanStep {
  id: string;
  title: string;
  detail: string;
  files?: {
    targetName: string;
    filePath: string;
    lineNumber?: number;
  }[];
  status: 'pending' | 'in_progress' | 'done' | 'skipped';
}

export interface PlanNote {
  id: string;
  agentId: string;
  stepId?: string;
  stepTitle?: string;
  questionIndex?: number;
  riskIndex?: number;
  targetLabel?: string;
  kind: PlanNoteKind;
  body: string;
  createdAt: string;
}

export interface PlanDecisionOption {
  question: string;
  options: string[];
  recommended?: string;
}

export interface PlanVerificationItem {
  id: string;
  label: string;
  command?: string;
  status: 'pending' | 'passed' | 'failed';
  note?: string;
}

export interface AgentPlan {
  id: string;
  agentId: string;
  title: string;
  summary: string;
  version: number;
  status: PlanStatus;
  questions: string[];
  decisionOptions?: PlanDecisionOption[];
  risks: string[];
  steps: PlanStep[];
  verification?: PlanVerificationItem[];
  updatedAt: string;
}

export interface SettledPlanDecision {
  id: string;
  question: string;
  answer: string;
  version: number;
}

export type DeployProvider = 'github' | 'jenkins';

export type DeploymentState =
  | 'active'
  | 'success'
  | 'in_progress'
  | 'queued'
  | 'waiting'
  | 'failure'
  | 'cancelled'
  | 'inactive';

export interface WorkflowInputSpec {
  name: string;
  description?: string;
  required?: boolean;
  type: 'string' | 'choice' | 'boolean';
  default?: string;
  options?: string[];
}

export interface JenkinsArtifactBuild {
  number: number;
  branch?: string;
  sha?: string;
  timestamp?: string;
  createdAt: string;
  url?: string;
}

export interface WorkflowOption {
  id: number;
  provider?: DeployProvider;
  environment?: string;
  pipelineName?: string;
  buildJobPath?: string;
  recentArtifacts?: JenkinsArtifactBuild[];
  name: string;
  path: string;
  defaultRef: string;
  inputs?: WorkflowInputSpec[];
}

export interface DeploymentEnvironment {
  id: number;
  provider?: DeployProvider;
  name: string;
  protected: boolean;
  state: DeploymentState;
  ref: string;
  sha: string;
  actor: string;
  updatedAt: string;
  url?: string;
  deploymentId?: number;
}

export interface PendingDeploymentApproval {
  id: string;
  runId: number;
  runName: string;
  workflowPath: string;
  environmentId: number;
  environmentName: string;
  ref: string;
  sha: string;
  actor: string;
  requestedAt: string;
  url: string;
}

export interface DeploymentRun {
  id: number;
  provider?: DeployProvider;
  buildNumber?: number;
  chainStage?: 'building_artifact' | 'deploying' | 'chained_complete';
  upstreamBuildNumber?: number;
  upstreamJobName?: string;
  upstreamBuildUrl?: string;
  name: string;
  workflowPath: string;
  environment?: string;
  ref: string;
  sha: string;
  status: DeploymentState;
  actor: string;
  createdAt: string;
  duration?: string;
  url: string;
  failedSummary?: string;
  failedLogSnippet?: string;
}

export interface RepoDeployments {
  targetId: string;
  targetName: string;
  repo: string;
  defaultBranch: string;
  currentBranch?: string;
  environments: DeploymentEnvironment[];
  workflows: WorkflowOption[];
  pendingApprovals: PendingDeploymentApproval[];
  runs: DeploymentRun[];
  jenkinsError?: string;
  updatedAt: string;
}

export interface DispatchDeploymentInput {
  targetId: string;
  repo: string;
  provider?: DeployProvider;
  mode: 'workflow' | 'deployment';
  workflowPath?: string;
  buildJobPath?: string;
  jenkinsStrategy?: 'build_and_deploy' | 'build_only' | 'deploy_artifact';
  artifactBuildNumber?: number;
  environment?: string;
  ref: string;
  inputs?: Record<string, string>;
  description?: string;
}

export interface JenkinsJobMapping {
  environment: string;
  jobPath: string;
  buildJobPath?: string;
  pipelineName?: string;
  protected?: boolean;
}

export interface JenkinsConfig {
  secretId: string;
  secretKey?: string;
  proxySecretId?: string;
  proxySecretKey?: string;
  serverUrl?: string;
  repoJobs: Record<string, JenkinsJobMapping[]>;
}

export interface JenkinsDiscoverResult {
  repoJobs: Record<string, JenkinsJobMapping[]>;
  matchedCount: number;
}

export interface JenkinsJobSummary {
  name: string;
  fullName: string;
  url: string;
}

export interface JenkinsTestResult {
  ok: boolean;
  url?: string;
  nodeName?: string;
  error?: string;
}

export type TestOwner = 'agent' | 'user';
export type TestStage = 'local' | 'post_deploy';
export type TestStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped';

export interface TestCase {
  id: string;
  title: string;
  owner: TestOwner;
  stage: TestStage;
  status: TestStatus;
  steps?: string[];
  expected?: string;
  command?: string;
  evidence?: string;
  filePath?: string;
  source?: string;
  updatedAt: string;
}

export interface UpsertTestsInput {
  replace?: boolean;
  tests: Array<{
    id?: string;
    title: string;
    owner?: TestOwner;
    stage?: TestStage;
    status?: TestStatus;
    steps?: string[];
    expected?: string;
    command?: string;
    evidence?: string;
    filePath?: string;
    source?: string;
  }>;
}

export interface GlobalPRSummary {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  headBranch: string;
  author: string;
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | '';
  approvals?: string[];
  checksState: 'passing' | 'failing' | 'pending' | 'none';
  unresolvedThreads: number;
  additions: number;
  deletions: number;
  updatedAt: string;
  createdAt?: string;
  mergedAt?: string;
  linkedAgentId?: string;
  linkedAgentName?: string;
}

export interface TodayStats {
  date: string;
  prsOpened: number;
  prsMerged: number;
  prsReviewed: number;
  plansApproved: number;
  testsPassed: number;
  commentsPosted: number;
  deploysTriggered: number;
  sessionsStarted: number;
}

export interface WorkspaceStats {
  activeSessions: number;
  workingSessions: number;
  needsAttention: number;
  idleSessions: number;
  archivedSessions: number;
  totalAdditions: number;
  totalDeletions: number;
  totalFilesChanged: number;
  pendingPlans: number;
  openIssues: number;
  pendingTests: number;
  pendingPostDeployTests: number;
}

export interface GlobalStats {
  viewerLogin: string;
  generatedAt: string;
  githubError?: string;
  today: TodayStats;
  workspace: WorkspaceStats;
  openPRs: GlobalPRSummary[];
  reviewRequested: GlobalPRSummary[];
  mergedToday: GlobalPRSummary[];
  reviewedToday: GlobalPRSummary[];
}

export interface SecretEntry {
  id: string;
  key: string;
  env: string;
  url?: string;
  username?: string;
  description?: string;
  allowMcp: boolean;
  requireApproval?: boolean;
  proxyOnly?: boolean;
  hasValue: boolean;
  updatedAt: string;
  lastUsedAt?: string;
  lastUsedBy?: string;
}

export interface UpsertSecretInput {
  key: string;
  value?: string;
  env: string;
  url?: string;
  username?: string;
  description?: string;
  allowMcp: boolean;
  requireApproval?: boolean;
  proxyOnly?: boolean;
}

export interface SecretApprovalRequest {
  id: string;
  agentId: string;
  agentName: string;
  tool: string;
  secretKeys: string[];
  command?: string;
  createdAt: string;
}

export interface SecretAccessNotice {
  id: string;
  key: string;
  env?: string;
  agentId?: string;
  agentName?: string;
  tool?: string;
  at: string;
}

export interface SecretAuditEntry {
  id: string;
  at: string;
  agentId?: string;
  agentName?: string;
  tool: string;
  keys: string[];
  outcome: 'allowed' | 'blocked' | 'denied';
  mode?: 'raw' | 'direct' | 'proxy' | 'script' | string;
  reason?: string;
}
