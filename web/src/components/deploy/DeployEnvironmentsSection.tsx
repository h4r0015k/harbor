import { For, Show } from 'solid-js';
import { safeExternalUrl } from '../../lib/format';
import type { RepoDeployments } from '../../types';
import {
  IconCheck,
  IconExternal,
  IconGitBranch,
  IconShield,
} from '../Icons';
import { STATE_DOT } from './deployHelpers';

export interface DeployEnvironmentsSectionProps {
  repo: RepoDeployments;
  busyKey: string | null;
  commentOpenId: string | null;
  approvalComments: Record<string, string>;
  onToggleComment: (id: string) => void;
  onApprovalCommentInput: (id: string, value: string) => void;
  onHandleApproval: (
    repo: string,
    runId: number,
    environmentId: number,
    environmentName: string,
    state: 'approved' | 'rejected',
    commentKey: string,
  ) => void;
  onOpenComposer: (opts: {
    repo: RepoDeployments;
    environment?: string;
    workflowPath?: string;
    ref?: string;
    jenkinsStrategy?: 'build_and_deploy' | 'build_only' | 'deploy_artifact';
    artifactBuildNumber?: string;
  }) => void;
}

export function DeployEnvironmentsSection(props: DeployEnvironmentsSectionProps) {
  return (
    <>
      {/* Pending Approval Gates (amber rail only when waiting) */}
      <Show when={props.repo.pendingApprovals.length > 0}>
        <div class="border-b border-border border-l-2 border-l-warn bg-warn-bg/50">
          <div class="px-4 py-1.5 text-2xs font-semibold uppercase tracking-wider text-warn">
            Waiting for approval ({props.repo.pendingApprovals.length})
          </div>
          <div class="divide-y divide-border/70">
            <For each={props.repo.pendingApprovals}>
              {(appr) => {
                const busy = () => props.busyKey === appr.id;
                const commentOpen = () => props.commentOpenId === appr.id;
                return (
                  <div class="px-4 py-2.5 text-xs space-y-2">
                    <div class="flex items-center justify-between gap-2">
                      <div class="min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          <span class="font-semibold text-fg">
                            {appr.environmentName}
                          </span>
                          <span class="text-fg-muted">· {appr.runName}</span>
                          <a
                            href={safeExternalUrl(appr.url)}
                            target="_blank"
                            rel="noreferrer"
                            title="Open waiting run on GitHub"
                            class="text-fg-subtle hover:text-fg"
                          >
                            <IconExternal class="h-3 w-3" />
                          </a>
                        </div>
                        <div class="mt-0.5 font-mono-code text-2xs text-fg-subtle">
                          {appr.ref} · {appr.sha} · @{appr.actor} ·{' '}
                          {appr.requestedAt}
                        </div>
                      </div>

                      <div class="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => props.onToggleComment(appr.id)}
                          class="rounded px-1.5 py-1 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                        >
                          Comment
                        </button>
                        <button
                          type="button"
                          disabled={busy()}
                          onClick={() =>
                            props.onHandleApproval(
                              props.repo.repo,
                              appr.runId,
                              appr.environmentId,
                              appr.environmentName,
                              'rejected',
                              appr.id,
                            )
                          }
                          class="rounded px-2 py-1 text-2xs text-danger hover:bg-danger-bg disabled:opacity-45 transition cursor-pointer"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          disabled={busy()}
                          onClick={() =>
                            props.onHandleApproval(
                              props.repo.repo,
                              appr.runId,
                              appr.environmentId,
                              appr.environmentName,
                              'approved',
                              appr.id,
                            )
                          }
                          class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1 text-2xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-45 transition cursor-pointer"
                        >
                          <IconCheck class="h-3 w-3" />
                          <span>Approve</span>
                        </button>
                      </div>
                    </div>

                    <Show when={commentOpen()}>
                      <input
                        type="text"
                        value={props.approvalComments[appr.id] ?? ''}
                        onInput={(e) =>
                          props.onApprovalCommentInput(
                            appr.id,
                            e.currentTarget.value,
                          )
                        }
                        placeholder="Optional review note recorded on GitHub..."
                        class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1 text-xs text-fg outline-none focus:border-accent"
                      />
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      </Show>

      {/* Environments */}
      <div>
        <div class="flex items-center justify-between border-b border-border bg-surface/45 px-4 py-1.5">
          <div class="flex items-center gap-1.5">
            <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
              Environments
            </span>
            <span class="rounded bg-surface-2 px-1.5 py-px font-mono-code text-[10px] text-fg-muted tabular-nums">
              {props.repo.environments.length}
            </span>
          </div>
        </div>
        <Show
          when={props.repo.environments.length > 0}
          fallback={
            <div class="px-4 py-3 text-xs text-fg-subtle">
              No GitHub environments configured yet.
            </div>
          }
        >
          <div class="divide-y divide-border">
            <For each={props.repo.environments}>
              {(env) => {
                const st = () => STATE_DOT[env.state];
                const isCurrentBranch = () =>
                  Boolean(
                    props.repo.currentBranch &&
                      env.ref &&
                      env.ref.toLowerCase() ===
                        props.repo.currentBranch.toLowerCase(),
                  );
                return (
                  <div
                    class={`group border-l-2 px-4 py-2.5 transition ${
                      isCurrentBranch()
                        ? 'border-l-accent bg-surface/35 hover:bg-surface/55'
                        : 'border-l-transparent hover:bg-surface/35'
                    }`}
                  >
                    <div class="flex items-center justify-between gap-2">
                      <div class="flex items-center gap-2 min-w-0 flex-wrap">
                        <span
                          title={st().label}
                          class={`h-2 w-2 rounded-full shrink-0 ${st().dot}`}
                        />
                        <span class="text-sm font-semibold text-fg">
                          {env.name}
                        </span>
                        <Show when={env.provider === 'jenkins'}>
                          <span class="rounded border border-border bg-surface px-1.5 py-px font-mono-code text-[10px] text-fg-subtle">
                            Jenkins
                          </span>
                        </Show>
                        <Show when={env.protected}>
                          <span
                            title="Protected environment"
                            class="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-px text-[10px] text-fg-subtle"
                          >
                            <IconShield class="h-2.5 w-2.5" />
                            <span>Protected</span>
                          </span>
                        </Show>
                        <Show when={isCurrentBranch()}>
                          <span class="rounded border border-info-border/60 bg-info-bg/50 px-1.5 py-px font-mono-code text-[10px] font-medium text-info">
                            this branch
                          </span>
                        </Show>
                      </div>

                      <div class="flex items-center gap-1.5 shrink-0 text-xs">
                        <Show
                          when={
                            env.provider === 'jenkins'
                              ? props.repo.workflows.find(
                                  (w) =>
                                    w.provider === 'jenkins' &&
                                    w.environment === env.name &&
                                    (w.recentArtifacts?.length ?? 0) > 0,
                                )
                              : undefined
                          }
                        >
                          {(jWf) => {
                            const art = () => jWf().recentArtifacts![0];
                            return (
                              <button
                                type="button"
                                title={`Deploy existing artifact #${art().number}${art().branch ? ` (${art().branch})` : ''}`}
                                onClick={() =>
                                  props.onOpenComposer({
                                    repo: props.repo,
                                    environment: env.name,
                                    workflowPath: jWf().path,
                                    ref:
                                      art().branch ||
                                      props.repo.currentBranch ||
                                      env.ref,
                                    jenkinsStrategy: 'deploy_artifact',
                                    artifactBuildNumber: String(art().number),
                                  })
                                }
                                class="rounded border border-info-border/50 bg-info-bg/35 px-2 py-0.5 font-mono-code text-2xs font-medium text-info opacity-85 group-hover:opacity-100 group-focus-within:opacity-100 hover:brightness-110 transition cursor-pointer"
                              >
                                Deploy #{art().number}
                              </button>
                            );
                          }}
                        </Show>
                        <button
                          type="button"
                          onClick={() => {
                            const jWf = props.repo.workflows.find(
                              (w) =>
                                w.provider === 'jenkins' &&
                                w.environment === env.name,
                            );
                            props.onOpenComposer({
                              repo: props.repo,
                              environment: env.name,
                              workflowPath: jWf?.path,
                              ref: props.repo.currentBranch || env.ref,
                            });
                          }}
                          class="rounded border border-border bg-canvas px-2 py-0.5 text-2xs font-medium text-fg-muted opacity-80 group-hover:opacity-100 group-focus-within:opacity-100 hover:border-border-strong hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                        >
                          Deploy
                        </button>
                        <Show when={safeExternalUrl(env.url)}>
                          <a
                            href={safeExternalUrl(env.url)}
                            target="_blank"
                            rel="noreferrer"
                            title={env.url}
                            class="inline-flex items-center gap-1 rounded border border-info-border/50 bg-info-bg/35 px-2 py-0.5 text-2xs font-medium text-info hover:brightness-110 transition"
                          >
                            <span>Live</span>
                            <IconExternal class="h-3 w-3" />
                          </a>
                        </Show>
                      </div>
                    </div>

                    <div class="mt-1.5 flex items-center justify-between gap-2 pl-4">
                      <div class="flex items-center gap-1.5 min-w-0">
                        <Show when={env.ref}>
                          <span
                            class={`inline-flex items-center gap-1 rounded px-1.5 py-px font-mono-code text-2xs truncate ${
                              isCurrentBranch()
                                ? 'border border-info-border/50 bg-info-bg/35 text-info'
                                : 'bg-surface-2 text-fg-muted'
                            }`}
                          >
                            <IconGitBranch class="h-3 w-3 shrink-0" />
                            <span class="truncate">{env.ref}</span>
                          </span>
                        </Show>
                        <Show when={env.sha}>
                          <span class="rounded bg-surface-2/70 px-1.5 py-px font-mono-code text-2xs text-fg-subtle tabular-nums shrink-0">
                            {env.sha}
                          </span>
                        </Show>
                      </div>
                      <div class="flex items-center gap-1.5 shrink-0 text-2xs">
                        <Show when={env.actor}>
                          <span class="text-fg-muted">@{env.actor}</span>
                        </Show>
                        <Show when={env.actor && env.updatedAt}>
                          <span class="text-fg-subtle">·</span>
                        </Show>
                        <Show when={env.updatedAt}>
                          <span class="font-mono-code text-fg-subtle tabular-nums">
                            {env.updatedAt}
                          </span>
                        </Show>
                      </div>
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </>
  );
}
