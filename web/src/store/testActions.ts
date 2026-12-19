import { produce } from 'solid-js/store';
import { announce } from './uiPrefs';
import { setSecretsOpen } from './secretsStore';
import { api, isMockMode } from '../lib/api';
import {
  activeAgentId,
  hasAgent,
  setReviewTab,
  setState,
  setTestsStageFilter,
  state,
} from './coreState';
import type { TestCase, TestOwner, TestStage, TestStatus } from '../types';

export async function setTestStatus(
  testId: string,
  status: TestStatus,
  evidence?: string,
  agentIdOverride?: string,
): Promise<void> {
  const id = agentIdOverride ?? activeAgentId();
  if (!id) return;
  const prev = structuredClone(state.testsByAgent[id] ?? []);
  setState(
    'testsByAgent',
    id,
    produce((list) => {
      const target = list.find((t) => t.id === testId);
      if (!target) return;
      target.status = status;
      target.updatedAt = 'just now';
      if (evidence !== undefined) {
        target.evidence = evidence;
      }
    }),
  );
  try {
    const saved = await api.updateTest(id, testId, { status, evidence });
    if (hasAgent(id)) {
      const updated = saved.find((t) => t.id === testId);
      if (updated) {
        setState('testsByAgent', id, (cur = []) =>
          cur.some((t) => t.id === testId)
            ? cur.map((t) => (t.id === testId ? updated : t))
            : saved,
        );
      } else {
        setState('testsByAgent', id, saved);
      }
    }
  } catch (err) {
    if (hasAgent(id)) {
      setState('testsByAgent', id, prev);
    }
    announce(
      err instanceof Error ? err.message : 'Unable to update test status',
    );
  }
}

export function toggleManualTest(testId: string): void {
  const id = activeAgentId();
  if (!id) return;
  const current = (state.testsByAgent[id] ?? []).find((t) => t.id === testId);
  if (!current) return;
  const nextStatus: TestStatus =
    current.status === 'passed' ? 'pending' : 'passed';
  void setTestStatus(
    testId,
    nextStatus,
    nextStatus === 'passed' ? '' : undefined,
  );
}

export async function addTestCase(input: {
  title: string;
  owner: TestOwner;
  stage: TestStage;
  expected?: string;
  command?: string;
}): Promise<boolean> {
  const id = activeAgentId();
  const title = input.title.trim();
  if (!id || !title) return false;
  try {
    const saved = await api.upsertTests(id, {
      tests: [
        {
          title,
          owner: input.owner,
          stage: input.stage,
          status: 'pending',
          expected: input.expected?.trim() || undefined,
          command: input.command?.trim() || undefined,
          source: 'manual',
        },
      ],
    });
    if (hasAgent(id)) {
      setState('testsByAgent', id, saved);
    }
    return true;
  } catch (err) {
    announce(err instanceof Error ? err.message : 'Unable to add test case');
    return false;
  }
}

export async function removeTestCase(testId: string): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const prev = structuredClone(state.testsByAgent[id] ?? []);
  setState('testsByAgent', id, (cur = []) =>
    cur.filter((t) => t.id !== testId),
  );
  try {
    const saved = await api.deleteTest(id, testId);
    if (hasAgent(id)) {
      setState('testsByAgent', id, saved);
    }
  } catch (err) {
    setState('testsByAgent', id, prev);
    announce(err instanceof Error ? err.message : 'Unable to delete test case');
  }
}

export async function runAgentTests(testIds?: string[]): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const list = state.testsByAgent[id] ?? [];
  const targets = testIds
    ? list.filter((t) => testIds.includes(t.id))
    : list.filter(
        (t) =>
          t.owner === 'agent' &&
          (t.status === 'pending' || t.status === 'failed'),
      );
  if (targets.length === 0) return;

  const targetAgentId = id;
  const prevById = new Map(
    targets.map((tc) => [
      tc.id,
      { status: tc.status, evidence: tc.evidence },
    ]),
  );
  await Promise.all(
    targets.map((tc) => setTestStatus(tc.id, 'running', undefined, targetAgentId)),
  );

  if (isMockMode()) {
    window.setTimeout(() => {
      for (const tc of targets) {
        const current = state.testsByAgent[targetAgentId]?.find(
          (t) => t.id === tc.id,
        );
        if (!current || current.status !== 'running') continue;
        void setTestStatus(
          tc.id,
          'passed',
          current.command
            ? `ok (${current.command}) — mock check verified`
            : 'Verified cleanly in mock preview',
          targetAgentId,
        );
      }
    }, 650);
    return;
  }

  const lines = [
    `Run and verify the following ${targets.length} test case(s) for this Harbor session, then update each via mcp__harbor__harbor_update_test (status: "passed" or "failed" with concise evidence):`,
    '',
    ...targets.map((tc, i) => {
      const cmd = tc.command ? ` [cmd: \`${tc.command}\`]` : '';
      const exp = tc.expected ? ` — Expected: ${tc.expected}` : '';
      return `${i + 1}. [${tc.id}] ${tc.title}${cmd}${exp}`;
    }),
  ];
  const rollback = async () => {
    await Promise.all(
      targets.map((tc) => {
        const prev = prevById.get(tc.id);
        return prev
          ? setTestStatus(tc.id, prev.status, prev.evidence, targetAgentId)
          : Promise.resolve();
      }),
    );
  };
  try {
    const res = await api.sendFeedback(targetAgentId, [], lines.join('\n'));
    if (!res.injected) {
      await rollback();
      announce('Agent is not running — could not send test run');
      return;
    }
    announce(`Sent ${targets.length} test(s) to agent`);
  } catch (err) {
    await rollback();
    announce(
      err instanceof Error ? err.message : 'Unable to send test run to agent',
    );
  }
}

export async function generateTestsWithAgent(): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  if (isMockMode()) {
    await addTestCase({
      title: 'Generated: verify auth refresh fallback handles 401 cleanly',
      owner: 'agent',
      stage: 'local',
      command: 'go test -run TestAuthFallback ./internal/auth',
      expected: 'Expired token triggers single refresh without concurrent retry storm.',
    });
    announce('Generated sample test case');
    return;
  }

  const prompt = [
    'Review the current diff, open/resolved issues, and active plan for this session, check mcp__harbor__harbor_list_secrets for available dev/staging credentials and URLs, and publish a concise test checklist via mcp__harbor__harbor_upsert_tests:',
    '- Put runnable CLI/unit/integration/curl checks AND Playwright/Chrome browser/login flows runnable with available Harbor Secrets (or localhost) under owner="agent" with command or concrete steps + expected.',
    '- Put checks requiring subjective human visual judgment, external 2FA/email inboxes, or missing credentials under owner="user" with concrete steps + expected.',
    '- Tag pre-PR checks stage="local" and checks requiring staging/dev deployment stage="post_deploy".',
    '- Run any safe local agent checks you can now (prefer mcp__harbor__harbor_run_with_secrets for shell/curl, or mcp__harbor__harbor_get_secret for Playwright) and report results via mcp__harbor__harbor_update_test.',
  ].join('\n');
  try {
    const res = await api.sendFeedback(id, [], prompt);
    if (!res.injected) {
      announce('Agent is not running — could not request test generation');
      return;
    }
    announce('Requested test generation from agent');
  } catch (err) {
    announce(
      err instanceof Error
        ? err.message
        : 'Unable to request test generation from agent',
    );
  }
}

export async function sendFailedTestToAgent(
  tc: TestCase,
  note: string,
): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const targetAgentId = id;
  const prevStatus = tc.status;
  const prevEvidence = tc.evidence;
  const cleanNote = note.trim();
  const nextEvidence =
    cleanNote ||
    (tc.status === 'failed' ? tc.evidence : '') ||
    'Marked failed during QA';
  await setTestStatus(tc.id, 'failed', nextEvidence, targetAgentId);
  if (isMockMode()) {
    announce(`Marked "${tc.title}" failed`);
    return;
  }

  const lines = [
    `Test case failed: ${tc.title} [${tc.id}]`,
    cleanNote ? `Observed failure: ${cleanNote}` : '',
    tc.command ? `Command: \`${tc.command}\`` : '',
    tc.expected ? `Expected: ${tc.expected}` : '',
    tc.steps && tc.steps.length > 0
      ? `Steps:\n${tc.steps.map((s, idx) => `${idx + 1}. ${s}`).join('\n')}`
      : '',
    'Investigate, fix the underlying issue, re-verify, and update the test via mcp__harbor__harbor_update_test.',
  ].filter(Boolean);
  try {
    const res = await api.sendFeedback(targetAgentId, [], lines.join('\n\n'));
    if (!res.injected) {
      await setTestStatus(tc.id, prevStatus, prevEvidence, targetAgentId);
      announce('Agent is not running — failed test was not sent');
      return;
    }
    announce('Sent failed test to agent');
  } catch (err) {
    await setTestStatus(tc.id, prevStatus, prevEvidence, targetAgentId);
    announce(
      err instanceof Error ? err.message : 'Unable to send failed test to agent',
    );
  }
}

export async function delegateTestToAgent(
  tc: TestCase,
  providedInput?: string,
): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const targetAgentId = id;
  const prevStatus = tc.status;
  const prevEvidence = tc.evidence;
  const extra = providedInput?.trim() ?? '';
  await setTestStatus(tc.id, 'running', undefined, targetAgentId);

  if (isMockMode()) {
    window.setTimeout(() => {
      const current = state.testsByAgent[targetAgentId]?.find(
        (t) => t.id === tc.id,
      );
      if (!current || current.status !== 'running') return;
      void setTestStatus(
        tc.id,
        'passed',
        extra
          ? 'Verified by Claude using provided input (mock preview)'
          : 'Verified cleanly by Claude (mock preview)',
        targetAgentId,
      );
    }, 650);
    return;
  }

  const lines = [
    `Run/verify this Harbor QA test case [${tc.id}] (${tc.stage}): ${tc.title}`,
    tc.steps && tc.steps.length > 0
      ? `Steps:\n${tc.steps.map((s, idx) => `${idx + 1}. ${s}`).join('\n')}`
      : '',
    tc.expected ? `Expected: ${tc.expected}` : '',
    tc.command ? `Command: \`${tc.command}\`` : '',
    extra ? `Provided input / context:\n${extra}` : '',
    'Check mcp__harbor__harbor_list_secrets for any dev/staging logins, tokens, or URLs needed (prefer harbor_run_with_secrets for CLI/curl, or harbor_get_secret for Playwright/Chrome), and update the test result via mcp__harbor__harbor_update_test (status: "passed" or "failed" with concise evidence).',
  ].filter(Boolean);
  try {
    const res = await api.sendFeedback(targetAgentId, [], lines.join('\n\n'));
    if (!res.injected) {
      await setTestStatus(tc.id, prevStatus, prevEvidence, targetAgentId);
      announce('Agent is not running — test case was not sent');
      return;
    }
    announce('Sent test case to Claude');
  } catch (err) {
    await setTestStatus(tc.id, prevStatus, prevEvidence, targetAgentId);
    announce(
      err instanceof Error ? err.message : 'Unable to send test case to Claude',
    );
  }
}

export function openPostDeployTests(): void {
  setSecretsOpen(false);
  setTestsStageFilter('post_deploy');
  setReviewTab('tests');
}
