import { For, Show } from 'solid-js';
import {
  activeDiffs,
  setReviewTab,
} from '../../store/harborStore';
import type {
  DeploymentEnvironment,
  RepoDeployments,
  WorkflowOption,
} from '../../types';
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconPlay,
  IconShield,
  IconX,
} from '../Icons';
import {
  type MultiRepoDispatchPlan,
  STATE_DOT,
} from './deployHelpers';

export interface DeployComposerDrawerProps {
  allRepos: RepoDeployments[];
  composerRepoObj: RepoDeployments;
  selectedComposerRepos: RepoDeployments[];
  isMultiRepoDispatch: boolean;
  composerIntent: 'deploy' | 'rollback';
  composerEnvironments: DeploymentEnvironment[];
  targetEnvName: string;
  selectedEnvObj: DeploymentEnvironment | undefined;
  activeWorkflowObj: WorkflowOption | undefined;
  triggerMode: 'workflow' | 'deployment';
  workflowPath: string;
  deployEnv: string;
  deployRef: string;
  workflowInputs: Record<string, string>;
  visibleWorkflowInputs: NonNullable<WorkflowOption['inputs']>;
  jenkinsStrategy: 'build_and_deploy' | 'build_only' | 'deploy_artifact';
  isTwoStageJenkins: boolean;
  artifactBuildNumber: string;
  parsedArtifactBuildNum: number;
  deployDescription: string;
  advancedOpen: boolean;
  prodConfirm: string;
  isProtectedTarget: boolean;
  isProdConfirmed: boolean;
  blockingIssueCount: number;
  canDispatch: boolean;
  primaryCtaLabel: string;
  quickRefs: string[];
  multiRepoPlans: MultiRepoDispatchPlan[];
  actionError: string | null;
  onDismissActionError: () => void;
  onMountRefInput: (el: HTMLInputElement) => void;
  onClose: () => void;
  onSubmit: (e: SubmitEvent) => void;
  onSubmitDispatch: () => void;
  onSelectAllRepos: () => void;
  onToggleRepo: (repo: RepoDeployments) => void;
  onSelectEnvironment: (envName: string) => void;
  onSetJenkinsStrategy: (
    s: 'build_and_deploy' | 'build_only' | 'deploy_artifact',
  ) => void;
  onSetArtifactBuildNumber: (val: string) => void;
  onPickQuickRef: (refName: string) => void;
  onDeployRefInput: (val: string) => void;
  onSelectWorkflow: (wf: WorkflowOption) => void;
  onUpdateWorkflowInput: (name: string, val: string) => void;
  onSetProdConfirm: (val: string) => void;
  onToggleAdvanced: () => void;
  onSetTriggerMode: (mode: 'workflow' | 'deployment') => void;
  onSetDeployEnv: (env: string) => void;
  onSetDeployDescription: (desc: string) => void;
  onJumpToTab: (tab: 'local' | 'issues') => void;
}

export function DeployComposerDrawer(props: DeployComposerDrawerProps) {
  return (
    <form
      onSubmit={(e) => props.onSubmit(e)}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && props.canDispatch) {
          e.preventDefault();
          props.onSubmitDispatch();
        }
      }}
      class="flex h-full flex-col min-h-0 bg-canvas"
    >
      {/* Sticky Sub-Header */}
      <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 text-xs">
        <div class="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => props.onClose()}
            title="Back to deployments (Esc)"
            class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer shrink-0"
          >
            <IconChevronLeft class="h-3.5 w-3.5" />
            <span>Back</span>
          </button>
          <span class="h-3.5 w-px bg-border shrink-0" />
          <span class="font-semibold text-fg truncate">
            {props.composerIntent === 'rollback'
              ? 'Rollback'
              : 'New deployment'}
          </span>
          <Show when={props.composerIntent === 'rollback'}>
            <span class="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono-code text-2xs text-fg-muted shrink-0">
              rollback
            </span>
          </Show>
        </div>
        <span class="font-mono-code text-2xs text-fg-subtle truncate">
          {props.isMultiRepoDispatch
            ? `${props.selectedComposerRepos.length} repositories`
            : props.composerRepoObj.repo}
        </span>
      </div>

      {/* Scrollable Form Body */}
      <div class="flex-1 overflow-y-auto divide-y divide-border text-xs select-text">
        <Show when={props.actionError}>
          {(err) => (
            <div
              role="alert"
              class="m-3 flex items-center justify-between gap-2 rounded border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
            >
              <span class="min-w-0 break-words">{err()}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => props.onDismissActionError()}
                class="shrink-0 rounded p-0.5 text-danger/80 hover:bg-canvas hover:text-danger transition cursor-pointer"
              >
                <IconX class="h-3 w-3" />
              </button>
            </div>
          )}
        </Show>

        {/* Target Repo Picker (only when session spans multiple repos) */}
        <Show
          when={
            props.allRepos.length > 1 && props.composerIntent !== 'rollback'
          }
        >
          <div class="px-4 py-3.5 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                Repositories
              </span>
              <button
                type="button"
                onClick={() => props.onSelectAllRepos()}
                class={`rounded px-1.5 py-0.5 font-mono-code text-2xs transition cursor-pointer ${
                  props.selectedComposerRepos.length === props.allRepos.length
                    ? 'bg-surface-2 text-fg font-medium'
                    : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                }`}
              >
                All ({props.allRepos.length})
              </button>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <For each={props.allRepos}>
                {(r) => {
                  const selected = () =>
                    props.selectedComposerRepos.some(
                      (sel) => sel.repo === r.repo,
                    );
                  return (
                    <button
                      type="button"
                      onClick={() => props.onToggleRepo(r)}
                      class={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono-code transition cursor-pointer ${
                        selected()
                          ? 'border-accent bg-surface-2 text-fg font-medium'
                          : 'border-border bg-surface/40 text-fg-muted hover:border-border-strong hover:text-fg'
                      }`}
                    >
                      <Show when={selected()}>
                        <IconCheck class="h-3 w-3 text-accent shrink-0" />
                      </Show>
                      <span>{r.targetName}</span>
                    </button>
                  );
                }}
              </For>
            </div>
          </div>
        </Show>

        {/* Target Environment + Currently Live Context Strip */}
        <Show when={props.composerEnvironments.length > 0}>
          <div class="px-4 py-3.5 space-y-2.5">
            <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
              Target environment
            </div>
            <div class="flex flex-wrap gap-1.5">
              <For each={props.composerEnvironments}>
                {(env) => {
                  const active = () => props.targetEnvName === env.name;
                  return (
                    <button
                      type="button"
                      onClick={() => props.onSelectEnvironment(env.name)}
                      class={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 transition cursor-pointer ${
                        active()
                          ? 'border-accent bg-surface-2 text-fg font-medium'
                          : 'border-border bg-surface/40 text-fg-muted hover:border-border-strong hover:text-fg'
                      }`}
                    >
                      <span
                        class={`h-1.5 w-1.5 rounded-full ${STATE_DOT[env.state].dot}`}
                      />
                      <span>{env.name}</span>
                      <Show when={env.protected}>
                        <IconShield class="h-3 w-3 text-fg-subtle" />
                      </Show>
                    </button>
                  );
                }}
              </For>
            </div>

            <Show when={!props.isMultiRepoDispatch && props.selectedEnvObj}>
              {(env) => {
                const nextRef = () => props.deployRef.trim();
                const showDiff = () =>
                  Boolean(
                    nextRef() &&
                      nextRef() !== env().ref &&
                      nextRef() !== env().sha,
                  );
                const liveMeta = () =>
                  [env().ref, env().sha].filter(Boolean).join(' · ');
                return (
                  <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 rounded border border-border/70 bg-surface/70 px-2.5 py-1.5 font-mono-code text-2xs text-fg-subtle">
                    <span class="truncate">
                      Live: {liveMeta() || 'not deployed'}
                      <Show when={showDiff()}>
                        <span class="text-fg-muted"> → {nextRef()}</span>
                      </Show>
                    </span>
                    <span class="shrink-0">{env().updatedAt}</span>
                  </div>
                );
              }}
            </Show>
          </div>
        </Show>

        {/* 2-Stage Jenkins Pipeline Strategy */}
        <Show when={props.isTwoStageJenkins}>
          <div class="px-4 py-3.5 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                Pipeline stage
              </span>
              <span class="rounded border border-info-border/50 bg-info-bg/35 px-1.5 py-px font-mono-code text-[10px] text-info">
                {props.jenkinsStrategy === 'build_and_deploy'
                  ? '2-step auto-chain'
                  : props.jenkinsStrategy === 'build_only'
                    ? 'step 1 only'
                    : 'step 2 only'}
              </span>
            </div>

            <div
              class={`grid gap-1 rounded border border-border-strong bg-surface/50 p-1 ${
                props.isMultiRepoDispatch ? 'grid-cols-2' : 'grid-cols-3'
              }`}
            >
              <button
                type="button"
                onClick={() => props.onSetJenkinsStrategy('build_and_deploy')}
                class={`rounded px-2 py-1.5 text-left transition cursor-pointer ${
                  props.jenkinsStrategy === 'build_and_deploy'
                    ? 'bg-surface-2 text-fg font-medium shadow-xs'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                <div class="text-xs truncate">Build &amp; deploy</div>
                <div class="text-[10px] text-fg-subtle truncate">
                  Auto-chain 1 → 2
                </div>
              </button>
              <button
                type="button"
                onClick={() => props.onSetJenkinsStrategy('build_only')}
                class={`rounded px-2 py-1.5 text-left transition cursor-pointer ${
                  props.jenkinsStrategy === 'build_only'
                    ? 'bg-surface-2 text-fg font-medium shadow-xs'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                <div class="text-xs truncate">Build only</div>
                <div class="text-[10px] text-fg-subtle truncate">
                  Step 1 · no deploy
                </div>
              </button>
              <Show when={!props.isMultiRepoDispatch}>
                <button
                  type="button"
                  onClick={() => props.onSetJenkinsStrategy('deploy_artifact')}
                  class={`rounded px-2 py-1.5 text-left transition cursor-pointer ${
                    props.jenkinsStrategy === 'deploy_artifact'
                      ? 'bg-surface-2 text-fg font-medium shadow-xs'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  <div class="text-xs truncate">Deploy artifact</div>
                  <div class="text-[10px] text-fg-subtle truncate">
                    Step 2 · existing #
                  </div>
                </button>
              </Show>
            </div>

            <Show
              when={
                !props.isMultiRepoDispatch &&
                props.jenkinsStrategy === 'deploy_artifact'
              }
              fallback={
                <Show
                  when={props.jenkinsStrategy === 'build_only'}
                  fallback={
                    <div class="rounded border border-border/70 bg-surface/70 px-2.5 py-2 space-y-1 font-mono-code text-2xs">
                      <div class="flex items-center gap-1.5 text-fg">
                        <span class="text-fg-subtle">1.</span>
                        <span class="truncate">
                          Build {props.activeWorkflowObj?.buildJobPath}
                        </span>
                      </div>
                      <div class="flex items-center gap-1.5 text-fg-muted">
                        <span class="text-fg-subtle">2.</span>
                        <span class="truncate">
                          Auto-deploy {props.activeWorkflowObj?.path}
                        </span>
                      </div>
                    </div>
                  }
                >
                  <div class="rounded border border-border/70 bg-surface/70 px-2.5 py-2 space-y-1 font-mono-code text-2xs">
                    <div class="flex items-center gap-1.5 text-fg">
                      <span class="text-fg-subtle">1.</span>
                      <span class="truncate">
                        Build {props.activeWorkflowObj?.buildJobPath}
                      </span>
                    </div>
                    <div class="text-[10px] text-fg-subtle">
                      Stops after artifact — does not auto-deploy
                    </div>
                  </div>
                </Show>
              }
            >
              <div class="space-y-2">
                <Show
                  when={
                    (props.activeWorkflowObj?.recentArtifacts?.length ?? 0) > 0
                  }
                >
                  <div class="divide-y divide-border rounded border border-border bg-surface/40 overflow-hidden">
                    <For each={props.activeWorkflowObj!.recentArtifacts}>
                      {(art) => {
                        const picked = () =>
                          props.parsedArtifactBuildNum === art.number;
                        return (
                          <button
                            type="button"
                            onClick={() =>
                              props.onSetArtifactBuildNumber(String(art.number))
                            }
                            class={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition cursor-pointer ${
                              picked()
                                ? 'bg-surface-2 text-fg'
                                : 'text-fg-muted hover:bg-surface/60 hover:text-fg'
                            }`}
                          >
                            <div class="flex items-center gap-2 min-w-0 font-mono-code text-2xs">
                              <span class="font-semibold text-fg shrink-0 tabular-nums">
                                #{art.number}
                              </span>
                              <Show when={art.branch}>
                                <span class="truncate">{art.branch}</span>
                              </Show>
                              <Show when={art.sha}>
                                <span class="rounded bg-canvas px-1 py-px text-[10px] text-fg-subtle shrink-0">
                                  {art.sha}
                                </span>
                              </Show>
                            </div>
                            <div class="flex items-center gap-1.5 shrink-0">
                              <span class="font-mono-code text-[10px] text-fg-subtle">
                                {art.createdAt}
                              </span>
                              <Show when={picked()}>
                                <IconCheck class="h-3 w-3 text-accent shrink-0" />
                              </Show>
                            </div>
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </Show>

                <label class="flex items-center gap-2">
                  <span class="text-2xs text-fg-muted shrink-0">
                    Artifact build #
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={props.artifactBuildNumber}
                    onInput={(e) =>
                      props.onSetArtifactBuildNumber(e.currentTarget.value)
                    }
                    placeholder="e.g. 2194"
                    class="min-w-0 flex-1 rounded border border-border-strong bg-surface px-2.5 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
                  />
                </label>
              </div>
            </Show>
          </div>
        </Show>

        {/* Git Ref + Quick Chips */}
        <Show
          when={
            !(
              props.isTwoStageJenkins &&
              props.jenkinsStrategy === 'deploy_artifact'
            )
          }
        >
          <div class="px-4 py-3.5 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <label
                for="deploy-ref-input"
                class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle"
              >
                Git ref
              </label>
              <div class="flex flex-wrap items-center justify-end gap-1">
                <For each={props.quickRefs}>
                  {(refName) => (
                    <button
                      type="button"
                      onClick={() => props.onPickQuickRef(refName)}
                      class={`rounded px-1.5 py-0.5 font-mono-code text-2xs transition cursor-pointer ${
                        props.deployRef.trim() === refName
                          ? 'bg-surface-2 text-fg font-medium'
                          : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                      }`}
                    >
                      {refName}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <input
              ref={(el) => props.onMountRefInput(el)}
              id="deploy-ref-input"
              type="text"
              value={props.deployRef}
              onInput={(e) => props.onDeployRefInput(e.currentTarget.value)}
              placeholder="branch, tag, or commit SHA"
              class="w-full rounded border border-border-strong bg-surface px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
            />
          </div>
        </Show>

        {/* Workflow Selector */}
        <Show
          when={
            !props.isMultiRepoDispatch &&
            props.triggerMode === 'workflow' &&
            props.composerRepoObj.workflows.length > 0
          }
        >
          <div class="px-4 py-3.5 space-y-1.5">
            <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
              Workflow / Job
            </div>
            <div class="divide-y divide-border rounded border border-border bg-surface/40 overflow-hidden">
              <For each={props.composerRepoObj.workflows}>
                {(wf) => {
                  const active = () => props.workflowPath === wf.path;
                  const isJenkins = () => wf.provider === 'jenkins';
                  return (
                    <button
                      type="button"
                      onClick={() => props.onSelectWorkflow(wf)}
                      class={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition cursor-pointer ${
                        active()
                          ? 'bg-surface-2 text-fg'
                          : 'text-fg-muted hover:bg-surface/60 hover:text-fg'
                      }`}
                    >
                      <div class="min-w-0">
                        <div class="flex items-center gap-1.5">
                          <span class="font-medium truncate">{wf.name}</span>
                          <span class="rounded border border-border bg-canvas px-1 py-px font-mono-code text-[10px] text-fg-subtle shrink-0">
                            {isJenkins() ? 'Jenkins' : 'GitHub'}
                          </span>
                        </div>
                        <div class="font-mono-code text-2xs text-fg-subtle truncate">
                          {wf.path}
                        </div>
                      </div>
                      <Show when={active()}>
                        <IconCheck class="h-3.5 w-3.5 text-accent shrink-0" />
                      </Show>
                    </button>
                  );
                }}
              </For>
            </div>
          </div>
        </Show>

        {/* Declared Workflow Inputs */}
        <Show
          when={
            !props.isMultiRepoDispatch &&
            props.triggerMode === 'workflow' &&
            props.visibleWorkflowInputs.length > 0
          }
        >
          <div class="px-4 py-3.5 space-y-2.5">
            <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
              Inputs
            </div>
            <For each={props.visibleWorkflowInputs}>
              {(spec) => {
                const checked = () => props.workflowInputs[spec.name] === 'true';
                return (
                  <Show
                    when={spec.type === 'boolean'}
                    fallback={
                      <div class="space-y-1">
                        <div class="flex items-center justify-between gap-2">
                          <span class="font-mono-code text-fg-muted">
                            {spec.name}
                          </span>
                          <Show when={spec.description}>
                            <span class="text-2xs text-fg-subtle text-right">
                              {spec.description}
                            </span>
                          </Show>
                        </div>
                        <Show
                          when={
                            spec.type === 'choice' &&
                            spec.options &&
                            spec.options.length <= 4
                          }
                          fallback={
                            <input
                              type="text"
                              value={props.workflowInputs[spec.name] ?? ''}
                              onInput={(e) =>
                                props.onUpdateWorkflowInput(
                                  spec.name,
                                  e.currentTarget.value,
                                )
                              }
                              placeholder={spec.default || spec.name}
                              class="w-full rounded border border-border-strong bg-surface px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
                            />
                          }
                        >
                          <div class="flex flex-wrap gap-1.5">
                            <For each={spec.options}>
                              {(opt) => {
                                const picked = () =>
                                  (props.workflowInputs[spec.name] ??
                                    spec.options![0]) === opt;
                                return (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      props.onUpdateWorkflowInput(
                                        spec.name,
                                        opt,
                                      )
                                    }
                                    class={`rounded border px-2.5 py-1 font-mono-code transition cursor-pointer ${
                                      picked()
                                        ? 'border-accent bg-surface-2 text-fg font-medium'
                                        : 'border-border bg-surface/40 text-fg-muted hover:border-border-strong'
                                    }`}
                                  >
                                    {opt}
                                  </button>
                                );
                              }}
                            </For>
                          </div>
                        </Show>
                      </div>
                    }
                  >
                    <div class="flex items-center justify-between gap-3 rounded border border-border bg-surface/40 px-3 py-2">
                      <div class="min-w-0">
                        <div class="font-mono-code text-fg">{spec.name}</div>
                        <Show when={spec.description}>
                          <div class="text-2xs text-fg-subtle">
                            {spec.description}
                          </div>
                        </Show>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={checked()}
                        aria-label={spec.name}
                        onClick={() =>
                          props.onUpdateWorkflowInput(
                            spec.name,
                            checked() ? 'false' : 'true',
                          )
                        }
                        class={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                          checked() ? 'bg-accent' : 'bg-border-strong'
                        }`}
                      >
                        <span
                          class={`inline-block h-3 w-3 rounded-full bg-canvas shadow-xs transition-transform ${
                            checked() ? 'translate-x-3.5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                  </Show>
                );
              }}
            </For>
          </div>
        </Show>

        {/* Multi-Repo Dispatch Plan Preview */}
        <Show when={props.isMultiRepoDispatch}>
          <div class="px-4 py-3.5 space-y-2">
            <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
              Dispatch plan ({props.multiRepoPlans.length})
            </div>
            <div class="divide-y divide-border rounded border border-border bg-surface/40 overflow-hidden">
              <For each={props.multiRepoPlans}>
                {(plan) => (
                  <div class="flex items-center justify-between gap-2 px-3 py-2">
                    <div class="min-w-0">
                      <div class="flex items-center gap-1.5">
                        <span class="font-mono-code font-medium text-fg truncate">
                          {plan.repoObj.targetName}
                        </span>
                        <span class="rounded border border-border bg-canvas px-1 py-px font-mono-code text-[10px] text-fg-subtle shrink-0">
                          {plan.wf?.provider === 'jenkins'
                            ? 'Jenkins'
                            : 'GitHub'}
                        </span>
                      </div>
                      <div class="font-mono-code text-2xs text-fg-subtle truncate">
                        {plan.wf?.name || 'GitHub Deployment'}
                      </div>
                    </div>
                    <span class="font-mono-code text-2xs text-fg-muted shrink-0">
                      {props.deployRef.trim() || 'no ref'}
                    </span>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>

        {/* Pre-Flight Checks & Protected Environment Confirmation */}
        <div class="px-4 py-3.5 space-y-2.5">
          <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
            Pre-flight checks
          </div>
          <div class="divide-y divide-border rounded border border-border bg-surface/40 overflow-hidden">
            <button
              type="button"
              onClick={() => {
                props.onJumpToTab('local');
                setReviewTab('local');
              }}
              class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-2/60 transition cursor-pointer"
            >
              <span class="flex items-center gap-2 text-fg">
                <span
                  class={`h-1.5 w-1.5 rounded-full ${
                    activeDiffs().length > 0 ? 'bg-warn' : 'bg-ok'
                  }`}
                />
                <span>Working tree</span>
              </span>
              <span class="inline-flex items-center gap-1.5 text-fg-muted">
                <span>
                  {activeDiffs().length > 0
                    ? `${activeDiffs().length} uncommitted file(s)`
                    : 'Clean'}
                </span>
                <IconChevronRight class="h-3 w-3 text-fg-subtle" />
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                props.onJumpToTab('issues');
                setReviewTab('issues');
              }}
              class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-2/60 transition cursor-pointer"
            >
              <span class="flex items-center gap-2 text-fg">
                <span
                  class={`h-1.5 w-1.5 rounded-full ${
                    props.blockingIssueCount > 0 ? 'bg-danger' : 'bg-ok'
                  }`}
                />
                <span>Blocking issues</span>
              </span>
              <span class="inline-flex items-center gap-1.5 text-fg-muted">
                <span>
                  {props.blockingIssueCount > 0
                    ? `${props.blockingIssueCount} critical/high open`
                    : '0 open'}
                </span>
                <IconChevronRight class="h-3 w-3 text-fg-subtle" />
              </span>
            </button>
          </div>

          <Show when={props.isProtectedTarget}>
            <div class="space-y-2 rounded-r border border-warn-border border-l-2 border-l-warn bg-warn-bg/50 px-3 py-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-fg">
                  Protected environment — type{' '}
                  <code class="font-mono-code font-semibold">
                    {props.targetEnvName}
                  </code>{' '}
                  to unlock
                </span>
                <Show when={props.isProdConfirmed}>
                  <IconCheck class="h-3.5 w-3.5 text-ok shrink-0" />
                </Show>
              </div>
              <input
                type="text"
                value={props.prodConfirm}
                onInput={(e) => props.onSetProdConfirm(e.currentTarget.value)}
                placeholder={props.targetEnvName}
                class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
              />
            </div>
          </Show>
        </div>

        {/* Collapsible Advanced Options */}
        <div class="px-4 py-3">
          <button
            type="button"
            onClick={() => props.onToggleAdvanced()}
            class="inline-flex items-center gap-1 text-2xs text-fg-subtle hover:text-fg transition cursor-pointer"
          >
            <Show
              when={props.advancedOpen}
              fallback={<IconChevronRight class="h-3 w-3" />}
            >
              <IconChevronDown class="h-3 w-3" />
            </Show>
            <span>Advanced options</span>
          </button>

          <Show when={props.advancedOpen}>
            <div class="mt-2.5 space-y-2.5 rounded border border-border bg-surface/40 p-3">
              <Show
                when={
                  !props.isMultiRepoDispatch &&
                  props.activeWorkflowObj?.provider !== 'jenkins'
                }
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="text-2xs text-fg-muted">Trigger API</span>
                  <div class="inline-flex rounded border border-border-strong bg-canvas p-0.5">
                    <button
                      type="button"
                      onClick={() => props.onSetTriggerMode('workflow')}
                      class={`rounded px-2 py-0.5 text-2xs transition cursor-pointer ${
                        props.triggerMode === 'workflow'
                          ? 'bg-surface-2 text-fg font-medium'
                          : 'text-fg-subtle hover:text-fg'
                      }`}
                    >
                      Workflow dispatch
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onSetTriggerMode('deployment')}
                      class={`rounded px-2 py-0.5 text-2xs transition cursor-pointer ${
                        props.triggerMode === 'deployment'
                          ? 'bg-surface-2 text-fg font-medium'
                          : 'text-fg-subtle hover:text-fg'
                      }`}
                    >
                      GitHub Deployment
                    </button>
                  </div>
                </div>
              </Show>

              <Show
                when={
                  !props.isMultiRepoDispatch &&
                  props.triggerMode === 'deployment'
                }
              >
                <label class="block space-y-1">
                  <span class="text-2xs text-fg-muted">
                    Custom environment name
                  </span>
                  <input
                    type="text"
                    value={props.deployEnv}
                    onInput={(e) => props.onSetDeployEnv(e.currentTarget.value)}
                    placeholder="staging"
                    class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
                  />
                </label>
              </Show>

              <label class="block space-y-1">
                <span class="text-2xs text-fg-muted">
                  Description (optional)
                </span>
                <input
                  type="text"
                  value={props.deployDescription}
                  onInput={(e) =>
                    props.onSetDeployDescription(e.currentTarget.value)
                  }
                  placeholder="Deploy from Harbor workbench"
                  class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1 text-xs text-fg outline-none focus:border-accent"
                />
              </label>
            </div>
          </Show>
        </div>
      </div>

      {/* Sticky Bottom Action Dock */}
      <div class="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-4 py-2.5 text-xs">
        <div class="min-w-0 truncate text-2xs">
          <Show
            when={props.isProtectedTarget && !props.isProdConfirmed}
            fallback={
              <span class="font-mono-code text-fg-subtle">
                {props.isMultiRepoDispatch
                  ? `${props.selectedComposerRepos.length} repos · ${
                      props.jenkinsStrategy === 'build_only' &&
                      props.isTwoStageJenkins
                        ? 'build'
                        : props.targetEnvName || 'deploy'
                    } · ${props.deployRef.trim() || 'no ref'}`
                  : props.isTwoStageJenkins &&
                      props.jenkinsStrategy === 'build_only'
                    ? `${props.activeWorkflowObj?.buildJobPath || 'artifact'} · ${props.deployRef.trim() || 'no ref'}`
                    : `${props.targetEnvName || 'deploy'} · ${
                        props.isTwoStageJenkins &&
                        props.jenkinsStrategy === 'deploy_artifact'
                          ? props.parsedArtifactBuildNum > 0
                            ? `artifact #${props.parsedArtifactBuildNum}`
                            : 'pick artifact build'
                          : props.deployRef.trim() || 'no ref'
                      }`}
              </span>
            }
          >
            <span class="text-warn">
              Confirm &quot;{props.targetEnvName}&quot; to unlock
            </span>
          </Show>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => props.onClose()}
            class="rounded border border-border px-3 py-1 text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!props.canDispatch}
            title="Dispatch (Ctrl+Enter)"
            class="inline-flex items-center gap-1.5 rounded bg-primary-bg px-3.5 py-1 font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer"
          >
            <IconPlay class="h-3 w-3" />
            <span>{props.primaryCtaLabel}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
