import type { AgentPlan, FeedbackItem, PlanNote } from '../types';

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
  return lines.join('\n');
}
