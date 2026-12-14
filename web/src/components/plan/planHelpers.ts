import { formatDisplayPath } from '../../lib/format';
import type { AgentPlan, PlanNoteKind, PlanStatus } from '../../types';

export type ActiveComposer =
  | { scope: 'question'; index: number; text: string }
  | {
      scope: 'step';
      stepId: string;
      stepTitle: string;
      kind: PlanNoteKind;
      text: string;
    }
  | { scope: 'risk'; index: number; text: string };

export interface StepEditDraft {
  stepId: string;
  title: string;
  detail: string;
}

export const STATUS_LABEL: Record<PlanStatus, string> = {
  draft: 'Draft',
  approved: 'Approved',
  executing: 'Executing',
  completed: 'Completed',
};

export interface SplitFileRef {
  repo: string;
  relPath: string;
  displayPath: string;
  rawTargetName: string;
  rawFilePath: string;
  lineNumber?: number;
}

export function normalizeQuestion(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function splitFileRef(
  ref: { targetName: string; filePath: string; lineNumber?: number },
  targets: { name: string; path: string }[],
  targetNames: Set<string>,
): SplitFileRef {
  const display = formatDisplayPath(ref.filePath, targets);
  const cleanPath = ref.filePath.replace(/\\/g, '/').trim().replace(/^\.\//, '');
  const explicitTarget = ref.targetName.trim();
  if (explicitTarget) {
    const rel = cleanPath.startsWith('/') ? display : cleanPath;
    return {
      repo: explicitTarget,
      relPath: rel,
      displayPath: targets.length > 1 ? `${explicitTarget}/${rel}` : rel,
      rawTargetName: explicitTarget,
      rawFilePath: ref.filePath,
      lineNumber: ref.lineNumber,
    };
  }
  const slashIdx = display.indexOf('/');
  if (slashIdx > 0) {
    const first = display.slice(0, slashIdx);
    const rest = display.slice(slashIdx + 1);
    if (rest && (targetNames.has(first) || first.includes('-'))) {
      return {
        repo: first,
        relPath: rest,
        displayPath: display,
        rawTargetName: '',
        rawFilePath: ref.filePath,
        lineNumber: ref.lineNumber,
      };
    }
  }
  return {
    repo: '',
    relPath: display,
    displayPath: display,
    rawTargetName: '',
    rawFilePath: ref.filePath,
    lineNumber: ref.lineNumber,
  };
}

export function countPlanFiles(
  plan: AgentPlan,
  targets: { name: string; path: string }[],
  targetNames: Set<string>,
): number {
  const allFiles = new Set<string>();
  for (const step of plan.steps) {
    for (const ref of step.files ?? []) {
      const split = splitFileRef(ref, targets, targetNames);
      allFiles.add(`${split.repo}:${split.relPath}`);
    }
  }
  return allFiles.size;
}

export function splitRiskLead(risk: string): { lead: string; body: string } {
  const idx = risk.indexOf(':');
  if (idx > 0 && idx <= 60) {
    const after = risk.slice(idx + 1);
    if (!after.startsWith('//')) {
      return {
        lead: risk.slice(0, idx).trim(),
        body: after.trim(),
      };
    }
  }
  return { lead: '', body: risk };
}
