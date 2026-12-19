import type { DiffFile, ReviewIssue, SecretEntry, TestCase } from '../../types';

export interface SlashCommandItem {
  command: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommandItem[] = [
  { command: '/compact', description: 'Compact conversation context' },
  { command: '/clear', description: 'Clear conversation history' },
  { command: '/plan', description: 'Enter planning mode' },
  { command: '/review', description: 'Review current changes' },
  { command: '/cost', description: 'Show session token usage & cost' },
  { command: '/model', description: 'Switch active Claude model' },
  { command: '/context', description: 'Inspect current context window' },
  { command: '/resume', description: 'Resume a previous conversation' },
  { command: '/memory', description: 'Edit CLAUDE.md project memory' },
  { command: '/mcp', description: 'Inspect connected MCP servers' },
  { command: '/help', description: 'List available Claude commands' },
];

export interface ComposerTemplate {
  id: string;
  title: string;
  body: string;
  builtin?: boolean;
}

export const DEFAULT_COMPOSER_TEMPLATES: ComposerTemplate[] = [
  {
    id: 'tpl-review-diff',
    title: 'Review diff for bugs & edge cases',
    body: 'Review my current changes for real bugs, security loopholes, edge cases, and plan drift (skip style nits). Publish findings via mcp__harbor__harbor_raise_issues in plain, easy-to-understand English with concrete fixes. Do not repeat the review details in chat — reply only in 1-2 lines with counts pointing to the Issues tab.',
    builtin: true,
  },
  {
    id: 'tpl-fix-issues',
    title: 'Fix open Harbor review issues',
    body: 'Please address all remaining open Harbor review issues and call mcp__harbor__harbor_update_issue for each one as fixed or dismissed.',
    builtin: true,
  },
  {
    id: 'tpl-pr-summary',
    title: 'Write concise PR description',
    body: 'Summarize the changes on this branch into a concise PR description covering What changed, Why, and How it was verified.',
    builtin: true,
  },
  {
    id: 'tpl-verify-tests',
    title: 'Run tests & report results',
    body: 'Run the relevant test suites and build checks now, fix any failures, and report the exact results.',
    builtin: true,
  },
];

const HISTORY_STORAGE_KEY = 'harbor.composerHistory';
const TEMPLATES_STORAGE_KEY = 'harbor.composerTemplates';
const MAX_HISTORY_ITEMS = 40;

export function loadComposerHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, MAX_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

export function pushComposerHistory(prev: string[], entry: string): string[] {
  const clean = entry.replace(/[\r\n]+$/, '');
  if (!clean.trim()) return prev;
  const next = [clean, ...prev.filter((item) => item !== clean)].slice(0, MAX_HISTORY_ITEMS);
  try {
    window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function loadComposerTemplates(): ComposerTemplate[] {
  try {
    const raw = window.localStorage.getItem(TEMPLATES_STORAGE_KEY);
    if (!raw) return DEFAULT_COMPOSER_TEMPLATES;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_COMPOSER_TEMPLATES;
    const custom = parsed.filter(
      (t): t is ComposerTemplate =>
        Boolean(t) &&
        typeof t.id === 'string' &&
        typeof t.title === 'string' &&
        typeof t.body === 'string' &&
        !t.builtin,
    );
    return [...custom, ...DEFAULT_COMPOSER_TEMPLATES];
  } catch {
    return DEFAULT_COMPOSER_TEMPLATES;
  }
}

export function saveComposerTemplates(templates: ComposerTemplate[]): void {
  try {
    const custom = templates.filter((t) => !t.builtin);
    window.localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(custom));
  } catch {
    // Ignore storage errors
  }
}

export function formatChangedFilesContext(files: DiffFile[]): string {
  if (files.length === 0) return '';
  const shown = files.slice(0, 20);
  const lines = shown.map(
    (f) => `- ${f.targetName ? `[${f.targetName}] ` : ''}${f.path} (+${f.additions} -${f.deletions})`,
  );
  if (files.length > shown.length) {
    lines.push(`- …and ${files.length - shown.length} more file(s)`);
  }
  return `Changed files:\n${lines.join('\n')}`;
}

export function formatOpenIssuesContext(issues: ReviewIssue[]): string {
  const open = issues.filter((i) => i.status === 'open');
  if (open.length === 0) return '';
  const lines = open
    .slice(0, 15)
    .map(
      (i) =>
        `- [${i.severity.toUpperCase()}] ${i.title}${i.filePath ? ` (${i.filePath}${i.lineNumber ? `:${i.lineNumber}` : ''})` : ''}: ${i.detail}`,
    );
  return `Open review issues (${open.length}):\n${lines.join('\n')}`;
}

export function formatFailedTestsContext(tests: TestCase[]): string {
  const failed = tests.filter((t) => t.status === 'failed');
  if (failed.length === 0) return '';
  const lines = failed
    .slice(0, 15)
    .map(
      (t) =>
        `- ${t.title}${t.expected ? ` (expected: ${t.expected})` : ''}${t.evidence ? ` — ${t.evidence}` : ''}`,
    );
  return `Failed QA tests (${failed.length}):\n${lines.join('\n')}`;
}

export function formatSecretRefSnippet(sec: SecretEntry): string {
  const meta = [sec.env, sec.url, sec.username].filter(Boolean).join(' · ');
  if (sec.proxyOnly) {
    return `Use Harbor Vault secret ${sec.key}${meta ? ` (${meta})` : ''} via harbor_run_with_secrets (proxy/script-only — raw value is redacted)`;
  }
  return `Use Harbor Vault secret ${sec.key}${meta ? ` (${meta})` : ''} (prefer harbor_run_with_secrets for shell/curl, or harbor_get_secret for browser/non-shell)`;
}
