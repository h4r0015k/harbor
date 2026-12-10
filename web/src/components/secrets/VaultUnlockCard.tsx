import { createSignal, Show } from 'solid-js';
import { unlockSecretsVault } from '../../store/harborStore';
import { IconEye, IconEyeOff, IconLock, IconUnlock } from '../Icons';

export function VaultUnlockCard() {
  const [unlockPass, setUnlockPass] = createSignal('');
  const [showUnlockPass, setShowUnlockPass] = createSignal(false);
  const [unlocking, setUnlocking] = createSignal(false);
  const [unlockError, setUnlockError] = createSignal<string | null>(null);

  const handleUnlockSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!unlockPass() || unlocking()) return;
    setUnlocking(true);
    setUnlockError(null);
    try {
      await unlockSecretsVault(unlockPass());
      setUnlockPass('');
      setShowUnlockPass(false);
    } catch (err) {
      setUnlockError(
        err instanceof Error ? err.message : 'Invalid passphrase',
      );
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <div class="mx-auto max-w-md py-10">
      <form
        onSubmit={(e) => void handleUnlockSubmit(e)}
        class="rounded-xl border border-border-strong bg-surface p-6 space-y-4 shadow-lg"
      >
        <div class="flex items-start gap-3">
          <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-canvas text-accent">
            <IconLock class="h-4 w-4" />
          </div>
          <div class="space-y-1">
            <h2 class="text-sm font-semibold text-fg">
              Secrets Vault Locked
            </h2>
            <p class="text-xs text-fg-muted">
              Protected with Argon2id + AES-256-GCM. Unlock to view secrets or share MCP credentials with Claude.
            </p>
          </div>
        </div>

        <div class="space-y-1.5">
          <label class="block text-[11px] font-medium text-fg-muted">
            Master Passphrase
          </label>
          <div class="relative">
            <input
              type={showUnlockPass() ? 'text' : 'password'}
              value={unlockPass()}
              onInput={(e) => setUnlockPass(e.currentTarget.value)}
              placeholder="Enter vault passphrase"
              autocomplete="current-password"
              autofocus
              class="h-9 w-full rounded-md border border-border-strong bg-canvas px-3 pr-9 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowUnlockPass((v) => !v)}
              aria-label={
                showUnlockPass() ? 'Hide passphrase' : 'Show passphrase'
              }
              class="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-subtle hover:text-fg cursor-pointer"
            >
              <Show
                when={showUnlockPass()}
                fallback={<IconEye class="h-3.5 w-3.5" />}
              >
                <IconEyeOff class="h-3.5 w-3.5" />
              </Show>
            </button>
          </div>
        </div>

        <Show when={unlockError()}>
          {(err) => (
            <div class="rounded border border-danger-border bg-danger-bg/60 px-2.5 py-1.5 text-xs text-danger">
              {err()}
            </div>
          )}
        </Show>

        <button
          type="submit"
          disabled={unlocking() || !unlockPass()}
          class="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-primary-bg px-3 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-50 transition cursor-pointer"
        >
          <IconUnlock class="h-3.5 w-3.5" />
          <span>{unlocking() ? 'Unlocking…' : 'Unlock Vault'}</span>
        </button>
      </form>
    </div>
  );
}
