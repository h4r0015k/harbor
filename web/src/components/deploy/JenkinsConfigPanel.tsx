import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import {
  discoverJenkinsMappings,
  fetchSecrets,
  jenkinsConfig,
  jenkinsConfigLoading,
  jenkinsJobs,
  jenkinsJobsLoading,
  loadJenkinsConfig,
  loadJenkinsJobs,
  openSecrets,
  saveJenkinsConfig,
  secrets,
  testJenkinsConnection,
} from '../../store/harborStore';
import type {
  JenkinsJobMapping,
  JenkinsTestResult,
  RepoDeployments,
} from '../../types';
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconKey,
  IconPlus,
  IconRotate,
  IconShield,
  IconTrash,
  IconX,
} from '../Icons';
import { isProdEnvName, splitRepoSlug } from './deployHelpers';

const ENV_PRESETS = ['dev', 'dev1', 'dev2', 'dev3', 'stg', 'prod'];

interface PipelineJobDraft {
  environment: string;
  jobPath: string;
  protected: boolean;
}

interface PipelineDraftGroup {
  id: string;
  pipelineName: string;
  buildJobPath: string;
  isStandalone: boolean;
  jobs: PipelineJobDraft[];
}

let groupSeq = 0;
function nextGroupId(): string {
  groupSeq += 1;
  return `grp-${groupSeq}`;
}

function mappingsToGroups(rows: JenkinsJobMapping[]): PipelineDraftGroup[] {
  const pipelineMap = new Map<string, PipelineDraftGroup>();
  const pipelineOrder: PipelineDraftGroup[] = [];
  const standaloneJobs: PipelineJobDraft[] = [];

  for (const row of rows) {
    const buildJob = (row.buildJobPath ?? '').trim();
    const pipelineName = (row.pipelineName ?? '').trim();
    const jobDraft: PipelineJobDraft = {
      environment: row.environment ?? '',
      jobPath: row.jobPath ?? '',
      protected: Boolean(row.protected),
    };
    if (!buildJob && !pipelineName) {
      standaloneJobs.push(jobDraft);
      continue;
    }
    const key = (buildJob || pipelineName).toLowerCase();
    let grp = pipelineMap.get(key);
    if (!grp) {
      grp = {
        id: nextGroupId(),
        pipelineName,
        buildJobPath: buildJob,
        isStandalone: false,
        jobs: [],
      };
      pipelineMap.set(key, grp);
      pipelineOrder.push(grp);
    } else if (!grp.pipelineName && pipelineName) {
      grp.pipelineName = pipelineName;
    }
    grp.jobs.push(jobDraft);
  }

  if (standaloneJobs.length > 0) {
    pipelineOrder.push({
      id: nextGroupId(),
      pipelineName: '',
      buildJobPath: '',
      isStandalone: true,
      jobs: standaloneJobs,
    });
  }
  return pipelineOrder;
}

function groupsToMappings(groups: PipelineDraftGroup[]): JenkinsJobMapping[] {
  const out: JenkinsJobMapping[] = [];
  for (const grp of groups) {
    const buildJob = grp.isStandalone ? '' : grp.buildJobPath.trim();
    const pipelineName = grp.isStandalone ? '' : grp.pipelineName.trim();
    for (const job of grp.jobs) {
      out.push({
        environment: job.environment,
        jobPath: job.jobPath,
        ...(buildJob ? { buildJobPath: buildJob } : {}),
        ...(pipelineName ? { pipelineName } : {}),
        protected: job.protected,
      });
    }
  }
  return out;
}

function repoJobsToGroups(
  repoJobs: Record<string, JenkinsJobMapping[]> | undefined,
): Record<string, PipelineDraftGroup[]> {
  const out: Record<string, PipelineDraftGroup[]> = {};
  if (!repoJobs) return out;
  for (const [repo, rows] of Object.entries(repoJobs)) {
    out[repo] = mappingsToGroups(rows ?? []);
  }
  return out;
}

interface JenkinsConfigPanelProps {
  repos: RepoDeployments[];
  onClose: () => void;
  onSaved?: (msg: string) => void;
}

export function JenkinsConfigPanel(props: JenkinsConfigPanelProps) {
  const [secretId, setSecretId] = createSignal(jenkinsConfig().secretId ?? '');
  const [proxySecretId, setProxySecretId] = createSignal(
    jenkinsConfig().proxySecretId ?? '',
  );
  const [draftRepoGroups, setDraftRepoGroups] = createSignal<
    Record<string, PipelineDraftGroup[]>
  >(repoJobsToGroups(jenkinsConfig().repoJobs));
  const [selectedRepo, setSelectedRepo] = createSignal<string>('');
  const [customRepoInput, setCustomRepoInput] = createSignal('');
  const [addingRepo, setAddingRepo] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [testing, setTesting] = createSignal(false);
  const [discovering, setDiscovering] = createSignal(false);
  const [discoverMessage, setDiscoverMessage] = createSignal<string | null>(
    null,
  );
  const [expandedGroupIds, setExpandedGroupIds] = createSignal<string[]>([]);
  const [testResult, setTestResult] = createSignal<JenkinsTestResult | null>(
    null,
  );
  const [error, setError] = createSignal<string | null>(null);

  const repoChoices = createMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of props.repos) {
      if (r.repo && !seen.has(r.repo)) {
        seen.add(r.repo);
        out.push(r.repo);
      }
    }
    for (const repoName of Object.keys(draftRepoGroups())) {
      if (repoName && !seen.has(repoName)) {
        seen.add(repoName);
        out.push(repoName);
      }
    }
    return out;
  });

  createEffect(() => {
    const choices = repoChoices();
    if (!selectedRepo() && choices.length > 0) {
      setSelectedRepo(choices[0]);
    }
  });

  onMount(() => {
    if (secrets().length === 0) {
      void fetchSecrets();
    }
    void loadJenkinsConfig().then((cfg) => {
      setSecretId(cfg.secretId ?? '');
      setProxySecretId(cfg.proxySecretId ?? '');
      setDraftRepoGroups(repoJobsToGroups(cfg.repoJobs));
      if (cfg.secretId && jenkinsJobs().length === 0) {
        void loadJenkinsJobs(
          cfg.secretId,
          cfg.proxySecretId || undefined,
        ).catch(() => {});
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const selectedSecret = createMemo(() =>
    secrets().find((s) => s.id === secretId()),
  );

  const activeGroups = createMemo<PipelineDraftGroup[]>(() => {
    const repo = selectedRepo();
    if (!repo) return [];
    return draftRepoGroups()[repo] ?? [];
  });

  const countRepoJobs = (groups: PipelineDraftGroup[] | undefined): number => {
    if (!groups) return 0;
    let total = 0;
    for (const g of groups) {
      for (const j of g.jobs) {
        if (j.environment.trim() && j.jobPath.trim()) {
          total += 1;
        }
      }
    }
    return total;
  };

  const totalMappedCount = createMemo(() =>
    Object.values(draftRepoGroups()).reduce(
      (sum, groups) => sum + countRepoJobs(groups),
      0,
    ),
  );

  const updateRepoGroups = (
    repo: string,
    updater: (groups: PipelineDraftGroup[]) => PipelineDraftGroup[],
  ) => {
    setDraftRepoGroups((prev) => ({
      ...prev,
      [repo]: updater([...(prev[repo] ?? [])]),
    }));
  };

  const toggleGroupExpanded = (groupId: string) => {
    setExpandedGroupIds((prev) =>
      prev.includes(groupId)
        ? prev.filter((id) => id !== groupId)
        : [...prev, groupId],
    );
  };

  const ensureGroupExpanded = (groupId: string) => {
    setExpandedGroupIds((prev) =>
      prev.includes(groupId) ? prev : [...prev, groupId],
    );
  };

  const handleAddPipeline = () => {
    const repo = selectedRepo();
    if (!repo) return;
    const newId = nextGroupId();
    updateRepoGroups(repo, (groups) => [
      ...groups,
      {
        id: newId,
        pipelineName: '',
        buildJobPath: '',
        isStandalone: false,
        jobs: [{ environment: '', jobPath: '', protected: false }],
      },
    ]);
    ensureGroupExpanded(newId);
  };

  const handleAddStandaloneJob = () => {
    const repo = selectedRepo();
    if (!repo) return;
    let targetId = '';
    updateRepoGroups(repo, (groups) => {
      const idx = groups.findIndex((g) => g.isStandalone);
      if (idx >= 0) {
        targetId = groups[idx].id;
        return groups.map((g, i) =>
          i === idx
            ? {
                ...g,
                jobs: [
                  ...g.jobs,
                  { environment: '', jobPath: '', protected: false },
                ],
              }
            : g,
        );
      }
      targetId = nextGroupId();
      return [
        ...groups,
        {
          id: targetId,
          pipelineName: '',
          buildJobPath: '',
          isStandalone: true,
          jobs: [{ environment: '', jobPath: '', protected: false }],
        },
      ];
    });
    if (targetId) ensureGroupExpanded(targetId);
  };

  const handleUpdateGroupMeta = (
    groupId: string,
    patch: Partial<Pick<PipelineDraftGroup, 'pipelineName' | 'buildJobPath'>>,
  ) => {
    const repo = selectedRepo();
    if (!repo) return;
    updateRepoGroups(repo, (groups) =>
      groups.map((g) => (g.id === groupId ? { ...g, ...patch } : g)),
    );
  };

  const handleRemoveGroup = (groupId: string) => {
    const repo = selectedRepo();
    if (!repo) return;
    updateRepoGroups(repo, (groups) => groups.filter((g) => g.id !== groupId));
    setExpandedGroupIds((prev) => prev.filter((id) => id !== groupId));
  };

  const handleAddLinkedJob = (groupId: string) => {
    const repo = selectedRepo();
    if (!repo) return;
    updateRepoGroups(repo, (groups) =>
      groups.map((g) =>
        g.id === groupId
          ? {
              ...g,
              jobs: [
                ...g.jobs,
                { environment: '', jobPath: '', protected: false },
              ],
            }
          : g,
      ),
    );
  };

  const handleUpdateLinkedJob = (
    groupId: string,
    jobIdx: number,
    patch: Partial<PipelineJobDraft>,
    autoProtect = false,
  ) => {
    const repo = selectedRepo();
    if (!repo) return;
    updateRepoGroups(repo, (groups) =>
      groups.map((g) => {
        if (g.id !== groupId) return g;
        return {
          ...g,
          jobs: g.jobs.map((job, idx) => {
            if (idx !== jobIdx) return job;
            const next = { ...job, ...patch };
            if (autoProtect && patch.environment !== undefined) {
              next.protected = isProdEnvName(patch.environment);
            }
            return next;
          }),
        };
      }),
    );
  };

  const handleRemoveLinkedJob = (groupId: string, jobIdx: number) => {
    const repo = selectedRepo();
    if (!repo) return;
    updateRepoGroups(repo, (groups) =>
      groups
        .map((g) => {
          if (g.id !== groupId) return g;
          return { ...g, jobs: g.jobs.filter((_, idx) => idx !== jobIdx) };
        })
        .filter((g) => g.jobs.length > 0),
    );
  };

  const handleAddCustomRepo = () => {
    const trimmed = customRepoInput().trim();
    if (!trimmed) return;
    setDraftRepoGroups((prev) =>
      prev[trimmed] ? prev : { ...prev, [trimmed]: [] },
    );
    setSelectedRepo(trimmed);
    setCustomRepoInput('');
    setAddingRepo(false);
  };

  const handleTest = async () => {
    const sid = secretId();
    const pid = proxySecretId() || undefined;
    if (!sid) return;
    setError(null);
    setTestResult(null);
    setTesting(true);
    try {
      const res = await testJenkinsConnection(sid, pid);
      setTestResult(res);
      if (res.ok) {
        void loadJenkinsJobs(sid, pid).catch(() => {});
      }
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Connection test failed',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleFetchJobs = async () => {
    const sid = secretId();
    const pid = proxySecretId() || undefined;
    if (!sid) return;
    setError(null);
    try {
      await loadJenkinsJobs(sid, pid);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to list Jenkins jobs',
      );
    }
  };

  const handleAutoDetect = async () => {
    const sid = secretId();
    const pid = proxySecretId() || undefined;
    if (!sid) return;
    setError(null);
    setDiscoverMessage(null);
    setDiscovering(true);
    try {
      const res = await discoverJenkinsMappings(sid, repoChoices(), pid);
      let addedCount = 0;
      const next: Record<string, PipelineDraftGroup[]> = {};
      const curGroups = draftRepoGroups();
      for (const [repoName, grpList] of Object.entries(curGroups)) {
        next[repoName] = grpList;
      }

      for (const [repoName, discovered] of Object.entries(res.repoJobs ?? {})) {
        const existing = groupsToMappings(curGroups[repoName] ?? []);
        for (const item of discovered) {
          const envVal = item.environment.trim();
          const jobVal = item.jobPath.trim();
          const buildVal = item.buildJobPath?.trim() || undefined;
          const pipeVal = item.pipelineName?.trim() || undefined;
          const jobKey = jobVal.toLowerCase();
          const matchIdx = existing.findIndex(
            (cur) => cur.jobPath.trim().toLowerCase() === jobKey,
          );
          if (matchIdx === -1) {
            existing.push({
              environment: envVal,
              jobPath: jobVal,
              buildJobPath: buildVal,
              pipelineName: pipeVal,
              protected: Boolean(item.protected),
            });
            addedCount++;
          } else {
            existing[matchIdx] = {
              ...existing[matchIdx],
              environment: envVal,
              buildJobPath: existing[matchIdx].buildJobPath?.trim() || buildVal,
              pipelineName:
                pipeVal || existing[matchIdx].pipelineName?.trim() || undefined,
              protected: existing[matchIdx].protected || Boolean(item.protected),
            };
          }
        }
        next[repoName] = mappingsToGroups(existing);
      }
      setDraftRepoGroups(next);
      if (!selectedRepo()) {
        const firstRepo = Object.keys(next)[0];
        if (firstRepo) setSelectedRepo(firstRepo);
      }
      const total = res.matchedCount || addedCount;
      setDiscoverMessage(
        total > 0
          ? `Auto-detected ${total} environment job${total === 1 ? '' : 's'} — review and click Save`
          : 'No matching Jenkins deploy jobs found for these repos',
      );
      void loadJenkinsJobs(sid, pid).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto-detect failed');
    } finally {
      setDiscovering(false);
    }
  };

  const handleSave = async (e: SubmitEvent) => {
    e.preventDefault();
    setError(null);

    const cleanedRepoJobs: Record<string, JenkinsJobMapping[]> = {};
    for (const [repo, groups] of Object.entries(draftRepoGroups())) {
      const repoKey = repo.trim();
      if (!repoKey) continue;
      const flattened = groupsToMappings(groups);
      const validRows: JenkinsJobMapping[] = [];
      for (const row of flattened) {
        const env = row.environment.trim();
        const job = row.jobPath.trim();
        const buildJob = row.buildJobPath?.trim() || undefined;
        const pipelineName = row.pipelineName?.trim() || undefined;
        if (!env && !job) continue;
        if (!env || !job) {
          setError(
            `Complete both environment and Jenkins job path for ${repoKey}`,
          );
          setSelectedRepo(repoKey);
          return;
        }
        validRows.push({
          environment: env,
          jobPath: job,
          ...(buildJob ? { buildJobPath: buildJob } : {}),
          ...(pipelineName ? { pipelineName } : {}),
          protected: Boolean(row.protected),
        });
      }
      if (validRows.length > 0) {
        cleanedRepoJobs[repoKey] = validRows;
      }
    }

    setSaving(true);
    try {
      await saveJenkinsConfig({
        secretId: secretId(),
        proxySecretId: proxySecretId() || undefined,
        repoJobs: cleanedRepoJobs,
      });
      props.onSaved?.('Saved Jenkins configuration');
      props.onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to save Jenkins config',
      );
    } finally {
      setSaving(false);
    }
  };

  const renderJobRow = (
    groupId: string,
    job: PipelineJobDraft,
    idx: number,
  ) => (
    <div class="space-y-1.5">
      <div class="flex items-center gap-1.5">
        <input
          type="text"
          value={job.environment}
          onInput={(e) =>
            handleUpdateLinkedJob(
              groupId,
              idx,
              { environment: e.currentTarget.value },
              true,
            )
          }
          placeholder="env (e.g. dev)"
          class="w-28 shrink-0 rounded border border-border-strong bg-canvas px-2 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
        />
        <input
          type="text"
          list="harbor-jenkins-job-suggestions"
          value={job.jobPath}
          onInput={(e) =>
            handleUpdateLinkedJob(groupId, idx, {
              jobPath: e.currentTarget.value,
            })
          }
          placeholder="deploy job (e.g. 1-restapi-deploy-to-dev)"
          class="min-w-0 flex-1 rounded border border-border-strong bg-canvas px-2 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
        />
        <button
          type="button"
          title={
            job.protected
              ? 'Protected environment (requires typing env name)'
              : 'Mark environment as protected'
          }
          aria-pressed={Boolean(job.protected)}
          onClick={() =>
            handleUpdateLinkedJob(groupId, idx, { protected: !job.protected })
          }
          class={`shrink-0 rounded border p-1 transition cursor-pointer ${
            job.protected
              ? 'border-warn-border bg-warn-bg text-warn'
              : 'border-border bg-canvas text-fg-subtle hover:border-border-strong hover:text-fg'
          }`}
        >
          <IconShield class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="Remove job"
          onClick={() => handleRemoveLinkedJob(groupId, idx)}
          class="shrink-0 rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
        >
          <IconTrash class="h-3.5 w-3.5" />
        </button>
      </div>

      <Show when={!job.environment.trim()}>
        <div class="flex flex-wrap items-center gap-1">
          <span class="text-[10px] text-fg-subtle mr-0.5">Presets:</span>
          <For each={ENV_PRESETS}>
            {(preset) => (
              <button
                type="button"
                onClick={() =>
                  handleUpdateLinkedJob(
                    groupId,
                    idx,
                    { environment: preset },
                    true,
                  )
                }
                class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
              >
                {preset}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );

  return (
    <form
      onSubmit={handleSave}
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
          <span class="font-semibold text-fg truncate">Jenkins setup</span>
        </div>
        <Show when={selectedSecret()?.url || jenkinsConfig().serverUrl}>
          {(url) => (
            <span class="font-mono-code text-2xs text-fg-subtle truncate max-w-[180px]">
              {url()}
            </span>
          )}
        </Show>
      </div>

      {/* Body */}
      <div class="flex-1 overflow-y-auto divide-y divide-border text-xs select-text">
        <Show when={error()}>
          {(err) => (
            <div
              role="alert"
              class="m-3 flex items-center justify-between gap-2 rounded border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
            >
              <span class="min-w-0 break-words">{err()}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setError(null)}
                class="shrink-0 rounded p-0.5 text-danger/80 hover:bg-canvas hover:text-danger transition cursor-pointer"
              >
                <IconX class="h-3 w-3" />
              </button>
            </div>
          )}
        </Show>

        {/* Section 1: Credentials (Harbor Vault) */}
        <div class="px-4 py-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
              Jenkins credential (Vault)
            </span>
            <button
              type="button"
              onClick={() => openSecrets()}
              class="inline-flex items-center gap-1 text-2xs text-accent hover:underline cursor-pointer"
            >
              <IconKey class="h-3 w-3" />
              <span>Manage in Secrets</span>
            </button>
          </div>

          <div class="flex items-center gap-2">
            <select
              value={secretId()}
              disabled={jenkinsConfigLoading()}
              onChange={(e) => {
                setSecretId(e.currentTarget.value);
                setTestResult(null);
              }}
              class="min-w-0 flex-1 rounded border border-border-strong bg-surface px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
            >
              <option value="">Select a Vault secret…</option>
              <For each={secrets()}>
                {(sec) => (
                  <option value={sec.id}>
                    {sec.key}
                    {sec.username ? ` · ${sec.username}` : ''}
                    {sec.url ? ` · ${sec.url}` : ' (missing URL)'}
                  </option>
                )}
              </For>
            </select>

            <button
              type="button"
              disabled={!secretId() || testing()}
              onClick={() => void handleTest()}
              class="inline-flex shrink-0 items-center gap-1 rounded border border-border-strong bg-surface px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-2 disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <Show when={testing()}>
                <IconRotate class="h-3 w-3 animate-spin" />
              </Show>
              <span>{testing() ? 'Testing…' : 'Test'}</span>
            </button>
          </div>

          <p class="text-2xs text-fg-subtle leading-relaxed">
            Uses your encrypted Vault entry:{' '}
            <code class="font-mono-code text-fg-muted">url</code> (Jenkins base
            URL), <code class="font-mono-code text-fg-muted">username</code>,
            and <code class="font-mono-code text-fg-muted">value</code> (
            {proxySecretId() ? 'Jenkins password' : 'API token or password'}).
          </p>

          <label class="block space-y-1 pt-1">
            <span class="text-2xs text-fg-muted">
              Reverse proxy auth (optional)
            </span>
            <select
              value={proxySecretId()}
              disabled={jenkinsConfigLoading()}
              onChange={(e) => {
                setProxySecretId(e.currentTarget.value);
                setTestResult(null);
              }}
              class="w-full rounded border border-border bg-surface px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
            >
              <option value="">None (direct Jenkins)</option>
              <For each={secrets()}>
                {(sec) => (
                  <option value={sec.id}>
                    {sec.key}
                    {sec.username ? ` · ${sec.username}` : ' (missing username)'}
                  </option>
                )}
              </For>
            </select>
            <p class="text-[11px] text-fg-subtle leading-relaxed">
              For Jenkins behind nginx Basic Auth: pick the proxy Vault entry
              and Harbor will log into Jenkins via session cookie.
            </p>
          </label>

          <Show
            when={
              selectedSecret() &&
              (!selectedSecret()!.url || !selectedSecret()!.username)
            }
          >
            <div class="rounded border border-warn-border bg-warn-bg/50 px-2.5 py-1.5 text-2xs text-warn">
              Selected secret is missing{' '}
              {!selectedSecret()!.url && !selectedSecret()!.username
                ? 'URL and username'
                : !selectedSecret()!.url
                  ? 'Jenkins URL'
                  : 'username'}
              . Update it in Secrets before testing.
            </div>
          </Show>

          <Show when={testResult()}>
            {(res) => (
              <div
                class={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-2xs ${
                  res().ok
                    ? 'border-ok-border bg-ok-bg text-ok'
                    : 'border-danger-border bg-danger-bg text-danger'
                }`}
              >
                <Show when={res().ok} fallback={<IconX class="h-3 w-3 shrink-0" />}>
                  <IconCheck class="h-3 w-3 shrink-0" />
                </Show>
                <span class="min-w-0 truncate">
                  {res().ok
                    ? `Connected${res().url ? ` · ${res().url}` : ''}${res().nodeName ? ` (${res().nodeName})` : ''}`
                    : res().error || 'Connection failed'}
                </span>
              </div>
            )}
          </Show>
        </div>

        {/* Section 2: Repo -> Pipelines & Linked Environment Jobs */}
        <div class="px-4 py-3.5 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
              Environment pipelines
            </span>
            <div class="flex items-center gap-2">
              <Show when={secretId()}>
                <button
                  type="button"
                  disabled={discovering()}
                  onClick={() => void handleAutoDetect()}
                  title="Scan Jenkins jobs and auto-fill pipeline & environment mappings"
                  class="inline-flex items-center gap-1 rounded border border-border-strong bg-surface px-2 py-0.5 text-2xs font-medium text-fg hover:bg-surface-2 disabled:opacity-45 transition cursor-pointer"
                >
                  <Show when={discovering()}>
                    <IconRotate class="h-3 w-3 animate-spin" />
                  </Show>
                  <span>{discovering() ? 'Scanning…' : 'Auto-detect'}</span>
                </button>
                <button
                  type="button"
                  disabled={jenkinsJobsLoading()}
                  onClick={() => void handleFetchJobs()}
                  title="Refresh Jenkins job suggestions"
                  class="inline-flex items-center gap-1 text-2xs text-fg-muted hover:text-fg disabled:opacity-45 cursor-pointer"
                >
                  <IconRotate
                    class={`h-3 w-3 ${jenkinsJobsLoading() ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {jenkinsJobs().length > 0
                      ? `${jenkinsJobs().length} jobs`
                      : 'Fetch jobs'}
                  </span>
                </button>
              </Show>
              <button
                type="button"
                onClick={() => setAddingRepo((v) => !v)}
                class="inline-flex items-center gap-1 text-2xs text-accent hover:underline cursor-pointer"
              >
                <IconPlus class="h-3 w-3" />
                <span>Add repo</span>
              </button>
            </div>
          </div>

          <Show when={discoverMessage()}>
            {(msg) => (
              <div class="flex items-center justify-between gap-2 rounded border border-info-border/60 bg-info-bg/40 px-2.5 py-1.5 text-2xs text-info">
                <span class="min-w-0 truncate">{msg()}</span>
                <button
                  type="button"
                  aria-label="Dismiss auto-detect notice"
                  onClick={() => setDiscoverMessage(null)}
                  class="shrink-0 rounded p-0.5 text-info/80 hover:bg-canvas hover:text-info cursor-pointer"
                >
                  <IconX class="h-3 w-3" />
                </button>
              </div>
            )}
          </Show>

          <Show when={addingRepo()}>
            <div class="flex items-center gap-1.5">
              <input
                type="text"
                value={customRepoInput()}
                onInput={(e) => setCustomRepoInput(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomRepo();
                  }
                }}
                placeholder="owner/repo (e.g. org/restapi)"
                class="min-w-0 flex-1 rounded border border-border-strong bg-surface px-2.5 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
              />
              <button
                type="button"
                onClick={() => handleAddCustomRepo()}
                class="rounded bg-surface-2 px-2.5 py-1 text-xs font-medium text-fg hover:bg-border transition cursor-pointer"
              >
                Add
              </button>
            </div>
          </Show>

          <Show
            when={repoChoices().length > 0}
            fallback={
              <div class="rounded border border-border bg-surface/40 px-3 py-3 text-2xs text-fg-subtle">
                No repositories attached to this session yet. Use{' '}
                <span class="font-medium text-fg-muted">+ Add repo</span> above
                to map Jenkins pipelines to a repository slug.
              </div>
            }
          >
            <div class="flex flex-wrap gap-1.5">
              <For each={repoChoices()}>
                {(repoName) => {
                  const shortName = () => splitRepoSlug(repoName).name;
                  const count = () => countRepoJobs(draftRepoGroups()[repoName]);
                  return (
                    <button
                      type="button"
                      title={repoName}
                      onClick={() => setSelectedRepo(repoName)}
                      class={`inline-flex items-center gap-1.5 rounded border px-2 py-1 font-mono-code text-2xs transition cursor-pointer ${
                        selectedRepo() === repoName
                          ? 'border-accent bg-surface-2 text-fg font-medium'
                          : 'border-border bg-surface/40 text-fg-muted hover:border-border-strong hover:text-fg'
                      }`}
                    >
                      <span class="truncate max-w-[220px]">{shortName()}</span>
                      <Show when={count() > 0}>
                        <span class="rounded bg-canvas px-1 text-[10px] text-fg-subtle tabular-nums">
                          {count()}
                        </span>
                      </Show>
                    </button>
                  );
                }}
              </For>
            </div>

            <datalist id="harbor-jenkins-job-suggestions">
              <For each={jenkinsJobs()}>
                {(job) => <option value={job.fullName} />}
              </For>
            </datalist>

            <div class="space-y-2.5">
              <Show
                when={activeGroups().length > 0}
                fallback={
                  <div class="rounded border border-dashed border-border px-3 py-3 text-center text-2xs text-fg-subtle">
                    No Jenkins pipelines mapped for{' '}
                    <code class="font-mono-code text-fg-muted">
                      {selectedRepo()}
                    </code>{' '}
                    yet.
                  </div>
                }
              >
                <For each={activeGroups()}>
                  {(group) => {
                    const isExpanded = () =>
                      expandedGroupIds().includes(group.id);
                    const envNames = () =>
                      group.jobs
                        .map((j) => j.environment.trim())
                        .filter(Boolean);
                    const titleLabel = () =>
                      group.isStandalone
                        ? 'Standalone jobs'
                        : group.pipelineName.trim() ||
                          group.buildJobPath.trim() ||
                          'Unnamed pipeline';

                    return (
                      <div class="rounded border border-border bg-surface/40 overflow-hidden">
                        {/* Collapsible Pipeline Header (shows clean Jenkins View name + env badges) */}
                        <div class="flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-surface-2/40 transition">
                          <button
                            type="button"
                            onClick={() => toggleGroupExpanded(group.id)}
                            aria-expanded={isExpanded()}
                            class="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                          >
                            <Show
                              when={isExpanded()}
                              fallback={
                                <IconChevronRight class="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                              }
                            >
                              <IconChevronDown class="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                            </Show>
                            <span class="font-mono-code text-xs font-medium text-fg truncate">
                              {titleLabel()}
                            </span>
                            <div class="flex flex-wrap items-center gap-1 shrink-0">
                              <For each={envNames()}>
                                {(envName) => (
                                  <span class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-muted">
                                    {envName}
                                  </span>
                                )}
                              </For>
                            </div>
                          </button>

                          <div class="flex items-center gap-1.5 shrink-0">
                            <Show
                              when={!group.isStandalone && group.buildJobPath.trim()}
                            >
                              <span class="rounded border border-info-border/50 bg-info-bg/40 px-1.5 py-0.5 font-mono-code text-[10px] text-info">
                                auto-chain
                              </span>
                            </Show>
                            <button
                              type="button"
                              aria-label={
                                group.isStandalone
                                  ? 'Remove standalone jobs'
                                  : 'Remove pipeline'
                              }
                              title={
                                group.isStandalone
                                  ? 'Remove standalone jobs'
                                  : 'Remove pipeline and its linked jobs'
                              }
                              onClick={() => handleRemoveGroup(group.id)}
                              class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
                            >
                              <IconTrash class="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Expanded Pipeline Details & Linked Jobs */}
                        <Show when={isExpanded()}>
                          <div class="border-t border-border/70 bg-canvas/40 px-2.5 py-2.5 space-y-2.5">
                            <Show when={!group.isStandalone}>
                              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                <label class="space-y-1">
                                  <span class="text-[10px] font-medium uppercase tracking-wider text-fg-subtle">
                                    Pipeline view name
                                  </span>
                                  <input
                                    type="text"
                                    value={group.pipelineName}
                                    onInput={(e) =>
                                      handleUpdateGroupMeta(group.id, {
                                        pipelineName: e.currentTarget.value,
                                      })
                                    }
                                    placeholder="e.g. cp-junomoney-restapi-feature-pipeline"
                                    class="w-full rounded border border-border-strong bg-canvas px-2 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
                                  />
                                </label>
                                <label class="space-y-1">
                                  <span class="text-[10px] font-medium uppercase tracking-wider text-fg-subtle">
                                    Artifact build job
                                  </span>
                                  <input
                                    type="text"
                                    list="harbor-jenkins-job-suggestions"
                                    value={group.buildJobPath}
                                    onInput={(e) =>
                                      handleUpdateGroupMeta(group.id, {
                                        buildJobPath: e.currentTarget.value,
                                      })
                                    }
                                    placeholder="e.g. cp-junomoney-restapi-feature-artifact"
                                    class="w-full rounded border border-border-strong bg-canvas px-2 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
                                  />
                                </label>
                              </div>
                            </Show>

                            <div
                              class={`space-y-1.5 ${
                                group.isStandalone
                                  ? ''
                                  : 'ml-1.5 border-l-2 border-border/80 pl-3'
                              }`}
                            >
                              <For each={group.jobs}>
                                {(job, idx) => renderJobRow(group.id, job, idx())}
                              </For>

                              <button
                                type="button"
                                onClick={() => handleAddLinkedJob(group.id)}
                                class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                              >
                                <IconPlus class="h-3 w-3" />
                                <span>
                                  {group.isStandalone
                                    ? 'Add job'
                                    : 'Add linked job'}
                                </span>
                              </button>
                            </div>
                          </div>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </Show>

              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleAddPipeline()}
                  class="inline-flex items-center gap-1 rounded border border-border bg-surface/60 px-2.5 py-1 text-xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                >
                  <IconPlus class="h-3 w-3" />
                  <span>Add pipeline</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddStandaloneJob()}
                  class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-fg-subtle hover:border-border-strong hover:text-fg transition cursor-pointer"
                >
                  <IconPlus class="h-3 w-3" />
                  <span>Add standalone job</span>
                </button>
              </div>
            </div>
          </Show>
        </div>
      </div>

      {/* Sticky Footer */}
      <div class="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-4 py-2.5 text-xs">
        <span class="font-mono-code text-2xs text-fg-subtle truncate">
          {totalMappedCount() > 0
            ? `${totalMappedCount()} job${totalMappedCount() === 1 ? '' : 's'} mapped`
            : 'No jobs mapped yet'}
        </span>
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
            disabled={saving()}
            class="inline-flex items-center gap-1.5 rounded bg-primary-bg px-3.5 py-1 font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer"
          >
            <IconCheck class="h-3 w-3" />
            <span>{saving() ? 'Saving…' : 'Save'}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
