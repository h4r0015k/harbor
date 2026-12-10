import { Show } from 'solid-js';
import {
  toggleSecretApproval,
  toggleSecretMcp,
  toggleSecretProxy,
} from '../../store/harborStore';
import type { SecretEntry } from '../../types';
import {
  IconCheck,
  IconCopy,
  IconExternal,
  IconEye,
  IconEyeOff,
  IconPencil,
  IconTrash,
} from '../Icons';
import { SecretForm } from './SecretForm';
import {
  formatRelativeTime,
  formatUrlLabel,
  safeHttpUrl,
} from './secretHelpers';

interface SecretRowProps {
  entry: SecretEntry;
  revealedValue?: string;
  copiedTarget: string | null;
  confirmDelete: boolean;
  isEditing: boolean;
  onToggleReveal: (id: string) => Promise<void>;
  onCopyText: (targetKey: string, text: string) => Promise<void>;
  onCopySecret: (id: string) => Promise<void>;
  onStartEdit: (id: string) => void;
  onCloseEdit: () => void;
  onSavedEdit: (id?: string, rawValue?: string) => void;
  onDelete: (id: string) => Promise<void>;
  onCancelDelete: (id: string) => void;
}

export function SecretRow(props: SecretRowProps) {
  const isRevealed = () => props.revealedValue !== undefined;
  const isUserCopied = () => props.copiedTarget === `user:${props.entry.id}`;
  const isValCopied = () => props.copiedTarget === `val:${props.entry.id}`;
  const linkUrl = () => safeHttpUrl(props.entry.url);

  return (
    <li
      class={
        props.isEditing
          ? 'p-3 bg-surface-2/20'
          : 'grid grid-cols-1 md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.3fr)_165px_145px_96px] items-center gap-2.5 md:gap-3 px-4 py-3 hover:bg-surface-2/25 transition'
      }
    >
      <Show
        when={!props.isEditing}
        fallback={
          <SecretForm
            entry={props.entry}
            defaultEnv={props.entry.env}
            onClose={props.onCloseEdit}
            onSaved={props.onSavedEdit}
          />
        }
      >
        {/* Key, Env, Username, URL & Description */}
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono-code text-[13px] font-medium text-fg break-all">
              {props.entry.key}
            </span>
            <span class="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono-code text-[10px] text-fg-muted">
              {props.entry.env}
            </span>
          </div>
          <Show when={props.entry.username}>
            {(uname) => (
              <div class="mt-1 flex items-center gap-1.5 min-w-0">
                <span
                  class="truncate font-mono-code text-xs text-fg-muted select-all"
                  title={uname()}
                >
                  {uname()}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void props.onCopyText(
                      `user:${props.entry.id}`,
                      uname(),
                    )
                  }
                  title={isUserCopied() ? 'Copied username' : 'Copy username'}
                  aria-label={`Copy username for ${props.entry.key}`}
                  class={`inline-flex h-5 shrink-0 items-center gap-1 rounded px-1 text-[11px] transition cursor-pointer ${
                    isUserCopied()
                      ? 'bg-ok-bg text-ok'
                      : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                  }`}
                >
                  <Show
                    when={isUserCopied()}
                    fallback={<IconCopy class="h-3 w-3" />}
                  >
                    <IconCheck class="h-3 w-3" />
                    <span>Copied</span>
                  </Show>
                </button>
              </div>
            )}
          </Show>
          <Show when={linkUrl()}>
            {(href) => (
              <a
                href={href()}
                target="_blank"
                rel="noreferrer"
                title={href()}
                class="mt-0.5 inline-flex max-w-full items-center gap-1 font-mono-code text-[11.5px] text-accent/90 hover:text-accent hover:underline"
              >
                <span class="truncate">{formatUrlLabel(href())}</span>
                <IconExternal class="h-3 w-3 shrink-0" />
              </a>
            )}
          </Show>
          <Show when={props.entry.url && !linkUrl()}>
            <p class="mt-0.5 truncate font-mono-code text-[11.5px] text-fg-subtle">
              {props.entry.url}
            </p>
          </Show>
          <Show when={props.entry.description}>
            <p class="mt-0.5 text-xs text-fg-subtle leading-snug">
              {props.entry.description}
            </p>
          </Show>
        </div>

        {/* Value Mask / Reveal / Copy */}
        <div class="flex items-center gap-1.5 min-w-0">
          <span
            title={isRevealed() ? props.revealedValue : 'Hidden value'}
            class={`min-w-0 flex-1 truncate font-mono-code text-xs ${
              isRevealed()
                ? 'text-fg select-all'
                : 'text-fg-subtle tracking-widest'
            }`}
          >
            {isRevealed() ? props.revealedValue : '••••••••••••'}
          </span>
          <button
            type="button"
            onClick={() => void props.onToggleReveal(props.entry.id)}
            title={isRevealed() ? 'Hide value' : 'Reveal value'}
            aria-label={
              isRevealed()
                ? `Hide ${props.entry.key}`
                : `Reveal ${props.entry.key}`
            }
            class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
          >
            <Show when={isRevealed()} fallback={<IconEye class="h-3.5 w-3.5" />}>
              <IconEyeOff class="h-3.5 w-3.5" />
            </Show>
          </button>
          <button
            type="button"
            onClick={() => void props.onCopySecret(props.entry.id)}
            title={isValCopied() ? 'Copied' : 'Copy value'}
            aria-label={`Copy value for ${props.entry.key}`}
            class={`flex h-6 items-center gap-1 rounded px-1.5 text-2xs transition cursor-pointer ${
              isValCopied()
                ? 'bg-ok-bg text-ok'
                : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
            }`}
          >
            <Show
              when={isValCopied()}
              fallback={<IconCopy class="h-3.5 w-3.5" />}
            >
              <IconCheck class="h-3 w-3" />
              <span>Copied</span>
            </Show>
          </button>
        </div>

        {/* MCP & Approval Toggles */}
        <div class="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            onClick={() => void toggleSecretMcp(props.entry.id)}
            title={
              props.entry.allowMcp
                ? 'Claude can request this secret via MCP (click to disable)'
                : 'Blocked from Claude MCP tools (click to enable)'
            }
            class={`inline-flex h-6 items-center rounded border px-2 text-[11px] font-medium transition cursor-pointer ${
              props.entry.allowMcp
                ? 'border-ok-border bg-ok-bg/70 text-ok hover:bg-ok-bg'
                : 'border-border bg-surface-2/60 text-fg-subtle hover:text-fg'
            }`}
          >
            {props.entry.allowMcp ? 'MCP On' : 'Off'}
          </button>
          <Show when={props.entry.allowMcp}>
            <button
              type="button"
              onClick={() => void toggleSecretApproval(props.entry.id)}
              title={
                props.entry.requireApproval
                  ? 'Requires your click to approve each command/read (click to allow automatically)'
                  : 'Allowed automatically for MCP without prompt (click to require approval)'
              }
              class={`inline-flex h-6 items-center rounded border px-1.5 text-[11px] font-medium transition cursor-pointer ${
                props.entry.requireApproval
                  ? 'border-warn-border bg-warn-bg/80 text-warn hover:bg-warn-bg'
                  : 'border-border bg-canvas text-fg-subtle hover:border-border-strong hover:text-fg'
              }`}
            >
              {props.entry.requireApproval ? 'Ask' : 'Auto'}
            </button>
            <button
              type="button"
              onClick={() => void toggleSecretProxy(props.entry.id)}
              title={
                props.entry.proxyOnly
                  ? linkUrl()
                    ? 'Proxy mode: blocks harbor_get_secret and swaps placeholders in flight for HTTP/HTTPS requests to this URL'
                    : 'Script-only mode: blocks harbor_get_secret; usable only via harbor_run_with_secrets with redacted output (add an http:// or https:// URL for HTTP placeholder proxy)'
                  : 'Direct mode: allows harbor_get_secret and harbor_run_with_secrets (click to restrict to Proxy / Script-only mode)'
              }
              class={`inline-flex h-6 items-center rounded border px-1.5 text-[11px] font-medium transition cursor-pointer ${
                props.entry.proxyOnly
                  ? 'border-info-border bg-info-bg/80 text-info hover:bg-info-bg'
                  : 'border-border bg-canvas text-fg-subtle hover:border-border-strong hover:text-fg'
              }`}
            >
              {props.entry.proxyOnly
                ? linkUrl()
                  ? 'Proxy'
                  : 'Script'
                : 'Direct'}
            </button>
          </Show>
        </div>

        {/* Last Used */}
        <div class="text-xs text-fg-subtle truncate">
          <Show when={props.entry.lastUsedAt} fallback={<span>Never</span>}>
            <span>
              {formatRelativeTime(props.entry.lastUsedAt)}
              {props.entry.lastUsedBy ? ` · ${props.entry.lastUsedBy}` : ''}
            </span>
          </Show>
        </div>

        {/* Actions */}
        <div class="flex items-center justify-end gap-1">
          <button
            type="button"
            onClick={() => props.onStartEdit(props.entry.id)}
            title={`Edit ${props.entry.key}`}
            aria-label={`Edit ${props.entry.key}`}
            class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
          >
            <IconPencil class="h-3.5 w-3.5" />
          </button>
          <Show
            when={props.confirmDelete}
            fallback={
              <button
                type="button"
                onClick={() => void props.onDelete(props.entry.id)}
                title={`Delete ${props.entry.key}`}
                aria-label={`Delete ${props.entry.key}`}
                class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-danger-bg hover:text-danger transition cursor-pointer"
              >
                <IconTrash class="h-3.5 w-3.5" />
              </button>
            }
          >
            <button
              type="button"
              onClick={() => void props.onDelete(props.entry.id)}
              onBlur={() => props.onCancelDelete(props.entry.id)}
              class="h-6 rounded border border-danger-border bg-danger-bg px-2 text-[11px] font-medium text-danger hover:opacity-90 transition cursor-pointer"
            >
              Delete?
            </button>
          </Show>
        </div>
      </Show>
    </li>
  );
}
