import type { AgentPlan, PlanStep } from '../types';

export type StepDiffKind = 'added' | 'updated' | 'unchanged';

export interface StepDiffEntry {
  kind: StepDiffKind;
  prevStep?: PlanStep;
  titleChanged?: boolean;
  detailChanged?: boolean;
  filesChanged?: boolean;
}

export interface PlanDiff {
  prevVersion: number;
  summaryChanged: boolean;
  prevSummary?: string;
  stepById: Record<string, StepDiffEntry>;
  removedSteps: PlanStep[];
  addedQuestions: Set<string>;
  removedQuestions: string[];
  addedRisks: Set<string>;
  removedRisks: string[];
  addedCount: number;
  updatedCount: number;
  removedCount: number;
  hasChanges: boolean;
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function filesSignature(files: PlanStep['files']): string {
  if (!files || files.length === 0) return '';
  return files
    .map((f) => `${f.targetName}:${f.filePath}:${f.lineNumber ?? ''}`)
    .join('|');
}

export function computePlanDiff(
  current: AgentPlan,
  previous: AgentPlan | null | undefined,
): PlanDiff | null {
  if (!previous) return null;

  const matchedPrevIndices = new Set<number>();
  const matchedCurIndices = new Set<number>();
  const prevForCurIdx = new Map<number, PlanStep>();

  // Pass 1: exact normalized title match (handles inserted steps whose step-N IDs shifted)
  current.steps.forEach((curStep, curIdx) => {
    const curTitle = normalizeText(curStep.title);
    const prevIdx = previous.steps.findIndex(
      (p, i) => !matchedPrevIndices.has(i) && normalizeText(p.title) === curTitle,
    );
    if (prevIdx !== -1) {
      matchedCurIndices.add(curIdx);
      matchedPrevIndices.add(prevIdx);
      prevForCurIdx.set(curIdx, previous.steps[prevIdx]);
    }
  });

  // Pass 2: match remaining steps by ID (catches renamed steps that kept their step ID)
  current.steps.forEach((curStep, curIdx) => {
    if (matchedCurIndices.has(curIdx)) return;
    const prevIdx = previous.steps.findIndex(
      (p, i) => !matchedPrevIndices.has(i) && p.id === curStep.id,
    );
    if (prevIdx !== -1) {
      matchedCurIndices.add(curIdx);
      matchedPrevIndices.add(prevIdx);
      prevForCurIdx.set(curIdx, previous.steps[prevIdx]);
    }
  });

  const stepById: Record<string, StepDiffEntry> = {};
  let addedCount = 0;
  let updatedCount = 0;

  current.steps.forEach((curStep, curIdx) => {
    const prevStep = prevForCurIdx.get(curIdx);
    if (!prevStep) {
      stepById[curStep.id] = { kind: 'added' };
      addedCount++;
      return;
    }

    const titleChanged =
      normalizeText(curStep.title) !== normalizeText(prevStep.title);
    const detailChanged =
      normalizeText(curStep.detail) !== normalizeText(prevStep.detail);
    const filesChanged =
      filesSignature(curStep.files) !== filesSignature(prevStep.files);

    if (titleChanged || detailChanged || filesChanged) {
      stepById[curStep.id] = {
        kind: 'updated',
        prevStep,
        titleChanged,
        detailChanged,
        filesChanged,
      };
      updatedCount++;
    } else {
      stepById[curStep.id] = { kind: 'unchanged', prevStep };
    }
  });

  const removedSteps = previous.steps.filter(
    (_, idx) => !matchedPrevIndices.has(idx),
  );

  const prevQuestionsNorm = new Set(previous.questions.map(normalizeText));
  const curQuestionsNorm = new Set(current.questions.map(normalizeText));
  const addedQuestions = new Set(
    current.questions.filter((q) => !prevQuestionsNorm.has(normalizeText(q))),
  );
  const removedQuestions = previous.questions.filter(
    (q) => !curQuestionsNorm.has(normalizeText(q)),
  );

  const prevRisksNorm = new Set(previous.risks.map(normalizeText));
  const curRisksNorm = new Set(current.risks.map(normalizeText));
  const addedRisks = new Set(
    current.risks.filter((r) => !prevRisksNorm.has(normalizeText(r))),
  );
  const removedRisks = previous.risks.filter(
    (r) => !curRisksNorm.has(normalizeText(r)),
  );

  const summaryChanged =
    normalizeText(current.summary) !== normalizeText(previous.summary);

  const hasChanges =
    summaryChanged ||
    addedCount > 0 ||
    updatedCount > 0 ||
    removedSteps.length > 0 ||
    addedQuestions.size > 0 ||
    removedQuestions.length > 0 ||
    addedRisks.size > 0 ||
    removedRisks.length > 0;

  return {
    prevVersion: previous.version,
    summaryChanged,
    prevSummary: summaryChanged ? previous.summary : undefined,
    stepById,
    removedSteps,
    addedQuestions,
    removedQuestions,
    addedRisks,
    removedRisks,
    addedCount,
    updatedCount,
    removedCount: removedSteps.length,
    hasChanges,
  };
}
