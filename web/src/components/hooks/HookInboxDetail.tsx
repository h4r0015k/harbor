import { Show } from 'solid-js';
import { safeExternalUrl } from '../../lib/format';
import type { Agent, ConnectorInboxItem } from '../../types';
import { IconExternal, IconSend, IconTrash, IconX } from '../Icons';

export interface HookInboxDetailProps {
  item: ConnectorInboxItem | undefined;
  cwdOverride: string;
  onCwdInput: (value: string) => void;
  busy: boolean;
  errorMsg: string | null;
  linkedActiveAgent: Agent | undefined;
  activeSession: Agent | undefined;
  onDispatch: (
    item: ConnectorInboxItem,
    opts?: { cwd?: string; agentId?: string },
  ) => void;
  onDismiss: (itemId: string) => void;
  onDelete: (itemId: string) => void;
  onSelectAgent: (agentId: string) => void;
}

export function HookInboxDetail(props: HookInboxDetailProps) {
  return (
    <div class="flex-1 min-w-0 overflow-y-auto p-5">
      <Show
        when={props.item}
        fallback={
          <div class="flex h-full items-center justify-center text-xs text-fg-subtle">
            Select an incoming event to inspect or send to Claude.
          </div>
        }
      >
        {(item) => {
          const extUrl = () => safeExternalUrl(item().url);
          return (
            <div class="max-w-2xl space-y-4">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div class="flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
                    <span class="rounded border border-border bg-surface px-1.5 py-0.5 font-mono-code text-[11px] text-fg-muted">
                      {item().hookName || item().hookId}
                    </span>
                    <Show when={item().sender}>
                      <span>from {item().sender}</span>
                    </Show>
                    <Show when={item().externalId}>
                      <span class="font-mono-code text-[11px]">
                        #{item().externalId}
                      </span>
                    </Show>
                  </div>
                  <h3 class="mt-1.5 text-base font-semibold text-fg">
                    {item().title}
                  </h3>
                </div>

                <Show when={extUrl()}>
                  {(url) => (
                    <a
                      href={url()}
                      target="_blank"
                      rel="noreferrer"
                      class="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-1 text-xs text-fg-muted hover:border-border-strong hover:text-fg transition"
                    >
                      <span>Open source</span>
                      <IconExternal class="h-3 w-3" />
                    </a>
                  )}
                </Show>
              </div>

              <div class="rounded-lg border border-border bg-surface px-4 py-3 text-sm leading-relaxed text-fg whitespace-pre-wrap select-text">
                {item().body || '(empty message body)'}
              </div>

              <Show
                when={
                  item().metadata &&
                  Object.keys(item().metadata ?? {}).length > 0
                }
              >
                <details class="rounded-lg border border-border/70 bg-surface/40 px-3 py-2 text-xs">
                  <summary class="cursor-pointer font-medium text-fg-muted hover:text-fg">
                    Metadata
                  </summary>
                  <pre class="mt-2 overflow-x-auto font-mono-code text-[11px] text-fg-subtle select-text">
                    {JSON.stringify(item().metadata, null, 2)}
                  </pre>
                </details>
              </Show>

              <Show when={props.errorMsg}>
                <div class="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger">
                  {props.errorMsg}
                </div>
              </Show>

              <div class="rounded-lg border border-border bg-surface/60 p-3.5 space-y-3">
                <Show when={!props.linkedActiveAgent}>
                  <div class="flex items-center gap-2">
                    <label class="text-xs text-fg-subtle shrink-0">
                      Workspace
                    </label>
                    <input
                      type="text"
                      value={props.cwdOverride}
                      onInput={(e) => props.onCwdInput(e.currentTarget.value)}
                      placeholder="/path/to/repo (defaults to hook workspace)"
                      class="flex-1 rounded-md border border-border bg-canvas px-2.5 py-1 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
                    />
                  </div>
                </Show>

                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <Show
                      when={props.linkedActiveAgent}
                      fallback={
                        <button
                          type="button"
                          disabled={props.busy}
                          onClick={() =>
                            props.onDispatch(item(), {
                              cwd: props.cwdOverride.trim() || undefined,
                            })
                          }
                          class="inline-flex items-center gap-1.5 rounded-md bg-primary-bg px-3 py-1.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-50 transition cursor-pointer"
                        >
                          <IconSend class="h-3 w-3" />
                          <span>Open in Claude</span>
                        </button>
                      }
                    >
                      {(agent) => (
                        <>
                          <button
                            type="button"
                            onClick={() => props.onSelectAgent(agent().id)}
                            class="inline-flex items-center gap-1.5 rounded-md bg-primary-bg px-3 py-1.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover transition cursor-pointer"
                          >
                            <span>Jump to {agent().name}</span>
                          </button>
                          <button
                            type="button"
                            disabled={props.busy}
                            onClick={() =>
                              props.onDispatch(item(), {
                                agentId: agent().id,
                              })
                            }
                            class="inline-flex items-center gap-1 rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-fg hover:bg-surface-2 disabled:opacity-50 transition cursor-pointer"
                          >
                            <span>Send follow-up</span>
                          </button>
                        </>
                      )}
                    </Show>

                    <Show
                      when={
                        props.activeSession &&
                        props.activeSession.id !== item().agentId
                      }
                    >
                      <button
                        type="button"
                        disabled={props.busy}
                        onClick={() =>
                          props.onDispatch(item(), {
                            agentId: props.activeSession!.id,
                          })
                        }
                        class="inline-flex items-center gap-1 rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-fg-muted hover:text-fg hover:bg-surface-2 disabled:opacity-50 transition cursor-pointer"
                      >
                        <span>Send to {props.activeSession!.name}</span>
                      </button>
                    </Show>
                  </div>

                  <div class="flex items-center gap-1.5">
                    <Show when={item().status !== 'dismissed'}>
                      <button
                        type="button"
                        disabled={props.busy}
                        onClick={() => props.onDismiss(item().id)}
                        class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50 transition cursor-pointer"
                      >
                        <IconX class="h-3 w-3" />
                        <span>Dismiss</span>
                      </button>
                    </Show>
                    <button
                      type="button"
                      disabled={props.busy}
                      onClick={() => props.onDelete(item().id)}
                      aria-label="Delete inbox item"
                      class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-subtle hover:bg-danger-bg hover:text-danger disabled:opacity-50 transition cursor-pointer"
                    >
                      <IconTrash class="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        }}
      </Show>
    </div>
  );
}
