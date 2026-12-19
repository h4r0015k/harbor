import { produce } from 'solid-js/store';
import { announce } from './uiPrefs';
import {
  activeAgentId,
  activeDraftComments,
  activePRs,
  appendTerminalOutput,
  hasAgent,
  setAgentStatus,
  setJumpTarget,
  setReviewTab,
  setState,
  state,
  syncTargetStatsFromDiff,
} from './coreState';
import { api, isMockMode } from '../lib/api';
import { issuesToFeedbackItems } from '../lib/format';
import type { DraftComment, FeedbackItem, ReviewIssue } from '../types';

export function dismissIssue(agentId: string, issueId: string): void {
  setState(
    'issuesByAgent',
    agentId,
    (issue) => issue.id === issueId,
    produce((issue) => {
      issue.status = 'dismissed';
    }),
  );
  void api.updateIssueStatus(agentId, issueId, 'dismissed').catch(() => {});
}

export function reopenIssue(agentId: string, issueId: string): void {
  setState(
    'issuesByAgent',
    agentId,
    (issue) => issue.id === issueId,
    produce((issue) => {
      issue.status = 'open';
      issue.resolution = undefined;
    }),
  );
  void api
    .updateIssueStatus(agentId, issueId, 'open')
    .then(() => announce('Issue reopened'))
    .catch(() => {});
}

export async function postIssueToGitHub(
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
): Promise<{ commentId: number; commentUrl: string }> {
  const res = await api.postIssueGitHubComment(agentId, issueId, payload);
  setState(
    'issuesByAgent',
    agentId,
    (issue) => issue.id === issueId,
    () => res.issue,
  );
  announce('Posted issue comment to GitHub PR');
  return { commentId: res.commentId, commentUrl: res.commentUrl };
}

export async function postIssuesReviewToGitHub(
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
}> {
  const res = await api.postIssuesGitHubReview(agentId, payload);
  setState('issuesByAgent', agentId, res.issues);
  announce(
    `Submitted ${res.count} issue comment${res.count === 1 ? '' : 's'} to GitHub PR`,
  );
  return {
    reviewId: res.reviewId,
    reviewUrl: res.reviewUrl,
    state: res.state,
    count: res.count,
  };
}

export function queueIssueAsComment(
  issue: ReviewIssue,
  instruction?: string,
): void {
  const alreadyQueued = state.draftComments.some(
    (c) =>
      c.agentId === issue.agentId &&
      c.targetId === issue.targetId &&
      c.filePath === issue.filePath &&
      c.lineNumber === issue.lineNumber &&
      c.body.includes(issue.title),
  );
  if (alreadyQueued) return;

  const baseBody = issue.suggestion
    ? `[${issue.severity.toUpperCase()} · ${issue.category}] ${issue.title}\n${issue.detail}\nSuggested fix: ${issue.suggestion}`
    : `[${issue.severity.toUpperCase()} · ${issue.category}] ${issue.title}\n${issue.detail}`;
  const extra = instruction?.trim();
  const body = extra ? `${baseBody}\nUser instruction: ${extra}` : baseBody;

  addDraftComment({
    agentId: issue.agentId,
    targetId: issue.targetId,
    targetName: issue.targetName,
    filePath: issue.filePath,
    lineNumber: issue.lineNumber,
    side: 'new',
    codeSnippet: issue.suggestion,
    body,
  });
}

export async function fixIssuesNow(
  agentId: string,
  issueIds: string[],
  promptOverride?: string,
): Promise<void> {
  const issues = (state.issuesByAgent[agentId] ?? []).filter(
    (i) => issueIds.includes(i.id) && i.status === 'open',
  );
  if (issues.length === 0) return;

  const items = issuesToFeedbackItems(issues);
  await dispatchFeedbackToAgent(agentId, items, issues, promptOverride);
}

export function jumpToDiffLocation(
  targetId: string,
  filePath: string,
  lineNumber?: number,
): void {
  setReviewTab('local');
  setJumpTarget({ targetId, filePath, lineNumber });
}

export function addDraftComment(params: {
  agentId: string;
  targetId: string;
  targetName: string;
  filePath: string;
  lineNumber?: number;
  side?: 'new' | 'old';
  codeSnippet?: string;
  body: string;
}): void {
  const comment: DraftComment = {
    id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    agentId: params.agentId,
    targetId: params.targetId,
    targetName: params.targetName,
    filePath: params.filePath,
    lineNumber: params.lineNumber,
    side: params.side,
    codeSnippet: params.codeSnippet,
    body: params.body.trim(),
    createdAt: 'just now',
  };
  setState('draftComments', (prev) => [...prev, comment]);
}

export function removeDraftComment(id: string): void {
  setState('draftComments', (prev) => prev.filter((c) => c.id !== id));
}

export function clearActiveDraftComments(): void {
  const id = activeAgentId();
  if (!id) return;
  setState('draftComments', (prev) => prev.filter((c) => c.agentId !== id));
}

function commentToFeedbackItem(c: DraftComment): FeedbackItem {
  return {
    source: 'local_diff',
    targetId: c.targetId,
    targetName: c.targetName,
    filePath: c.filePath,
    lineNumber: c.lineNumber,
    codeSnippet: c.codeSnippet,
    body: c.body,
  };
}

async function applyAllFixesToAgentDiffs(
  agentId: string,
  items: FeedbackItem[],
  explicitIssues?: ReviewIssue[],
): Promise<void> {
  const agentDiffs = state.diffsByAgent[agentId];
  if (!agentDiffs) return;

  const { applyFeedbackToDiff, applyMockFixToDiff } = await import(
    '../lib/mockData'
  );
  if (!hasAgent(agentId)) return;

  const issuesToFix = new Set<string>(
    (explicitIssues ?? []).map((i) => i.id),
  );
  const agentIssues = state.issuesByAgent[agentId] ?? [];

  // Also match open issues whose line/title matches queued comments
  for (const item of items) {
    for (const iss of agentIssues) {
      if (
        iss.status === 'open' &&
        iss.targetId === item.targetId &&
        iss.filePath === item.filePath &&
        (item.lineNumber === iss.lineNumber || item.body.includes(iss.title))
      ) {
        issuesToFix.add(iss.id);
      }
    }
  }

  let nextWorking = agentDiffs.working ?? [];
  let nextBranch = agentDiffs.branch ?? [];

  for (const iss of agentIssues) {
    if (issuesToFix.has(iss.id)) {
      nextWorking = applyMockFixToDiff(nextWorking, iss);
      nextBranch = applyMockFixToDiff(nextBranch, iss);
    }
  }

  if (issuesToFix.size === 0) {
    for (const item of items) {
      nextWorking = applyFeedbackToDiff(nextWorking, item);
      nextBranch = applyFeedbackToDiff(nextBranch, item);
    }
  }

  setState('diffsByAgent', agentId, {
    working: nextWorking,
    branch: nextBranch,
  });

  if (issuesToFix.size > 0) {
    setState(
      'issuesByAgent',
      agentId,
      (iss) => issuesToFix.has(iss.id),
      produce((iss) => {
        iss.status = 'fixed';
      }),
    );
    for (const issueId of issuesToFix) {
      void api.updateIssueStatus(agentId, issueId, 'fixed').catch(() => {});
    }
  }

  syncTargetStatsFromDiff(agentId);
  setState('lastDiffUpdateByAgent', agentId, 'Diff updated just now');
}

async function dispatchFeedbackToAgent(
  agentId: string,
  items: FeedbackItem[],
  explicitIssues?: ReviewIssue[],
  promptOverride?: string,
): Promise<void> {
  if (items.length === 0) return;

  const { formattedPrompt, injected } = await api.sendFeedback(
    agentId,
    items,
    promptOverride,
  );
  if (!hasAgent(agentId)) return;

  if (!isMockMode()) {
    if (!injected) {
      announce('Unable to deliver review feedback to terminal');
      return;
    }
    setAgentStatus(
      agentId,
      'working',
      `Addressing ${items.length} review point${items.length > 1 ? 's' : ''}`,
    );
    announce(`Sent ${items.length} review point${items.length > 1 ? 's' : ''} to Claude`);
    return;
  }

  setAgentStatus(
    agentId,
    'working',
    `Addressing ${items.length} review point${items.length > 1 ? 's' : ''}`,
  );

  const terminalFormatted = formattedPrompt.replace(/\n/g, '\r\n');

  appendTerminalOutput(
    agentId,
    `\r\n\x1b[34m❯ [harbor review]\x1b[0m\r\n${terminalFormatted}\r\n\r\n\x1b[32m✻ Applying changes across ${items.length} point${items.length > 1 ? 's' : ''}...\x1b[0m\r\n`,
  );

  setTimeout(() => {
    void (async () => {
      if (!hasAgent(agentId)) return;
      await applyAllFixesToAgentDiffs(agentId, items, explicitIssues);
      if (!hasAgent(agentId)) return;
      appendTerminalOutput(
        agentId,
        `\x1b[32m✓ Applied ${items.length} update${items.length > 1 ? 's' : ''}. Diff refreshed in Review sidepane.\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
      );
      setAgentStatus(agentId, 'idle', 'Changes updated · ready to review');
      announce(`Applied ${items.length} review update${items.length > 1 ? 's' : ''} and refreshed diff`);
    })();
  }, 1100);
}

export async function sendDraftCommentsToAgent(): Promise<void> {
  const id = activeAgentId();
  if (!id) return;

  const comments = activeDraftComments();
  if (comments.length === 0) return;

  const items = comments.map(commentToFeedbackItem);
  clearActiveDraftComments();
  await dispatchFeedbackToAgent(id, items);
}

export async function sendImmediateFeedback(
  agentId: string,
  item: FeedbackItem,
): Promise<void> {
  await dispatchFeedbackToAgent(agentId, [item]);
}

export async function sendPRThreadsToAgent(
  threadIds: string[],
  notesByThreadId?: Record<string, string>,
): Promise<void> {
  const id = activeAgentId();
  const prs = activePRs();
  if (!id || prs.length === 0 || threadIds.length === 0) return;

  const items: FeedbackItem[] = [];
  for (const pr of prs) {
    for (const thread of pr.threads) {
      if (threadIds.includes(thread.id)) {
        const note = notesByThreadId?.[thread.id]?.trim();
        items.push({
          source: 'pr_review',
          targetId: pr.targetId,
          targetName: pr.targetName,
          filePath: thread.filePath,
          lineNumber: thread.lineNumber > 0 ? thread.lineNumber : undefined,
          codeSnippet: thread.codeSnippet,
          body: note
            ? `${thread.body}\n\n[User instruction]: ${note}`
            : thread.body,
          author: thread.author,
        });
      }
    }
  }

  if (items.length === 0) return;
  await dispatchFeedbackToAgent(id, items);
}
