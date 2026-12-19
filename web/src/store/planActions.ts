import { announce } from './uiPrefs';
import { api, isMockMode } from '../lib/api';
import { formatPlanFollowupPrompt } from '../lib/format';
import {
  activeAgent,
  activeAgentId,
  activePlan,
  activePlanNotes,
  appendTerminalOutput,
  hasAgent,
  normalizeQuestionText,
  setAgentStatus,
  setState,
  state,
} from './coreState';
import type {
  AgentPlan,
  PlanNote,
  PlanNoteKind,
  PlanStep,
  SettledPlanDecision,
  WorkspaceTarget,
} from '../types';

export function addPlanNote(input: {
  agentId: string;
  stepId?: string;
  stepTitle?: string;
  questionIndex?: number;
  riskIndex?: number;
  targetLabel?: string;
  kind: PlanNoteKind;
  body: string;
}): void {
  const body = input.body.trim();
  if (!body) return;

  const note: PlanNote = {
    id: `pnote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    agentId: input.agentId,
    stepId: input.stepId,
    stepTitle: input.stepTitle,
    questionIndex: input.questionIndex,
    riskIndex: input.riskIndex,
    targetLabel: input.targetLabel,
    kind: input.kind,
    body,
    createdAt: 'just now',
  };
  setState('planNotes', (prev) => [...prev, note]);
}

export function removePlanNote(id: string): void {
  setState('planNotes', (prev) => prev.filter((n) => n.id !== id));
}

export function setQuestionDecisionNote(
  questionIndex: number,
  questionText: string,
  answer: string,
): void {
  const id = activeAgentId();
  const body = answer.trim();
  if (!id || !body) return;

  const existing = state.planNotes.find(
    (n) => n.agentId === id && n.questionIndex === questionIndex,
  );
  if (existing && existing.body.trim() === body) {
    setState('planNotes', (prev) => prev.filter((n) => n.id !== existing.id));
    return;
  }

  const nextNote: PlanNote = {
    id:
      existing?.id ??
      `pnote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    agentId: id,
    questionIndex,
    targetLabel: questionText,
    kind: 'question',
    body,
    createdAt: 'just now',
  };
  setState('planNotes', (prev) => [
    ...prev.filter(
      (n) => !(n.agentId === id && n.questionIndex === questionIndex),
    ),
    nextNote,
  ]);
}

function parseStepFilesInput(
  raw: string,
  targets: WorkspaceTarget[],
): PlanStep['files'] | undefined {
  const tokens = raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return undefined;

  const defaultTarget =
    targets.find((t) => t.kind !== 'folder')?.name ?? targets[0]?.name ?? 'workspace';
  const targetNames = new Set(targets.map((t) => t.name.toLowerCase()));

  return tokens.map((token) => {
    let targetName = defaultTarget;
    let rest = token;
    const colonIdx = token.indexOf(':');
    if (colonIdx > 1) {
      const maybeTarget = token.slice(0, colonIdx).trim();
      if (targetNames.has(maybeTarget.toLowerCase())) {
        targetName =
          targets.find((t) => t.name.toLowerCase() === maybeTarget.toLowerCase())
            ?.name ?? maybeTarget;
        rest = token.slice(colonIdx + 1).trim();
      }
    }
    let lineNumber: number | undefined;
    const lineMatch = rest.match(/^(.*):(\d+)$/);
    if (lineMatch && lineMatch[1].trim()) {
      rest = lineMatch[1].trim();
      lineNumber = Number(lineMatch[2]);
    }
    return {
      targetName,
      filePath: rest,
      ...(lineNumber !== undefined ? { lineNumber } : {}),
    };
  });
}

export async function addActivePlanStep(
  title: string,
  detail: string,
  filesRaw = '',
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  const nextTitle = title.trim();
  if (
    !id ||
    !plan ||
    plan.status !== 'draft' ||
    state.planPendingByAgent[id] ||
    !nextTitle
  ) {
    return;
  }

  let nextNum = plan.steps.length + 1;
  const existingIds = new Set(plan.steps.map((s) => s.id));
  while (existingIds.has(`step-${nextNum}`)) {
    nextNum++;
  }
  const files = parseStepFilesInput(filesRaw, activeAgent()?.targets ?? []);
  const newStep: PlanStep = {
    id: `step-${nextNum}`,
    title: nextTitle,
    detail: detail.trim() || nextTitle,
    ...(files ? { files } : {}),
    status: 'pending',
  };

  const nextPlan: AgentPlan = {
    ...plan,
    steps: [...plan.steps, newStep],
    updatedAt: 'just now',
  };

  setState('plansByAgent', id, nextPlan);
  setState('planLocalEditedByAgent', id, true);

  try {
    const saved = await api.submitPlan(id, nextPlan);
    setState('plansByAgent', id, saved);
    announce(`Added step "${nextTitle}"`);
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to add step');
  }
}

export async function moveActivePlanStep(
  stepId: string,
  direction: 'up' | 'down',
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || plan.status !== 'draft' || state.planPendingByAgent[id]) {
    return;
  }
  const index = plan.steps.findIndex((s) => s.id === stepId);
  const swapIndex = direction === 'up' ? index - 1 : index + 1;
  if (index === -1 || swapIndex < 0 || swapIndex >= plan.steps.length) {
    return;
  }

  const nextSteps = [...plan.steps];
  const [item] = nextSteps.splice(index, 1);
  nextSteps.splice(swapIndex, 0, item);

  const nextPlan: AgentPlan = {
    ...plan,
    steps: nextSteps,
    updatedAt: 'just now',
  };

  setState('plansByAgent', id, nextPlan);
  setState('planLocalEditedByAgent', id, true);

  try {
    const saved = await api.submitPlan(id, nextPlan);
    setState('plansByAgent', id, saved);
    announce(`Moved "${item.title}" ${direction}`);
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to reorder step');
  }
}

export async function togglePlanVerificationItem(
  verifyId: string,
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || !plan.verification || state.planPendingByAgent[id]) {
    return;
  }
  const target = plan.verification.find((v) => v.id === verifyId);
  if (!target) return;

  const nextStatus = target.status === 'passed' ? 'pending' : 'passed';
  const nextPlan: AgentPlan = {
    ...plan,
    verification: plan.verification.map((v) =>
      v.id === verifyId ? { ...v, status: nextStatus } : v,
    ),
    updatedAt: 'just now',
  };

  setState('plansByAgent', id, nextPlan);
  try {
    const saved = await api.submitPlan(id, nextPlan);
    setState('plansByAgent', id, saved);
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to update verification check');
  }
}

export async function reviseRemainingPlan(instruction: string): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  const trimmed = instruction.trim();
  if (!id || !plan || !trimmed || !hasAgent(id) || state.planPendingByAgent[id]) {
    return;
  }

  const doneTitles = plan.steps
    .filter((s) => s.status === 'done')
    .map((s) => s.title);
  const remainingLines = plan.steps
    .filter((s) => s.status === 'pending' || s.status === 'in_progress')
    .map((s) => `- ${s.title} (${s.id})`);

  const lines = [
    `Pause current execution of Plan v${plan.version} ("${plan.title}") and revise the remaining work:`,
    `Revision request: ${trimmed}`,
  ];
  if (doneTitles.length > 0) {
    lines.push(
      `Already completed steps (preserve as "done"): ${doneTitles.join(', ')}`,
    );
  }
  if (remainingLines.length > 0) {
    lines.push('Remaining steps to revise:', ...remainingLines);
  }
  lines.push(
    `Publish the updated plan as v${plan.version + 1} (status "draft") via mcp__harbor__harbor_submit_plan and wait for approval before continuing.`,
  );

  const prompt = lines.join('\n');
  setState('planPendingByAgent', id, true);
  setAgentStatus(id, 'working', `Revising Plan v${plan.version}`);

  if (!isMockMode()) {
    try {
      const res = await api.sendPlanFeedback(id, prompt);
      if (!res.injected) {
        setState('planPendingByAgent', id, false);
        announce('Unable to deliver revision request to terminal');
      } else {
        announce(`Requested revision for Plan v${plan.version}`);
      }
    } catch {
      setState('planPendingByAgent', id, false);
      announce('Failed to send plan revision request');
    }
    return;
  }

  const note: PlanNote = {
    id: `pnote-${Date.now()}`,
    agentId: id,
    kind: 'suggestion',
    body: trimmed,
    createdAt: 'just now',
  };
  appendTerminalOutput(
    id,
    `\r\n\x1b[34m❯ [harbor plan revision]\x1b[0m\r\n${prompt.replace(/\n/g, '\r\n')}\r\n\r\n\x1b[32m✻ Revising remaining steps via harbor_submit_plan...\x1b[0m\r\n`,
  );

  setTimeout(() => {
    void import('../lib/mockData').then(({ reviseMockPlan }) => {
      if (!hasAgent(id)) return;
      const current = state.plansByAgent[id] ?? plan;
      const revised = {
        ...reviseMockPlan(current, [note]),
        status: 'draft' as const,
      };
      if (revised.version > current.version) {
        setState('planHistoryByAgent', id, (hist = []) => {
          if (hist.some((h) => h.version === current.version)) return hist;
          return [...hist, current].slice(-10);
        });
      }
      setState('plansByAgent', id, revised);
      setState('planPendingByAgent', id, false);
      void api.submitPlan(id, revised).catch(() => {});
      appendTerminalOutput(
        id,
        `\x1b[32m✓ Published revised Plan v${revised.version} in Review → Plan.\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
      );
      setAgentStatus(
        id,
        'needs_attention',
        `Plan v${revised.version} ready for review`,
      );
      announce(`Plan updated to v${revised.version}`);
    });
  }, 850);
}

export function clearActivePlanNotes(): void {
  const id = activeAgentId();
  if (!id) return;
  setState('planNotes', (prev) => prev.filter((n) => n.agentId !== id));
}

export async function toggleActivePlanStepSkipped(
  stepId: string,
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || plan.status !== 'draft' || state.planPendingByAgent[id]) {
    return;
  }
  const target = plan.steps.find((s) => s.id === stepId);
  if (!target) return;

  const prevStatus = target.status;
  const nextStatus: PlanStep['status'] =
    prevStatus === 'skipped' ? 'pending' : 'skipped';

  setState('plansByAgent', id, {
    ...plan,
    steps: plan.steps.map((s) =>
      s.id === stepId ? { ...s, status: nextStatus } : s,
    ),
    updatedAt: 'just now',
  });

  try {
    const saved = await api.updatePlanStep(id, stepId, nextStatus);
    setState('plansByAgent', id, saved);
    announce(
      nextStatus === 'skipped'
        ? `Marked step "${target.title}" skipped`
        : `Restored step "${target.title}"`,
    );
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to update step status');
  }
}

export async function editActivePlanStep(
  stepId: string,
  title: string,
  detail: string,
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  const nextTitle = title.trim();
  if (
    !id ||
    !plan ||
    plan.status !== 'draft' ||
    state.planPendingByAgent[id] ||
    !nextTitle
  ) {
    return;
  }

  const nextPlan: AgentPlan = {
    ...plan,
    steps: plan.steps.map((s) =>
      s.id === stepId ? { ...s, title: nextTitle, detail: detail.trim() } : s,
    ),
    updatedAt: 'just now',
  };

  setState('plansByAgent', id, nextPlan);
  setState('planLocalEditedByAgent', id, true);

  try {
    const saved = await api.submitPlan(id, nextPlan);
    setState('plansByAgent', id, saved);
    announce(`Updated step "${nextTitle}"`);
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to save step edit');
  }
}

export async function restorePlanVersion(
  versionPlan: AgentPlan,
): Promise<void> {
  const id = activeAgentId();
  const current = activePlan();
  if (!id || !current || !hasAgent(id) || state.planPendingByAgent[id]) {
    return;
  }

  const nextDraft: AgentPlan = {
    ...versionPlan,
    id: current.id,
    agentId: id,
    version: 0,
    status: 'draft',
    steps: versionPlan.steps.map((s) => ({
      ...s,
      status: s.status === 'skipped' ? 'skipped' : 'pending',
    })),
    updatedAt: 'just now',
  };

  try {
    const saved = await api.submitPlan(id, nextDraft);
    setState('planHistoryByAgent', id, (hist = []) => {
      if (hist.some((h) => h.version === current.version)) return hist;
      return [...hist, current].slice(-10);
    });
    setState('plansByAgent', id, saved);
    setState('planLocalEditedByAgent', id, false);
    announce(`Restored v${versionPlan.version} as draft v${saved.version}`);
  } catch {
    announce(`Failed to restore Plan v${versionPlan.version}`);
  }
}

export async function sendPlanNotesToAgent(extraNote?: {
  kind: PlanNoteKind;
  body: string;
}): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || !hasAgent(id) || state.planPendingByAgent[id]) return;

  const notes: PlanNote[] = [...activePlanNotes()];
  const extraBody = extraNote?.body.trim() ?? '';
  if (extraNote && extraBody) {
    notes.push({
      id: `pnote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId: id,
      kind: extraNote.kind,
      body: extraBody,
      createdAt: 'just now',
    });
  }
  if (notes.length === 0) return;

  const prompt = formatPlanFollowupPrompt(plan, notes);
  const terminalFormatted = prompt.replace(/\n/g, '\r\n');

  const recordSettled = () => {
    const answered = notes.filter(
      (n) => n.questionIndex !== undefined && Boolean(n.targetLabel),
    );
    if (answered.length === 0) return;
    setState('settledDecisionsByAgent', id, (existing = []) => {
      const next = [...existing];
      for (const note of answered) {
        const questionText = note.targetLabel!;
        const norm = normalizeQuestionText(questionText);
        const entry: SettledPlanDecision = {
          id: `dec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          question: questionText,
          answer: note.body,
          version: plan.version,
        };
        const prevIdx = next.findIndex(
          (d) => normalizeQuestionText(d.question) === norm,
        );
        if (prevIdx !== -1) {
          next[prevIdx] = entry;
        } else {
          next.push(entry);
        }
      }
      return next;
    });
  };

  setState('planPendingByAgent', id, true);

  if (!isMockMode()) {
    try {
      const res = await api.sendPlanFeedback(id, prompt);
      if (!res.injected) {
        setState('planPendingByAgent', id, false);
        announce('Unable to deliver plan notes to terminal');
        return;
      }
      recordSettled();
      clearActivePlanNotes();
      setAgentStatus(
        id,
        'working',
        `Revising plan from ${notes.length} note${notes.length > 1 ? 's' : ''}`,
      );
      announce(`Sent ${notes.length} plan note(s) to Claude`);
    } catch {
      setState('planPendingByAgent', id, false);
      announce('Failed to send plan notes');
    }
    return;
  }

  recordSettled();
  clearActivePlanNotes();
  setAgentStatus(
    id,
    'working',
    `Revising plan from ${notes.length} note${notes.length > 1 ? 's' : ''}`,
  );

  appendTerminalOutput(
    id,
    `\r\n\x1b[34m❯ [harbor plan review]\x1b[0m\r\n${terminalFormatted}\r\n\r\n\x1b[32m✻ Updating plan via harbor_submit_plan...\x1b[0m\r\n`,
  );

  setTimeout(() => {
    void import('../lib/mockData').then(({ reviseMockPlan }) => {
      if (!hasAgent(id)) return;
      const current = state.plansByAgent[id] ?? plan;
      const revised = reviseMockPlan(current, notes);
      if (revised.version > current.version) {
        setState('planHistoryByAgent', id, (hist = []) => {
          if (hist.some((h) => h.version === current.version)) return hist;
          return [...hist, current].slice(-10);
        });
      }
      setState('plansByAgent', id, revised);
      setState('planPendingByAgent', id, false);
      void api.submitPlan(id, revised).catch(() => {});
      appendTerminalOutput(
        id,
        `\x1b[32m✓ Updated Plan v${revised.version} in Review → Plan.\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
      );
      setAgentStatus(
        id,
        'needs_attention',
        `Plan v${revised.version} ready for review`,
      );
      announce(`Plan updated to v${revised.version}`);
    });
  }, 850);
}

export async function approveActivePlan(): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || !hasAgent(id) || state.planPendingByAgent[id]) return;

  // Flush any queued quick-pick answers/notes before starting execution so decisions aren't lost.
  const queuedNotes = [...activePlanNotes()];
  const syncSteps = Boolean(state.planLocalEditedByAgent[id]);
  const executingPlan: AgentPlan = {
    ...plan,
    status: 'executing',
    updatedAt: 'just now',
  };
  setState('plansByAgent', id, executingPlan);
  setState('planLocalEditedByAgent', id, false);
  setAgentStatus(id, 'working', `Executing Plan v${plan.version}`);

  if (queuedNotes.length > 0 && !isMockMode()) {
    const decisionsPrompt = formatPlanFollowupPrompt(plan, queuedNotes);
    clearActivePlanNotes();
    void api.sendPlanFeedback(id, decisionsPrompt).catch(() => {});
  } else if (queuedNotes.length > 0) {
    clearActivePlanNotes();
  }

  try {
    await api.submitPlan(id, executingPlan, { syncSteps });
  } catch {
    setState('plansByAgent', id, plan);
    setState('planLocalEditedByAgent', id, syncSteps);
    setAgentStatus(id, 'needs_attention', `Plan v${plan.version} ready for review`);
    announce(`Failed to approve Plan v${plan.version}`);
    return;
  }

  if (isMockMode()) {
    appendTerminalOutput(
      id,
      `\r\n\x1b[34m❯ [harbor plan approved]\x1b[0m Executing Plan v${plan.version}: ${plan.title}\r\n\x1b[32m✻ Running approved steps (reporting progress via harbor_update_plan_step)...\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
    );
  }
  announce(`Approved and started Plan v${plan.version}`);
}
