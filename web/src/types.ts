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
  cwd: string;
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

interface PRThread {
  id: string;
  author: string;
  filePath: string;
  lineNumber: number;
  body: string;
  codeSnippet: string;
  resolved: boolean;
  createdAt: string;
}

export interface PullRequest {
  targetId: string;
  targetName: string;
  targetBranch?: string;
  number: number;
  title: string;
  url: string;
  state: 'open' | 'draft' | 'merged';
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

export interface AgentPlan {
  id: string;
  agentId: string;
  title: string;
  summary: string;
  version: number;
  status: PlanStatus;
  questions: string[];
  risks: string[];
  steps: PlanStep[];
  updatedAt: string;
}

export interface SettledPlanDecision {
  id: string;
  question: string;
  answer: string;
  version: number;
}
