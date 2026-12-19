import { createEffect, createSignal, Show } from 'solid-js';
import {
  removeSecretsVaultPassphrase,
  secretsPassphraseProtected,
  setSecretsVaultPassphrase,
} from '../../store/harborStore';
import { IconShield, IconX } from '../Icons';

interface PassphrasePanelProps {
  onClose: () => void;
}

export function PassphrasePanel(props: PassphrasePanelProps) {
  const [passMode, setPassMode] = createSignal<'set' | 'remove'>('set');
  const [curPass, setCurPass] = createSignal('');
  const [newPass, setNewPass] = createSignal('');
  const [confirmPass, setConfirmPass] = createSignal('');
  const [passBusy, setPassBusy] = createSignal(false);
  const [passError, setPassError] = createSignal<string | null>(null);

  createEffect(() => {
    if (!secretsPassphraseProtected()) {
      setPassMode('set');
      setCurPass('');
      setPassError(null);
    }
  });

  const handlePassphraseSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (passBusy()) return;
    setPassError(null);

    if (passMode() === 'remove') {
      if (!curPass()) {
        setPassError('Enter your current passphrase to remove protection.');
        return;
      }
      setPassBusy(true);
      try {
        await removeSecretsVaultPassphrase(curPass());
        setCurPass('');
        props.onClose();
      } catch (err) {
        setPassError(
          err instanceof Error ? err.message : 'Failed to remove passphrase',
        );
      } finally {
        setPassBusy(false);
      }
      return;
    }

    if (secretsPassphraseProtected() && !curPass()) {
      setPassError('Enter your current passphrase.');
      return;
    }
    if (newPass().length < 8) {
      setPassError('Passphrase must be at least 8 characters.');
      return;
    }
    if (newPass() !== confirmPass()) {
      setPassError('Passphrases do not match.');
      return;
    }

    setPassBusy(true);
    try {
      await setSecretsVaultPassphrase(
        newPass(),
        secretsPassphraseProtected() ? curPass() : undefined,
      );
      setCurPass('');
      setNewPass('');
      setConfirmPass('');
      props.onClose();
    } catch (err) {
      setPassError(
        err instanceof Error ? err.message : 'Failed to set passphrase',
      );
    } finally {
      setPassBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handlePassphraseSubmit(e)}
      class="rounded-md border border-border-strong bg-surface p-3.5 space-y-3"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <IconShield class="h-3.5 w-3.5 text-accent" />
          <span class="text-xs font-semibold text-fg">
            {secretsPassphraseProtected()
              ? 'Manage Argon2id Vault Passphrase'
              : 'Set Argon2id Master Passphrase'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => props.onClose()}
          aria-label="Close passphrase panel"
          class="text-fg-subtle hover:text-fg cursor-pointer"
        >
          <IconX class="h-3.5 w-3.5" />
        </button>
      </div>

      <Show when={secretsPassphraseProtected()}>
        <div class="flex items-center gap-1.5 text-2xs">
          <button
            type="button"
            onClick={() => {
              setPassMode('set');
              setPassError(null);
            }}
            class={`rounded px-2 py-1 font-medium transition cursor-pointer ${
              passMode() === 'set'
                ? 'bg-surface-2 text-fg border border-border-strong'
                : 'text-fg-muted hover:text-fg'
            }`}
          >
            Change passphrase
          </button>
          <button
            type="button"
            onClick={() => {
              setPassMode('remove');
              setPassError(null);
            }}
            class={`rounded px-2 py-1 font-medium transition cursor-pointer ${
              passMode() === 'remove'
                ? 'bg-danger-bg text-danger border border-danger-border'
                : 'text-fg-muted hover:text-fg'
            }`}
          >
            Disable passphrase
          </button>
        </div>
      </Show>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <Show when={secretsPassphraseProtected()}>
          <div>
            <label class="block text-[11px] font-medium text-fg-muted mb-1">
              Current Passphrase
            </label>
            <input
              type="password"
              value={curPass()}
              onInput={(e) => setCurPass(e.currentTarget.value)}
              placeholder="Current passphrase"
              autocomplete="current-password"
              class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
            />
          </div>
        </Show>
        <Show when={passMode() === 'set'}>
          <div>
            <label class="block text-[11px] font-medium text-fg-muted mb-1">
              New Passphrase (min 8 chars)
            </label>
            <input
              type="password"
              value={newPass()}
              onInput={(e) => setNewPass(e.currentTarget.value)}
              placeholder="At least 8 characters"
              autocomplete="new-password"
              class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
            />
          </div>
          <div>
            <label class="block text-[11px] font-medium text-fg-muted mb-1">
              Confirm Passphrase
            </label>
            <input
              type="password"
              value={confirmPass()}
              onInput={(e) => setConfirmPass(e.currentTarget.value)}
              placeholder="Repeat passphrase"
              autocomplete="new-password"
              class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
            />
          </div>
        </Show>
      </div>

      <Show when={passError()}>
        {(err) => (
          <div class="rounded border border-danger-border bg-danger-bg/60 px-2.5 py-1.5 text-xs text-danger">
            {err()}
          </div>
        )}
      </Show>

      <div class="flex flex-wrap items-center justify-between gap-2 text-2xs text-fg-subtle">
        <span>
          {passMode() === 'remove'
            ? 'Removing the passphrase stores a local master key on disk/keyring for automatic unlock.'
            : 'Secrets are re-encrypted with Argon2id (64 MiB), secrets.key is shredded, and the vault cannot be recovered if you forget the passphrase.'}
        </span>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => props.onClose()}
            class="h-7 rounded border border-border px-2.5 text-fg-muted hover:text-fg cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={passBusy()}
            class={`h-7 rounded px-3 font-semibold transition cursor-pointer ${
              passMode() === 'remove'
                ? 'bg-danger-bg border border-danger-border text-danger hover:opacity-90'
                : 'bg-primary-bg text-primary-fg hover:bg-primary-hover'
            }`}
          >
            {passBusy()
              ? 'Saving…'
              : passMode() === 'remove'
                ? 'Disable Passphrase'
                : 'Encrypt with Passphrase'}
          </button>
        </div>
      </div>
    </form>
  );
}
