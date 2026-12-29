import type { Agent, AgentPlan, FeedbackItem, PlanNote, ReviewIssue } from '../types';

export function safeExternalUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function parseAgentTimestampMs(raw?: string): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const ts = Date.parse(trimmed);
  return Number.isNaN(ts) ? 0 : ts;
}

export function agentRecencyMs(
  agent: Pick<Agent, 'lastUsedAt' | 'updatedAt'>,
): number {
  return (
    parseAgentTimestampMs(agent.lastUsedAt) ||
    parseAgentTimestampMs(agent.updatedAt)
  );
}

export function formatAbsoluteTime(iso?: string): string | undefined {
  const ts = parseAgentTimestampMs(iso);
  if (ts <= 0) return undefined;
  return new Date(ts).toLocaleString();
}

export function formatRelativeTime(iso?: string, nowMs = Date.now()): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function computeContentHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export function formatDisplayPath(
  rawPath: string,
  targets: { name: string; path: string }[],
): string {
  const clean = rawPath.replace(/\\/g, '/').trim().replace(/^\.\//, '');
  if (!clean.startsWith('/')) {
    return clean;
  }
  const normalizedNoTrail = (p: string) =>
    p.replace(/\\/g, '/').trim().replace(/\/+$/, '');
  for (const tgt of targets) {
    const base = normalizedNoTrail(tgt.path);
    if (!base) continue;
    if (clean === base) return tgt.name || clean;
    if (clean.startsWith(`${base}/`)) {
      const rel = clean.slice(base.length + 1);
      return targets.length > 1 && tgt.name ? `${tgt.name}/${rel}` : rel;
    }
  }
  const workspaceMatch = clean.match(
    /^\/(?:home|Users)\/[^/]+\/(?:dev|src|code|work|projects|tmp)\/([^/]+\/.+)$/,
  );
  if (workspaceMatch?.[1]) {
    return workspaceMatch[1];
  }
  return clean;
}

export function isFileInPlan(
  file: { targetName: string; path: string },
  plan: AgentPlan | null,
): boolean {
  if (!plan) return true;
  const planFiles: string[] = [];
  for (const step of plan.steps) {
    for (const ref of step.files ?? []) {
      const clean = ref.filePath
        .replace(/\\/g, '/')
        .trim()
        .replace(/^\.\//, '');
      if (clean) {
        planFiles.push(clean);
        if (ref.targetName.trim()) {
          planFiles.push(`${ref.targetName.trim()}/${clean}`);
        }
      }
    }
  }
  if (planFiles.length === 0) return true;

  const filePath = file.path.replace(/\\/g, '/').trim().replace(/^\.\//, '');
  const fullWithTarget = file.targetName ? `${file.targetName}/${filePath}` : filePath;
  return planFiles.some((pf) => {
    const absSuffixMatch = pf.match(
      /^\/(?:home|Users)\/[^/]+\/[^/]+\/[^/]+\/(.+)$/,
    );
    const candidate = absSuffixMatch?.[1] ?? pf;
    return (
      candidate === filePath ||
      candidate === fullWithTarget ||
      candidate.endsWith(`/${filePath}`) ||
      filePath.endsWith(`/${candidate}`) ||
      fullWithTarget.endsWith(`/${candidate}`)
    );
  });
}

export function issuesToFeedbackItems(
  issues: ReviewIssue[],
  instructionsById?: Record<string, string>,
): FeedbackItem[] {
  return issues.map((issue) => {
    const note = instructionsById?.[issue.id]?.trim();
    const baseBody = `[${issue.severity.toUpperCase()}] ${issue.title} — ${issue.detail}`;
    return {
      source: 'local_diff',
      targetId: issue.targetId,
      targetName: issue.targetName,
      filePath: issue.filePath,
      lineNumber: issue.lineNumber,
      codeSnippet: issue.suggestion,
      body: note ? `${baseBody}\nUser instruction: ${note}` : baseBody,
    };
  });
}

export function buildIssuesFixPrompt(
  issues: ReviewIssue[],
  instructionsById?: Record<string, string>,
): string {
  if (issues.length === 0) return '';
  const body = formatFeedbackPrompt(
    issuesToFeedbackItems(issues, instructionsById),
  );
  return `${body}\n\nAfter addressing or resolving these findings, call mcp__harbor__harbor_update_issue to mark fixed items as "fixed" and deferred/ignored/accepted items as "dismissed".`;
}

export function slugify(value: string, fallback = ''): string {
  const slug = value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

export function fileBaseName(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

export function isTypingContext(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.isContentEditable
  ) {
    return true;
  }
  return Boolean(target.closest('.xterm'));
}

export function formatFeedbackPrompt(items: FeedbackItem[]): string {
  const header =
    items[0]?.source === 'pr_review'
      ? 'Please address these GitHub PR review comments:'
      : 'Please address these review notes on your current changes:';

  const body = items
    .map((item, idx) => {
      const who = item.author ? ` (from @${item.author})` : '';
      const scope = `[${item.targetName}]`;
      if (!item.filePath) {
        return [`${idx + 1}. ${scope} PR comment${who}`, `   Note: ${item.body}`].join('\n');
      }
      if (item.lineNumber !== undefined) {
        const lines = [
          `${idx + 1}. ${scope} \`${item.filePath}:${item.lineNumber}\`${who}`,
        ];
        if (item.codeSnippet) {
          lines.push(`   Code: \`${item.codeSnippet.trim()}\``);
        }
        lines.push(`   Note: ${item.body}`);
        return lines.join('\n');
      }
      return [
        `${idx + 1}. ${scope} \`${item.filePath}\` (change review)${who}`,
        `   Note: ${item.body}`,
      ].join('\n');
    })
    .join('\n\n');

  return `${header}\n\n${body}`;
}

export function formatPlanFollowupPrompt(
  plan: AgentPlan,
  notes: PlanNote[],
): string {
  const lines = [
    `Review feedback on Plan v${plan.version} ("${plan.title}"). Update via mcp__harbor__harbor_submit_plan (v${plan.version + 1}):`,
  ];
  for (const note of notes) {
    if (note.questionIndex !== undefined) {
      const ctx = note.targetLabel
        ? `: "${note.targetLabel.slice(0, 80)}"`
        : '';
      lines.push(
        `- [ANSWER] (Question #${note.questionIndex + 1}${ctx}): ${note.body}`,
      );
      continue;
    }
    if (note.riskIndex !== undefined) {
      const ctx = note.targetLabel
        ? `: "${note.targetLabel.slice(0, 80)}"`
        : '';
      lines.push(
        `- [RISK] (Risk #${note.riskIndex + 1}${ctx}): ${note.body}`,
      );
      continue;
    }
    const tag = note.kind === 'question' ? 'QUESTION' : 'SUGGESTION';
    const scope = note.stepTitle ? `Step "${note.stepTitle}"` : 'Overall plan';
    lines.push(`- [${tag}] (${scope}): ${note.body}`);
  }
  lines.push(
    `Verify affected code paths first before publishing v${plan.version + 1}; put any remaining or newly uncovered edge cases/uncertainties into harbor_submit_plan \`questions\` instead of assuming or dumping them in chat.`,
  );
  return lines.join('\n');
}
