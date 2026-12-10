import { createSignal, For, Show } from 'solid-js';
import { addSecret, secrets, updateSecret } from '../../store/harborStore';
import type { SecretEntry } from '../../types';
import { IconEye, IconEyeOff, IconX } from '../Icons';
import {
  DEFAULT_ENV_SUGGESTIONS,
  formatSecretKeyInput,
  safeHttpUrl,
} from './secretHelpers';

interface SecretFormProps {
  entry?: SecretEntry;
  defaultEnv: string;
  onClose: () => void;
  onSaved?: (editedId?: string, rawValue?: string) => void;
}

export function SecretForm(props: SecretFormProps) {
  const isEdit = () => Boolean(props.entry);

  const [formKey, setFormKey] = createSignal(props.entry?.key ?? '');
  const [formEnv, setFormEnv] = createSignal(
    props.entry?.env ?? props.defaultEnv,
  );
  const [formUsername, setFormUsername] = createSignal(
    props.entry?.username ?? '',
  );
  const [formValue, setFormValue] = createSignal('');
  const [formShowValue, setFormShowValue] = createSignal(false);
  const [formUrl, setFormUrl] = createSignal(props.entry?.url ?? '');
  const [formDesc, setFormDesc] = createSignal(
    props.entry?.description ?? '',
  );
  const [formAllowMcp, setFormAllowMcp] = createSignal(
    props.entry ? props.entry.allowMcp : true,
  );
  const [formRequireApproval, setFormRequireApproval] = createSignal(
    Boolean(props.entry?.requireApproval),
  );
  const [formProxyOnly, setFormProxyOnly] = createSignal(
    Boolean(props.entry?.proxyOnly),
  );
  const [formError, setFormError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);

  const handleSave = async (e: SubmitEvent) => {
    e.preventDefault();
    const normalizedKey = formatSecretKeyInput(formKey());
    if (!normalizedKey) {
      setFormError('Secret key is required (e.g. DEV3_TEST_CUSTOMER).');
      return;
    }
    const editingId = props.entry?.id ?? null;
    const duplicate = secrets().find(
      (s) => s.key === normalizedKey && s.id !== editingId,
    );
    if (duplicate) {
      setFormError(`Secret key ${normalizedKey} already exists.`);
      return;
    }
    const rawValue = formValue().trim();
    if (!editingId && !rawValue) {
      setFormError('Password / value is required when creating a secret.');
      return;
    }
    const wantProxy = formAllowMcp() && formProxyOnly();

    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        key: normalizedKey,
        value: rawValue || undefined,
        env: formEnv().trim().toLowerCase() || 'dev',
        username: formUsername().trim(),
        url: formUrl().trim(),
        description: formDesc().trim(),
        allowMcp: formAllowMcp(),
        requireApproval: formRequireApproval(),
        proxyOnly: wantProxy,
      };
      if (editingId) {
        await updateSecret(editingId, payload);
        props.onSaved?.(editingId, rawValue);
      } else {
        await addSecret(payload);
        props.onSaved?.();
      }
      props.onClose();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to save secret',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSave(e)}
      class="rounded-md border border-border-strong bg-surface p-3.5 space-y-3"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-semibold text-fg">
          {isEdit() ? 'Edit secret' : 'New secret'}
        </span>
        <button
          type="button"
          onClick={() => props.onClose()}
          aria-label="Close form"
          class="text-fg-subtle hover:text-fg cursor-pointer"
        >
          <IconX class="h-3.5 w-3.5" />
        </button>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-[minmax(0,1.1fr)_120px_minmax(0,1.2fr)] gap-2.5">
        <div>
          <label class="block text-[11px] font-medium text-fg-muted mb-1">
            Key
          </label>
          <input
            type="text"
            value={formKey()}
            onInput={(e) => setFormKey(e.currentTarget.value)}
            onBlur={() => setFormKey(formatSecretKeyInput(formKey()))}
            placeholder="DEV3_TEST_CUSTOMER"
            class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
            autofocus
          />
        </div>

        <div>
          <label class="block text-[11px] font-medium text-fg-muted mb-1">
            Env
          </label>
          <input
            type="text"
            list="harbor-secret-envs"
            value={formEnv()}
            onInput={(e) => setFormEnv(e.currentTarget.value)}
            placeholder="dev3"
            class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
          />
          <datalist id="harbor-secret-envs">
            <For each={DEFAULT_ENV_SUGGESTIONS}>
              {(env) => <option value={env} />}
            </For>
          </datalist>
        </div>

        <div>
          <label class="block text-[11px] font-medium text-fg-muted mb-1">
            Username / Email (optional)
          </label>
          <input
            type="text"
            value={formUsername()}
            onInput={(e) => setFormUsername(e.currentTarget.value)}
            placeholder="qa.user@example.com (blank for tokens)"
            class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
          />
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <label class="block text-[11px] font-medium text-fg-muted mb-1">
            Password / Value
          </label>
          <div class="relative">
            <input
              type={formShowValue() ? 'text' : 'password'}
              value={formValue()}
              onInput={(e) => setFormValue(e.currentTarget.value)}
              placeholder={
                isEdit()
                  ? 'Leave blank to keep existing value'
                  : 'Enter password, token, or API key'
              }
              autocomplete="off"
              class="h-8 w-full rounded border border-border bg-canvas px-2.5 pr-8 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setFormShowValue((v) => !v)}
              title={formShowValue() ? 'Hide value' : 'Show value'}
              aria-label={formShowValue() ? 'Hide value' : 'Show value'}
              class="absolute right-2 top-1/2 -translate-y-1/2 text-fg-subtle hover:text-fg cursor-pointer"
            >
              <Show
                when={formShowValue()}
                fallback={<IconEye class="h-3.5 w-3.5" />}
              >
                <IconEyeOff class="h-3.5 w-3.5" />
              </Show>
            </button>
          </div>
        </div>

        <div>
          <label class="block text-[11px] font-medium text-fg-muted mb-1">
            URL (optional)
          </label>
          <input
            type="text"
            value={formUrl()}
            onInput={(e) => setFormUrl(e.currentTarget.value)}
            placeholder="https://admin.dev3.example"
            class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
          />
        </div>
      </div>

      <div class="flex flex-wrap items-end justify-between gap-2.5">
        <div class="flex-1 min-w-[220px]">
          <label class="block text-[11px] font-medium text-fg-muted mb-1">
            Description
          </label>
          <input
            type="text"
            value={formDesc()}
            onInput={(e) => setFormDesc(e.currentTarget.value)}
            placeholder="What this credential is for (visible to Claude)"
            class="h-8 w-full rounded border border-border bg-canvas px-2.5 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
          />
        </div>

        <label class="inline-flex h-8 items-center gap-2 rounded border border-border bg-canvas px-2.5 text-xs text-fg cursor-pointer select-none">
          <input
            type="checkbox"
            checked={formAllowMcp()}
            onChange={(e) => setFormAllowMcp(e.currentTarget.checked)}
            class="accent-[var(--accent)] cursor-pointer"
          />
          <span>Allow MCP</span>
        </label>

        <label
          title="Prompt for explicit approval in Harbor before Claude can use this secret"
          class={`inline-flex h-8 items-center gap-2 rounded border border-border bg-canvas px-2.5 text-xs select-none ${
            formAllowMcp()
              ? 'text-fg cursor-pointer'
              : 'text-fg-subtle opacity-55 cursor-not-allowed'
          }`}
        >
          <input
            type="checkbox"
            disabled={!formAllowMcp()}
            checked={formRequireApproval()}
            onChange={(e) =>
              setFormRequireApproval(e.currentTarget.checked)
            }
            class="accent-[var(--accent)] cursor-pointer disabled:cursor-not-allowed"
          />
          <span>Ask approval</span>
        </label>

        <label
          title={
            safeHttpUrl(formUrl())
              ? 'Proxy only: blocks harbor_get_secret and swaps HTTP/HTTPS placeholders in flight to the configured URL host'
              : 'Script only: blocks harbor_get_secret; usable only via harbor_run_with_secrets with redacted output (add an http:// or https:// URL for HTTP placeholder proxy)'
          }
          class={`inline-flex h-8 items-center gap-2 rounded border border-border bg-canvas px-2.5 text-xs select-none ${
            formAllowMcp()
              ? 'text-fg cursor-pointer'
              : 'text-fg-subtle opacity-55 cursor-not-allowed'
          }`}
        >
          <input
            type="checkbox"
            disabled={!formAllowMcp()}
            checked={formProxyOnly()}
            onChange={(e) =>
              setFormProxyOnly(e.currentTarget.checked)
            }
            class="accent-[var(--accent)] cursor-pointer disabled:cursor-not-allowed"
          />
          <span>{safeHttpUrl(formUrl()) ? 'Proxy only' : 'Script only'}</span>
        </label>

        <div class="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => props.onClose()}
            class="h-8 rounded border border-border px-3 text-xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving()}
            class="h-8 rounded bg-accent px-3 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
          >
            {isEdit() ? 'Save changes' : 'Save secret'}
          </button>
        </div>
      </div>

      <Show when={formError()}>
        {(err) => <p class="text-xs text-danger">{err()}</p>}
      </Show>
    </form>
  );
}
