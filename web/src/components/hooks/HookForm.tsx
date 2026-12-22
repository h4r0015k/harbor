import { createEffect, createSignal, For, Show } from 'solid-js';
import { secrets } from '../../store/harborStore';
import type {
  ConnectorHook,
  CreateConnectorInput,
  HookDispatchMode,
  HookOutboundType,
} from '../../types';

export interface HookFormProps {
  editing: ConnectorHook | null;
  onCancel: () => void;
  onSave: (input: CreateConnectorInput, isEdit: boolean) => Promise<void>;
}

export function HookForm(props: HookFormProps) {
  const [id, setId] = createSignal('');
  const [name, setName] = createSignal('');
  const [defaultCwd, setDefaultCwd] = createSignal('');
  const [defaultMode, setDefaultMode] = createSignal<HookDispatchMode>('inbox');
  const [matchText, setMatchText] = createSignal('');
  const [outboundType, setOutboundType] =
    createSignal<HookOutboundType>('none');
  const [outboundTarget, setOutboundTarget] = createSignal('');
  const [selectedSecrets, setSelectedSecrets] = createSignal<string[]>([]);
  const [requireApproval, setRequireApproval] = createSignal(true);
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(() => {
    const hk = props.editing;
    if (hk) {
      setId(hk.id);
      setName(hk.name);
      setDefaultCwd(hk.defaultCwd);
      setDefaultMode(hk.defaultMode);
      setMatchText((hk.autoDispatchMatch ?? []).join(', '));
      setOutboundType(hk.outboundType);
      setOutboundTarget(hk.outboundTarget ?? '');
      setSelectedSecrets([...(hk.secretKeys ?? [])]);
      setRequireApproval(hk.requireApproval);
    } else {
      setId('');
      setName('');
      setDefaultCwd('');
      setDefaultMode('inbox');
      setMatchText('');
      setOutboundType('none');
      setOutboundTarget('');
      setSelectedSecrets([]);
      setRequireApproval(true);
    }
    setError(null);
  });

  const toggleSecretKey = (key: string) => {
    setSelectedSecrets((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const uniqueSecretKeys = () =>
    Array.from(new Set(secrets().map((s) => s.key))).sort();

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const cleanId = id().trim().toLowerCase();
    if (!props.editing && !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(cleanId)) {
      setError('Hook ID must start with a-z/0-9 and use a-z, 0-9, -, _ only');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const matchList = matchText()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await props.onSave(
        {
          id: cleanId,
          name: name().trim() || cleanId,
          defaultCwd: defaultCwd().trim(),
          defaultMode: defaultMode(),
          autoDispatchMatch: matchList,
          outboundType: outboundType(),
          outboundTarget:
            outboundType() === 'none' ? '' : outboundTarget().trim(),
          secretKeys: selectedSecrets(),
          requireApproval: requireApproval(),
        },
        Boolean(props.editing),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save hook');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      class="rounded-xl border border-border-strong bg-surface p-4 space-y-3"
    >
      <div class="flex items-center justify-between">
        <h3 class="text-xs font-semibold text-fg">
          {props.editing ? `Edit hook: ${props.editing.id}` : 'Register new hook'}
        </h3>
        <button
          type="button"
          onClick={() => props.onCancel()}
          class="text-xs text-fg-subtle hover:text-fg cursor-pointer"
        >
          Cancel
        </button>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="mb-1 block text-xs text-fg-subtle">Slug ID</label>
          <input
            type="text"
            disabled={Boolean(props.editing)}
            value={id()}
            onInput={(e) => setId(e.currentTarget.value)}
            placeholder="gchat, mail, zoho"
            class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 font-mono-code text-xs text-fg disabled:opacity-60 focus:border-border-strong focus:outline-none"
          />
        </div>
        <div>
          <label class="mb-1 block text-xs text-fg-subtle">Display name</label>
          <input
            type="text"
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="Work Google Chat"
            class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg focus:border-border-strong focus:outline-none"
          />
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="mb-1 block text-xs text-fg-subtle">
            Default session workspace
          </label>
          <input
            type="text"
            value={defaultCwd()}
            onInput={(e) => setDefaultCwd(e.currentTarget.value)}
            placeholder="/home/turbo/dev"
            class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
          />
        </div>
        <div>
          <label class="mb-1 block text-xs text-fg-subtle">
            Inbound routing mode
          </label>
          <select
            value={defaultMode()}
            onChange={(e) =>
              setDefaultMode(e.currentTarget.value as HookDispatchMode)
            }
            class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg focus:border-border-strong focus:outline-none"
          >
            <option value="inbox">Inbox queue (open manually)</option>
            <option value="dispatch">Auto-dispatch to Claude session</option>
          </select>
        </div>
      </div>

      <Show when={defaultMode() === 'dispatch'}>
        <div>
          <label class="mb-1 block text-xs text-fg-subtle">
            Auto-dispatch keyword/sender filter (optional, comma-separated —
            empty dispatches all)
          </label>
          <input
            type="text"
            value={matchText()}
            onInput={(e) => setMatchText(e.currentTarget.value)}
            placeholder="/claude, urgent, 500"
            class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
          />
        </div>
      </Show>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label class="mb-1 block text-xs text-fg-subtle">
            Outbound push handler
          </label>
          <select
            value={outboundType()}
            onChange={(e) =>
              setOutboundType(e.currentTarget.value as HookOutboundType)
            }
            class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg focus:border-border-strong focus:outline-none"
          >
            <option value="none">Inbound only</option>
            <option value="cli">Local CLI script (stdin/stdout JSON)</option>
            <option value="http">Local HTTP endpoint (POST JSON)</option>
          </select>
        </div>
        <Show when={outboundType() !== 'none'}>
          <div class="sm:col-span-2">
            <label class="mb-1 block text-xs text-fg-subtle">
              {outboundType() === 'cli' ? 'Shell command / script path' : 'HTTP URL'}
            </label>
            <input
              type="text"
              value={outboundTarget()}
              onInput={(e) => setOutboundTarget(e.currentTarget.value)}
              placeholder={
                outboundType() === 'cli'
                  ? '~/harbor-hooks/gchat-push.py'
                  : 'http://127.0.0.1:9101/push'
              }
              class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
            />
          </div>
        </Show>
      </div>

      <Show when={outboundType() !== 'none'}>
        <Show when={uniqueSecretKeys().length > 0}>
          <div>
            <label class="mb-1 block text-xs text-fg-subtle">
              Inject Harbor Vault secrets into outbound script/headers
            </label>
            <div class="flex flex-wrap gap-1.5">
              <For each={uniqueSecretKeys()}>
                {(key) => {
                  const active = () => selectedSecrets().includes(key);
                  return (
                    <button
                      type="button"
                      onClick={() => toggleSecretKey(key)}
                      class={`rounded border px-2 py-0.5 font-mono-code text-[11px] transition cursor-pointer ${
                        active()
                          ? 'border-accent bg-accent/15 text-fg'
                          : 'border-border bg-canvas text-fg-muted hover:text-fg'
                      }`}
                    >
                      {key}
                    </button>
                  );
                }}
              </For>
            </div>
          </div>
        </Show>

        <label class="flex items-center gap-2 text-xs text-fg-muted cursor-pointer">
          <input
            type="checkbox"
            checked={requireApproval()}
            onChange={(e) => setRequireApproval(e.currentTarget.checked)}
            class="rounded border-border-strong accent-accent"
          />
          <span>Require Harbor approval & preview before sending pushes</span>
        </label>
      </Show>

      <Show when={error()}>
        <p class="text-xs text-danger">{error()}</p>
      </Show>

      <div class="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={() => props.onCancel()}
          class="rounded-md border border-border px-3 py-1.5 text-xs text-fg-muted hover:text-fg cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting()}
          class="rounded-md bg-primary-bg px-3 py-1.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-50 cursor-pointer"
        >
          {submitting()
            ? 'Saving…'
            : props.editing
              ? 'Save changes'
              : 'Create hook'}
        </button>
      </div>
    </form>
  );
}
