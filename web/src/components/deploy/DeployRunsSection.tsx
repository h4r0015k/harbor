import { For, Show } from 'solid-js';
import { safeExternalUrl } from '../../lib/format';
import type { DeploymentRun, RepoDeployments } from '../../types';
import {
  IconCheck,
  IconExternal,
  IconGitBranch,
  IconSend,
  IconStop,
  IconX,
} from '../Icons';
import {
  formatDefaultFailurePrompt,
  runTitleAlreadyHasEnv,
  STATE_DOT,
} from './deployHelpers';

export interface DeployRunsSectionProps {
  repo: RepoDeployments;
  runs: DeploymentRun[];
  runFilter: 'all' | 'failed';
  failedRunCount: number;
  focusedRunId: number | null;
  expandedLogIds: number[];
  busyKey: string | null;
  failureDraft: { repo: string; run: DeploymentRun; prompt: string } | null;
  isActiveRunState: (run: DeploymentRun) => boolean;
  onSetRunFilter: (filter: 'all' | 'failed') => void;
  onFocusRun: (runId: number) => void;
  onToggleLogs: (runId: number) => void;
  onCancel: (repo: string, run: DeploymentRun) => void;
  onRerun: (repo: string, run: DeploymentRun) => void;
  onRollback: (opts: {
    repo: RepoDeployments;
    environment?: string;
    workflowPath?: string;
    ref?: string;
    intent: 'rollback';
    jenkinsStrategy?: 'build_and_deploy' | 'build_only' | 'deploy_artifact';
    artifactBuildNumber?: string;
  }) => void;
  onSetFailureDraft: (
    next: { repo: string; run: DeploymentRun; prompt: string } | null,
  ) => void;
  onUpdateFailurePrompt: (prompt: string) => void;
  onSendFailure: (e: SubmitEvent) => void;
}

export function DeployRunsSection(props: DeployRunsSectionProps) {
  return (
    <div>
      <div class="flex items-center justify-between border-y border-border bg-surface/45 px-4 py-1.5">
        <div class="flex items-center gap-1.5">
          <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
            Recent Runs
          </span>
          <span class="rounded bg-surface-2 px-1.5 py-px font-mono-code text-[10px] text-fg-muted tabular-nums">
            {props.runs.length}
          </span>
        </div>
        <Show when={props.failedRunCount > 0}>
          <div class="flex items-center gap-1 text-2xs">
            <button
              type="button"
              onClick={() => props.onSetRunFilter('all')}
              class={`rounded px-1.5 py-0.5 transition cursor-pointer ${
                props.runFilter === 'all'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-subtle hover:text-fg'
              }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => props.onSetRunFilter('failed')}
              class={`rounded px-1.5 py-0.5 transition cursor-pointer ${
                props.runFilter === 'failed'
                  ? 'bg-danger-bg text-danger font-medium'
                  : 'text-fg-subtle hover:text-fg'
              }`}
            >
              Failed ({props.failedRunCount})
            </button>
          </div>
        </Show>
      </div>

      <Show
        when={props.runs.length > 0}
        fallback={
          <div class="px-4 py-3 text-xs text-fg-subtle">No matching runs.</div>
        }
      >
        <div class="divide-y divide-border">
          <For each={props.runs}>
            {(run) => {
              const st = () => STATE_DOT[run.status];
              const isFocused = () => props.focusedRunId === run.id;
              const isActive = () => props.isActiveRunState(run);
              const isCurrentBranch = () =>
                Boolean(
                  props.repo.currentBranch &&
                    run.ref &&
                    run.ref.toLowerCase() ===
                      props.repo.currentBranch.toLowerCase(),
                );
              const logsOpen = () => props.expandedLogIds.includes(run.id);
              const isDraftingThis = () => props.failureDraft?.run.id === run.id;

              return (
                <div
                  data-deploy-run-id={run.id}
                  onClick={() => props.onFocusRun(run.id)}
                  class={`group border-l-2 px-4 py-2.5 text-xs space-y-1.5 transition ${
                    isFocused()
                      ? 'border-l-accent bg-surface/55'
                      : 'border-l-transparent hover:bg-surface/35'
                  }`}
                >
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0">
                      <Show
                        when={run.status === 'success'}
                        fallback={
                          <Show
                            when={run.status === 'failure'}
                            fallback={
                              <span
                                title={st().label}
                                class={`h-2 w-2 rounded-full shrink-0 ${st().dot}`}
                              />
                            }
                          >
                            <IconX class="h-3.5 w-3.5 text-danger shrink-0" />
                          </Show>
                        }
                      >
                        <IconCheck class="h-3.5 w-3.5 text-ok shrink-0" />
                      </Show>
                      <span class="text-sm font-medium text-fg truncate">
                        {run.name}
                      </span>
                      <Show when={run.buildNumber !== undefined}>
                        <span class="font-mono-code text-2xs text-fg-subtle tabular-nums shrink-0">
                          #{run.buildNumber}
                        </span>
                      </Show>
                      <Show when={run.provider === 'jenkins'}>
                        <span class="rounded border border-border bg-surface px-1.5 py-px font-mono-code text-[10px] text-fg-subtle shrink-0">
                          Jenkins
                        </span>
                      </Show>
                      <Show
                        when={
                          run.environment &&
                          !runTitleAlreadyHasEnv(run.name, run.environment)
                        }
                      >
                        <span class="rounded border border-border bg-surface-2 px-1.5 py-px font-mono-code text-[10px] text-fg-muted shrink-0">
                          {run.environment}
                        </span>
                      </Show>
                      <Show when={run.status !== 'success'}>
                        <span
                          class={`rounded border px-1.5 py-px text-[10px] font-medium shrink-0 ${st().badge}`}
                        >
                          {st().label}
                        </span>
                      </Show>
                      <Show
                        when={
                          run.chainStage === 'building_artifact' ||
                          run.chainStage === 'deploying'
                        }
                      >
                        <span class="rounded border border-info-border/50 bg-info-bg/40 px-1.5 py-px font-mono-code text-[10px] text-info shrink-0">
                          {run.chainStage === 'building_artifact'
                            ? '1/2 Building artifact → auto-deploy'
                            : '2/2 Deploying'}
                        </span>
                      </Show>
                    </div>

                    <div class="flex items-center gap-1 shrink-0">
                      <Show when={isActive()}>
                        <button
                          type="button"
                          disabled={props.busyKey === `cancel-${run.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onCancel(props.repo.repo, run);
                          }}
                          class="inline-flex items-center gap-1 rounded border border-danger-border/60 bg-danger-bg/50 px-1.5 py-0.5 text-2xs text-danger hover:brightness-110 disabled:opacity-45 transition cursor-pointer"
                        >
                          <IconStop class="h-2.5 w-2.5" />
                          <span>Cancel</span>
                        </button>
                      </Show>

                      <Show when={run.status === 'failure'}>
                        <Show when={run.failedLogSnippet}>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onToggleLogs(run.id);
                            }}
                            class="rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                          >
                            {logsOpen() ? 'Hide logs' : 'Logs'}
                          </button>
                        </Show>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onSetFailureDraft(
                              isDraftingThis()
                                ? null
                                : {
                                    repo: props.repo.repo,
                                    run,
                                    prompt: formatDefaultFailurePrompt(
                                      props.repo.repo,
                                      run,
                                    ),
                                  },
                            );
                          }}
                          class="inline-flex items-center gap-1 rounded border border-info-border/50 bg-info-bg/40 px-1.5 py-0.5 text-2xs font-medium text-info hover:brightness-110 transition cursor-pointer"
                        >
                          <IconSend class="h-2.5 w-2.5" />
                          <span>Fix with Claude</span>
                        </button>
                      </Show>

                      <Show
                        when={
                          run.status === 'failure' || run.status === 'cancelled'
                        }
                      >
                        <button
                          type="button"
                          disabled={props.busyKey === `rerun-${run.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onRerun(props.repo.repo, run);
                          }}
                          class={`${
                            isFocused()
                              ? 'opacity-100'
                              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                          } rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg disabled:opacity-45 transition cursor-pointer`}
                        >
                          Re-run
                        </button>
                      </Show>

                      <Show when={run.status === 'success'}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const isTwoStageArtifact =
                              run.provider === 'jenkins' &&
                              run.upstreamBuildNumber != null &&
                              run.upstreamBuildNumber > 0;
                            props.onRollback({
                              repo: props.repo,
                              environment: run.environment,
                              workflowPath: run.workflowPath,
                              ref: run.ref || run.sha,
                              intent: 'rollback',
                              ...(isTwoStageArtifact
                                ? {
                                    jenkinsStrategy: 'deploy_artifact' as const,
                                    artifactBuildNumber: String(
                                      run.upstreamBuildNumber,
                                    ),
                                  }
                                : {}),
                            });
                          }}
                          title={
                            run.provider === 'jenkins' &&
                            run.upstreamBuildNumber &&
                            run.upstreamBuildNumber > 0
                              ? `Rollback to artifact #${run.upstreamBuildNumber}`
                              : `Rollback to ${run.ref || run.sha}`
                          }
                          class={`${
                            isFocused()
                              ? 'opacity-100'
                              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                          } rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer`}
                        >
                          Rollback
                        </button>
                      </Show>

                      <a
                        href={safeExternalUrl(run.url)}
                        target="_blank"
                        rel="noreferrer"
                        title={
                          run.provider === 'jenkins'
                            ? 'Open build in Jenkins'
                            : 'Open run on GitHub'
                        }
                        onClick={(e) => e.stopPropagation()}
                        class={`${
                          isFocused()
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                        } p-1 text-fg-subtle hover:text-fg transition`}
                      >
                        <IconExternal class="h-3 w-3" />
                      </a>
                    </div>
                  </div>

                  <Show
                    when={
                      run.provider === 'jenkins' &&
                      (run.upstreamBuildNumber !== undefined ||
                        Boolean(run.chainStage))
                    }
                  >
                    <div class="flex flex-wrap items-center gap-1.5 pl-5 font-mono-code text-2xs">
                      <Show
                        when={
                          run.upstreamBuildNumber !== undefined &&
                          Boolean(safeExternalUrl(run.upstreamBuildUrl))
                        }
                        fallback={
                          <span class="rounded border border-border bg-surface/60 px-1.5 py-px text-fg-muted tabular-nums">
                            {run.upstreamBuildNumber !== undefined
                              ? run.upstreamJobName
                                ? `${run.upstreamJobName} #${run.upstreamBuildNumber}`
                                : `artifact #${run.upstreamBuildNumber}`
                              : 'building artifact…'}
                          </span>
                        }
                      >
                        <a
                          href={safeExternalUrl(run.upstreamBuildUrl)}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          class="rounded border border-border bg-surface/60 px-1.5 py-px text-fg-muted hover:border-border-strong hover:text-fg transition tabular-nums"
                        >
                          {run.upstreamJobName
                            ? `${run.upstreamJobName} #${run.upstreamBuildNumber}`
                            : `artifact #${run.upstreamBuildNumber}`}
                        </a>
                      </Show>
                      <span class="text-fg-subtle">→</span>
                      <a
                        href={safeExternalUrl(run.url)}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        class="rounded border border-border bg-surface/60 px-1.5 py-px text-fg-muted hover:border-border-strong hover:text-fg transition tabular-nums"
                      >
                        {run.buildNumber !== undefined
                          ? `${run.name} #${run.buildNumber}`
                          : 'auto-deploy'}
                      </a>
                    </div>
                  </Show>

                  <div class="flex items-center justify-between gap-2 pl-5">
                    <div class="flex items-center gap-1.5 min-w-0">
                      <Show when={run.ref}>
                        <span
                          class={`inline-flex items-center gap-1 rounded px-1.5 py-px font-mono-code text-2xs truncate ${
                            isCurrentBranch()
                              ? 'border border-info-border/50 bg-info-bg/35 text-info'
                              : 'bg-surface-2 text-fg-muted'
                          }`}
                        >
                          <IconGitBranch class="h-3 w-3 shrink-0" />
                          <span class="truncate">{run.ref}</span>
                        </span>
                      </Show>
                      <Show when={run.sha}>
                        <span class="rounded bg-surface-2/70 px-1.5 py-px font-mono-code text-2xs text-fg-subtle tabular-nums shrink-0">
                          {run.sha}
                        </span>
                      </Show>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0 font-mono-code text-2xs tabular-nums">
                      <Show when={run.duration}>
                        <span class="text-fg-muted">{run.duration}</span>
                        <span class="text-fg-subtle">·</span>
                      </Show>
                      <span class="text-fg-subtle">{run.createdAt}</span>
                    </div>
                  </div>

                  <Show when={run.failedSummary}>
                    <div class="ml-3.5 text-xs text-danger">
                      {run.failedSummary}
                    </div>
                  </Show>

                  <Show when={logsOpen() && run.failedLogSnippet}>
                    <pre class="ml-3.5 overflow-x-auto rounded border border-border bg-surface p-2 font-mono-code text-2xs text-fg-muted leading-relaxed">
                      {run.failedLogSnippet}
                    </pre>
                  </Show>

                  <Show when={isDraftingThis() && props.failureDraft}>
                    <form
                      onSubmit={(e) => props.onSendFailure(e)}
                      onClick={(e) => e.stopPropagation()}
                      class="ml-3.5 mt-1 rounded border border-border-strong bg-surface p-2.5 space-y-2"
                    >
                      <div class="text-2xs font-medium text-fg-muted">
                        Prompt for Claude
                      </div>
                      <textarea
                        rows={4}
                        value={props.failureDraft!.prompt}
                        onInput={(e) =>
                          props.onUpdateFailurePrompt(e.currentTarget.value)
                        }
                        class="w-full rounded border border-border-strong bg-canvas p-2 font-mono-code text-2xs text-fg outline-none focus:border-accent"
                      />
                      <div class="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => props.onSetFailureDraft(null)}
                          class="rounded px-2 py-0.5 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={props.busyKey === `send-${run.id}`}
                          class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-0.5 text-2xs font-semibold text-primary-fg hover:bg-primary-hover cursor-pointer"
                        >
                          <IconSend class="h-2.5 w-2.5" />
                          <span>Send to terminal</span>
                        </button>
                      </div>
                    </form>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
