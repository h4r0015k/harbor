import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { api, type AgentFileMatch } from '../lib/api';
import { useDismissible } from '../lib/useDismissible';
import {
  activeDiffs,
  activeIssues,
  activeTests,
  fetchSecrets,
  secrets,
  sendTerminalPrompt,
} from '../store/harborStore';
import {
  IconBookmark,
  IconCheck,
  IconChevronDown,
  IconClock,
  IconImage,
  IconPlus,
  IconSend,
  IconX,
} from './Icons';
import {
  type ComposerTemplate,
  formatChangedFilesContext,
  formatFailedTestsContext,
  formatOpenIssuesContext,
  formatSecretRefSnippet,
  loadComposerHistory,
  loadComposerTemplates,
  pushComposerHistory,
  saveComposerTemplates,
  SLASH_COMMANDS,
} from './composer/composerData';

interface TerminalComposerProps {
  agentId: string;
}

interface AttachedImage {
  id: string;
  name: string;
  path: string;
  previewUrl: string;
}

type AutocompleteMode =
  | { kind: 'slash'; start: number; end: number; query: string }
  | { kind: 'at'; start: number; end: number; query: string };

interface AutocompleteOption {
  key: string;
  label: string;
  detail: string;
  badge: string;
  insertText: string;
}

const HEIGHT_STORAGE_KEY = 'harbor.terminalComposerHeight';
const DEFAULT_HEIGHT = 152;
const MIN_EXPANDED_HEIGHT = 104;
const COLLAPSE_THRESHOLD = 64;
const COLLAPSED_HEIGHT = 28;

function maxComposerHeight(): number {
  if (typeof window === 'undefined') return 520;
  return Math.max(180, Math.min(520, Math.floor(window.innerHeight * 0.6)));
}

function clampComposerHeight(h: number): number {
  return Math.max(MIN_EXPANDED_HEIGHT, Math.min(maxComposerHeight(), Math.round(h)));
}

function loadInitialHeight(): number {
  try {
    const raw = window.localStorage.getItem(HEIGHT_STORAGE_KEY);
    if (raw) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return clampComposerHeight(parsed);
      }
    }
  } catch {
    // Ignore storage failures in restricted contexts
  }
  return DEFAULT_HEIGHT;
}

function detectAutocompleteToken(
  text: string,
  caret: number,
): AutocompleteMode | null {
  if (caret < 0 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const lineStart = before.lastIndexOf('\n') + 1;
  const linePrefix = before.slice(lineStart);

  const slashMatch = linePrefix.match(/^\/([^\s/]*)$/);
  if (slashMatch) {
    return {
      kind: 'slash',
      start: lineStart,
      end: caret,
      query: slashMatch[1].toLowerCase(),
    };
  }

  const atMatch = linePrefix.match(/(?:^|\s)@([^\s@]*)$/);
  if (atMatch) {
    const rawQuery = atMatch[1];
    const tokenStart = caret - rawQuery.length - 1;
    return {
      kind: 'at',
      start: tokenStart,
      end: caret,
      query: rawQuery.toLowerCase(),
    };
  }

  return null;
}

export function TerminalComposer(props: TerminalComposerProps) {
  const [expanded, setExpanded] = createSignal(false);
  const [height, setHeight] = createSignal(loadInitialHeight());
  const [dragging, setDragging] = createSignal(false);
  const [draftsByAgent, setDraftsByAgent] = createSignal<Record<string, string>>(
    {},
  );
  const [attachmentsByAgent, setAttachmentsByAgent] = createSignal<
    Record<string, AttachedImage[]>
  >({});
  const [uploadingImage, setUploadingImage] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [feedbackPill, setFeedbackPill] = createSignal<string | null>(null);
  const [sendError, setSendError] = createSignal<string | null>(null);

  const [history, setHistory] = createSignal<string[]>(loadComposerHistory());
  const [historyIndex, setHistoryIndex] = createSignal(-1);
  const [historyBaseline, setHistoryBaseline] = createSignal('');

  const [templates, setTemplates] = createSignal<ComposerTemplate[]>(
    loadComposerTemplates(),
  );
  const [newTemplateTitle, setNewTemplateTitle] = createSignal('');

  const [openPanel, setOpenPanel] = createSignal<
    'context' | 'templates' | 'history' | null
  >(null);

  const [acToken, setAcToken] = createSignal<AutocompleteMode | null>(null);
  const [acDismissedKey, setAcDismissedKey] = createSignal<string | null>(null);
  const [acFiles, setAcFiles] = createSignal<AgentFileMatch[]>([]);
  const [acIndex, setAcIndex] = createSignal(0);

  let textareaRef: HTMLTextAreaElement | undefined;
  let fileInputRef: HTMLInputElement | undefined;
  let acListboxRef: HTMLDivElement | undefined;
  let feedbackTimer: number | undefined;
  let searchTimer: number | undefined;
  let stopDrag: (() => void) | undefined;
  let acReqSeq = 0;
  let lastAcTokenKey = '';

  const draft = createMemo(() => draftsByAgent()[props.agentId] ?? '');
  const attachments = createMemo(
    () => attachmentsByAgent()[props.agentId] ?? [],
  );
  const hasContent = createMemo(
    () => draft().trim().length > 0 || attachments().length > 0,
  );
  const lineCount = createMemo(() => {
    const val = draft();
    return val ? val.split('\n').length : 0;
  });
  const firstLinePreview = createMemo(() => {
    const first = draft()
      .split('\n')
      .find((l) => l.trim().length > 0);
    return first?.trim() ?? '';
  });

  const openIssuesCount = createMemo(
    () => activeIssues().filter((i) => i.status === 'open').length,
  );
  const failedTestsCount = createMemo(
    () => activeTests().filter((t) => t.status === 'failed').length,
  );
  const enabledSecrets = createMemo(() =>
    secrets().filter((s) => s.allowMcp),
  );

  const setDraft = (next: string, resetHistory = true) => {
    setDraftsByAgent((prev) => ({
      ...prev,
      [props.agentId]: next,
    }));
    if (resetHistory && historyIndex() !== -1) {
      setHistoryIndex(-1);
    }
    if (sendError()) setSendError(null);
  };

  const syncAutocompleteFromTextarea = () => {
    if (!textareaRef) {
      lastAcTokenKey = '';
      setAcToken(null);
      return;
    }
    const val = textareaRef.value;
    const caret = textareaRef.selectionStart ?? val.length;
    const selEnd = textareaRef.selectionEnd ?? caret;
    if (caret !== selEnd) {
      lastAcTokenKey = '';
      setAcToken(null);
      return;
    }
    const token = detectAutocompleteToken(val, caret);
    if (!token) {
      lastAcTokenKey = '';
      setAcToken(null);
      setAcDismissedKey(null);
      return;
    }
    const tokenKey = `${token.kind}:${token.start}:${token.query}`;
    if (acDismissedKey() === tokenKey) {
      lastAcTokenKey = '';
      setAcToken(null);
      return;
    }
    setAcDismissedKey(null);
    if (openPanel() !== null) {
      setOpenPanel(null);
    }
    setAcToken(token);
    if (tokenKey !== lastAcTokenKey) {
      lastAcTokenKey = tokenKey;
      setAcIndex(0);
    }
  };

  createEffect(() => {
    const tok = acToken();
    window.clearTimeout(searchTimer);
    if (!tok || tok.kind !== 'at') {
      setAcFiles([]);
      return;
    }
    if (secrets().length === 0) {
      void fetchSecrets().catch(() => {});
    }
    const seq = ++acReqSeq;
    const agentId = props.agentId;
    const q = tok.query;
    searchTimer = window.setTimeout(() => {
      void api
        .searchAgentFiles(agentId, q)
        .then((res) => {
          if (seq === acReqSeq) {
            setAcFiles(res ?? []);
          }
        })
        .catch(() => {
          if (seq === acReqSeq) {
            setAcFiles([]);
          }
        });
    }, 90);
  });

  const autocompleteOptions = createMemo<AutocompleteOption[]>(() => {
    const tok = acToken();
    if (!tok) return [];

    if (tok.kind === 'slash') {
      return SLASH_COMMANDS.filter(
        (c) =>
          !tok.query ||
          c.command.toLowerCase().includes(tok.query) ||
          c.description.toLowerCase().includes(tok.query),
      ).map((c) => ({
        key: c.command,
        label: c.command,
        detail: c.description,
        badge: 'cmd',
        insertText: `${c.command} `,
      }));
    }

    const q = tok.query;
    const seenPaths = new Set<string>();
    const out: AutocompleteOption[] = [];

    for (const diff of activeDiffs()) {
      const hay = `${diff.targetName}/${diff.path}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      seenPaths.add(diff.path);
      out.push({
        key: `diff:${diff.targetId}:${diff.path}`,
        label: diff.path,
        detail: `${diff.targetName} (+${diff.additions} -${diff.deletions})`,
        badge: 'changed',
        insertText: `@${diff.path} `,
      });
      if (out.length >= 12) break;
    }

    for (const file of acFiles()) {
      if (seenPaths.has(file.path)) continue;
      seenPaths.add(file.path);
      out.push({
        key: `file:${file.targetName}:${file.path}`,
        label: file.path,
        detail: file.targetName,
        badge: 'file',
        insertText: `@${file.path} `,
      });
      if (out.length >= 20) break;
    }

    for (const sec of enabledSecrets()) {
      const hay = `${sec.key} ${sec.env} ${sec.url ?? ''}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      out.push({
        key: `sec:${sec.id}`,
        label: sec.key,
        detail: [sec.env, sec.url].filter(Boolean).join(' · ') || 'Harbor Vault',
        badge: 'vault',
        insertText: formatSecretRefSnippet(sec) + ' ',
      });
      if (out.length >= 25) break;
    }

    return out;
  });

  createEffect(() => {
    const opts = autocompleteOptions();
    if (acIndex() >= opts.length) {
      setAcIndex(Math.max(0, opts.length - 1));
    }
  });

  createEffect(() => {
    const idx = acIndex();
    if (autocompleteOptions().length === 0 || idx < 0) return;
    queueMicrotask(() => {
      acListboxRef
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: 'nearest' });
    });
  });

  const applyAutocompleteOption = (opt: AutocompleteOption) => {
    const tok = acToken();
    if (!tok) return;
    const current = draft();
    const next =
      current.slice(0, tok.start) + opt.insertText + current.slice(tok.end);
    const nextCaret = tok.start + opt.insertText.length;
    setDraft(next);
    setAcToken(null);
    queueMicrotask(() => {
      if (textareaRef) {
        textareaRef.focus();
        textareaRef.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const insertSnippet = (snippet: string) => {
    if (!snippet) return;
    const current = draft();
    let next: string;
    let caretPos: number;
    if (textareaRef) {
      const start = textareaRef.selectionStart ?? current.length;
      const end = textareaRef.selectionEnd ?? start;
      const prefix =
        start > 0 && !current.slice(0, start).endsWith('\n') ? '\n' : '';
      const suffix =
        end < current.length && !current.slice(end).startsWith('\n')
          ? '\n'
          : '';
      const inserted = `${prefix}${snippet}${suffix}`;
      next = current.slice(0, start) + inserted + current.slice(end);
      caretPos = start + inserted.length;
    } else {
      next = current.trim() ? `${current.replace(/\n*$/, '')}\n\n${snippet}` : snippet;
      caretPos = next.length;
    }
    setDraft(next);
    setOpenPanel(null);
    queueMicrotask(() => {
      if (textareaRef) {
        textareaRef.focus();
        textareaRef.setSelectionRange(caretPos, caretPos);
      }
    });
  };

  const focusTextarea = () => {
    queueMicrotask(() => textareaRef?.focus());
  };

  const expandComposer = () => {
    setExpanded(true);
    focusTextarea();
  };

  const collapseComposer = () => {
    setExpanded(false);
    setOpenPanel(null);
    setAcToken(null);
    textareaRef?.blur();
  };

  useDismissible(
    () => openPanel() !== null,
    () => '[data-composer-popover-area]',
    () => setOpenPanel(null),
  );

  createEffect(() => {
    props.agentId;
    setSendError(null);
    setFeedbackPill(null);
    setOpenPanel(null);
    setAcToken(null);
    setHistoryIndex(-1);
  });

  onMount(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        if (expanded()) {
          collapseComposer();
        } else {
          expandComposer();
        }
      }
    };
    window.addEventListener('keydown', onWindowKeyDown);
    onCleanup(() => {
      window.removeEventListener('keydown', onWindowKeyDown);
      window.clearTimeout(feedbackTimer);
      window.clearTimeout(searchTimer);
      stopDrag?.();
      for (const list of Object.values(attachmentsByAgent())) {
        for (const img of list) {
          URL.revokeObjectURL(img.previewUrl);
        }
      }
    });
  });

  const handleUploadFiles = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (imgs.length === 0) return;
    setSendError(null);
    setUploadingImage(true);
    const agentId = props.agentId;
    try {
      for (const file of imgs) {
        const uploaded = await api.uploadAttachment(agentId, file);
        const previewUrl = URL.createObjectURL(file);
        const item: AttachedImage = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: uploaded.name || file.name || 'image.png',
          path: uploaded.path,
          previewUrl,
        };
        setAttachmentsByAgent((prev) => ({
          ...prev,
          [agentId]: [...(prev[agentId] ?? []), item],
        }));
      }
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : 'Failed to attach image',
      );
    } finally {
      setUploadingImage(false);
    }
  };

  const removeAttachment = (id: string) => {
    const list = attachments();
    const target = list.find((a) => a.id === id);
    if (target) {
      URL.revokeObjectURL(target.previewUrl);
    }
    setAttachmentsByAgent((prev) => ({
      ...prev,
      [props.agentId]: (prev[props.agentId] ?? []).filter((a) => a.id !== id),
    }));
  };

  const clearAgentDraftAndAttachments = (agentId: string) => {
    const list = attachmentsByAgent()[agentId] ?? [];
    for (const img of list) {
      URL.revokeObjectURL(img.previewUrl);
    }
    setAttachmentsByAgent((prev) => ({
      ...prev,
      [agentId]: [],
    }));
    setDraftsByAgent((prev) => ({
      ...prev,
      [agentId]: '',
    }));
    setHistoryIndex(-1);
    setAcToken(null);
  };

  const startResizeDrag = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const startY = e.clientY;
    const wasCollapsed = !expanded();
    const startHeight = wasCollapsed ? COLLAPSED_HEIGHT : height();
    let moved = false;

    setDragging(true);
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onPointerMove = (ev: PointerEvent) => {
      const delta = startY - ev.clientY;
      if (Math.abs(delta) > 3) {
        moved = true;
      }
      const next = startHeight + delta;
      if (next < COLLAPSE_THRESHOLD) {
        setExpanded(false);
        return;
      }
      setExpanded(true);
      setHeight(clampComposerHeight(next));
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      document.body.style.userSelect = prevUserSelect;
      setDragging(false);
      stopDrag = undefined;
    };

    const onPointerUp = () => {
      cleanup();
      if (!moved && wasCollapsed) {
        expandComposer();
        return;
      }
      if (expanded()) {
        try {
          window.localStorage.setItem(HEIGHT_STORAGE_KEY, String(height()));
        } catch {
          // Ignore storage failures
        }
        focusTextarea();
      }
    };

    stopDrag = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  const handleDispatchPrompt = async (submit: boolean) => {
    const textPart = draft().replace(/[\r\n]+$/, '');
    const imgs = attachments();
    if (sending() || uploadingImage()) return;
    if (!textPart.trim() && imgs.length === 0) return;

    const imageBlock =
      imgs.length > 0
        ? `Attached screenshot(s):\n${imgs.map((a) => a.path).join('\n')}`
        : '';
    const finalPrompt = [textPart, imageBlock].filter((s) => s.trim()).join('\n\n');

    const agentId = props.agentId;
    setSendError(null);
    setSending(true);
    try {
      const ok = await sendTerminalPrompt(agentId, finalPrompt, { submit });
      if (!ok) {
        setSendError('Terminal session is not running');
        return;
      }
      setHistory((prev) => pushComposerHistory(prev, finalPrompt));
      clearAgentDraftAndAttachments(agentId);
      setFeedbackPill(submit ? 'Sent' : 'Staged');
      window.clearTimeout(feedbackTimer);
      feedbackTimer = window.setTimeout(() => setFeedbackPill(null), 1300);
      focusTextarea();
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : 'Failed to send prompt',
      );
    } finally {
      setSending(false);
    }
  };

  const stepHistory = (dir: -1 | 1) => {
    const list = history();
    if (list.length === 0) return;
    const cur = historyIndex();
    if (dir === -1) {
      // Alt+Up: older entry
      if (cur === -1) {
        setHistoryBaseline(draft());
        setHistoryIndex(0);
        setDraft(list[0], false);
      } else if (cur < list.length - 1) {
        const nextIdx = cur + 1;
        setHistoryIndex(nextIdx);
        setDraft(list[nextIdx], false);
      }
      return;
    }
    // Alt+Down: newer entry or back to baseline
    if (cur <= 0) {
      setHistoryIndex(-1);
      setDraft(historyBaseline(), false);
    } else {
      const nextIdx = cur - 1;
      setHistoryIndex(nextIdx);
      setDraft(list[nextIdx], false);
    }
  };

  const handleSaveTemplate = (e: SubmitEvent) => {
    e.preventDefault();
    const title = newTemplateTitle().trim();
    const body = draft().trim();
    if (!title || !body) return;
    const next: ComposerTemplate[] = [
      {
        id: `tpl-${Date.now()}`,
        title,
        body: draft().replace(/[\r\n]+$/, ''),
      },
      ...templates(),
    ];
    setTemplates(next);
    saveComposerTemplates(next);
    setNewTemplateTitle('');
  };

  const handleDeleteTemplate = (id: string) => {
    const next = templates().filter((t) => t.id !== id);
    setTemplates(next);
    saveComposerTemplates(next);
  };

  const togglePanel = (panel: 'context' | 'templates' | 'history') => {
    if (panel === 'context' && secrets().length === 0) {
      void fetchSecrets().catch(() => {});
    }
    setAcToken(null);
    lastAcTokenKey = '';
    setOpenPanel((cur) => (cur === panel ? null : panel));
  };

  return (
    <Show
      when={expanded()}
      fallback={
        <div class="absolute inset-x-0 bottom-0 layer-composer px-2.5 pb-2 pointer-events-none select-none">
          <div
            class={`pointer-events-auto relative rounded-lg border border-border/70 bg-surface/80 backdrop-blur-sm transition-opacity ${
              hasContent()
                ? 'opacity-45 hover:opacity-95 focus-within:opacity-95'
                : 'opacity-20 hover:opacity-95 focus-within:opacity-95'
            }`}
          >
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Drag upward to expand and resize prompt composer"
              onPointerDown={startResizeDrag}
              title="Drag upward to stretch composer"
              class="group/handle absolute -top-2 left-0 right-0 z-10 flex h-3.5 cursor-ns-resize items-center justify-center"
            >
              <span class="h-1 w-9 rounded-full bg-transparent transition-all group-hover/handle:w-14 group-hover/handle:bg-accent/70" />
            </div>

            <button
              type="button"
              onClick={() => expandComposer()}
              aria-expanded="false"
              title="Expand multiline prompt composer (Alt+E)"
              class="flex h-7 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-xs text-fg-muted hover:text-fg transition cursor-pointer"
            >
              <div class="flex items-center gap-2 min-w-0">
                <IconChevronDown class="h-3.5 w-3.5 shrink-0 rotate-180 text-fg-subtle" />
                <span class="font-medium shrink-0">Compose…</span>
                <Show when={hasContent()}>
                  <span class="inline-flex items-center gap-1.5 rounded-md border border-border-strong/80 bg-canvas/90 px-1.5 py-px font-mono-code text-2xs text-fg-muted min-w-0">
                    <span class="shrink-0 text-accent">
                      {attachments().length > 0
                        ? `${attachments().length} img`
                        : lineCount() > 1
                          ? `${lineCount()} lines`
                          : 'Draft'}
                    </span>
                    <Show when={firstLinePreview()}>
                      <span class="truncate max-w-[260px] text-fg-subtle">
                        {firstLinePreview()}
                      </span>
                    </Show>
                  </span>
                </Show>
              </div>
              <kbd class="shrink-0 rounded border border-border/80 bg-canvas/70 px-1.5 py-px font-mono-code text-[10px] text-fg-subtle">
                Alt+E
              </kbd>
            </button>
          </div>
        </div>
      }
    >
      <div class="absolute inset-x-0 bottom-0 layer-composer px-2.5 pb-2.5 pt-3 bg-gradient-to-t from-canvas via-canvas/95 to-transparent pointer-events-none select-none">
        <div
          data-composer-popover-area
          style={{ height: `${height()}px` }}
          class="pointer-events-auto relative flex flex-col rounded-xl border border-border-strong/90 bg-surface shadow-[0_14px_38px_rgba(0,0,0,0.52),inset_0_1px_0_rgba(255,255,255,0.05)] focus-within:border-accent/65 focus-within:ring-1 focus-within:ring-accent/25 transition-[border-color,box-shadow]"
        >
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize prompt composer"
            onPointerDown={startResizeDrag}
            title="Drag to resize · drag down to collapse"
            class="group/handle absolute -top-2 left-0 right-0 z-10 flex h-3.5 cursor-ns-resize items-center justify-center"
          >
            <span
              class={`h-1 rounded-full transition-all ${
                dragging()
                  ? 'w-14 bg-accent'
                  : 'w-9 bg-border-strong/80 group-hover/handle:w-14 group-hover/handle:bg-accent/80'
              }`}
            />
          </div>

          {/* Floating Collapse Button */}
          <button
            type="button"
            onClick={() => collapseComposer()}
            aria-expanded="true"
            title="Collapse composer (Esc)"
            class="absolute top-2 right-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
          >
            <IconChevronDown class="h-3.5 w-3.5" />
          </button>

          {/* Floating Autocomplete Popover (/ commands & @ files/vault) */}
          <Show when={autocompleteOptions().length > 0}>
            <div
              ref={acListboxRef}
              role="listbox"
              aria-label="Composer suggestions"
              class="absolute left-0 right-0 bottom-full mb-2 layer-popover max-h-56 max-w-xl overflow-y-auto rounded-xl border border-border-strong/90 bg-surface/95 p-1 backdrop-blur-md shadow-[0_14px_34px_rgba(0,0,0,0.55)] select-text"
            >
              <For each={autocompleteOptions()}>
                {(opt, idx) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx() === acIndex()}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyAutocompleteOption(opt);
                    }}
                    class={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                      idx() === acIndex()
                        ? 'bg-surface-2 text-fg'
                        : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
                    }`}
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-subtle shrink-0">
                        {opt.badge}
                      </span>
                      <span class="font-mono-code text-fg truncate">
                        {opt.label}
                      </span>
                    </div>
                    <span class="font-mono-code text-[11px] text-fg-subtle truncate max-w-[200px] shrink-0">
                      {opt.detail}
                    </span>
                  </button>
                )}
              </For>
            </div>
          </Show>

          {/* Toolbar Popovers: Context / Templates / History */}
          <Show when={openPanel() !== null}>
            <div class="absolute left-0 bottom-full mb-2 layer-popover w-80 max-w-[calc(100%-0.5rem)] max-h-64 overflow-y-auto rounded-xl border border-border-strong/90 bg-surface/95 backdrop-blur-md shadow-[0_14px_34px_rgba(0,0,0,0.55)] select-text">
              <Show when={openPanel() === 'context'}>
                <div class="p-2 space-y-2 text-xs">
                  <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle px-1">
                    Insert session context
                  </div>
                  <div class="space-y-1">
                    <button
                      type="button"
                      disabled={activeDiffs().length === 0}
                      onClick={() =>
                        insertSnippet(formatChangedFilesContext(activeDiffs()))
                      }
                      class="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                    >
                      <span>Changed files</span>
                      <span class="font-mono-code text-2xs text-fg-subtle tabular-nums">
                        {activeDiffs().length}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={openIssuesCount() === 0}
                      onClick={() =>
                        insertSnippet(formatOpenIssuesContext(activeIssues()))
                      }
                      class="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                    >
                      <span>Open review issues</span>
                      <span class="font-mono-code text-2xs text-fg-subtle tabular-nums">
                        {openIssuesCount()}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={failedTestsCount() === 0}
                      onClick={() =>
                        insertSnippet(formatFailedTestsContext(activeTests()))
                      }
                      class="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                    >
                      <span>Failed QA tests</span>
                      <span class="font-mono-code text-2xs text-fg-subtle tabular-nums">
                        {failedTestsCount()}
                      </span>
                    </button>
                  </div>

                  <Show when={enabledSecrets().length > 0}>
                    <div class="border-t border-border pt-2 space-y-1">
                      <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle px-1">
                        Vault secret reference
                      </div>
                      <For each={enabledSecrets()}>
                        {(sec) => (
                          <button
                            type="button"
                            onClick={() =>
                              insertSnippet(formatSecretRefSnippet(sec))
                            }
                            class="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                          >
                            <span class="font-mono-code text-xs text-fg truncate">
                              {sec.key}
                            </span>
                            <span class="font-mono-code text-2xs text-fg-subtle shrink-0">
                              {sec.env}
                            </span>
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              </Show>

              <Show when={openPanel() === 'templates'}>
                <div class="p-2 space-y-2 text-xs">
                  <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle px-1">
                    Prompt templates
                  </div>
                  <Show when={draft().trim().length > 0}>
                    <form
                      onSubmit={handleSaveTemplate}
                      class="flex items-center gap-1.5 px-1"
                    >
                      <input
                        type="text"
                        value={newTemplateTitle()}
                        onInput={(e) => setNewTemplateTitle(e.currentTarget.value)}
                        placeholder="Save draft as template…"
                        class="min-w-0 flex-1 rounded-lg border border-border-strong bg-canvas px-2 py-1 text-2xs text-fg outline-none focus:border-accent"
                      />
                      <button
                        type="submit"
                        disabled={!newTemplateTitle().trim()}
                        class="rounded-lg bg-primary-bg px-2.5 py-1 text-2xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-45 cursor-pointer"
                      >
                        Save
                      </button>
                    </form>
                  </Show>
                  <div class="divide-y divide-border/60">
                    <For each={templates()}>
                      {(tpl) => (
                        <div class="flex items-start justify-between gap-1.5 py-1.5 px-1 hover:bg-surface-2/60 rounded-lg transition">
                          <button
                            type="button"
                            onClick={() => insertSnippet(tpl.body)}
                            class="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div class="font-medium text-fg truncate">
                              {tpl.title}
                            </div>
                            <div class="text-2xs text-fg-subtle line-clamp-2">
                              {tpl.body}
                            </div>
                          </button>
                          <Show when={!tpl.builtin}>
                            <button
                              type="button"
                              aria-label={`Delete template ${tpl.title}`}
                              onClick={() => handleDeleteTemplate(tpl.id)}
                              class="shrink-0 rounded-md p-1 text-fg-subtle hover:bg-surface-3 hover:text-danger cursor-pointer"
                            >
                              <IconX class="h-3 w-3" />
                            </button>
                          </Show>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>

              <Show when={openPanel() === 'history'}>
                <div class="p-2 space-y-1.5 text-xs">
                  <div class="flex items-center justify-between px-1">
                    <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                      Prompt history
                    </span>
                    <span class="font-mono-code text-[10px] text-fg-subtle">
                      Alt+↑/↓
                    </span>
                  </div>
                  <Show
                    when={history().length > 0}
                    fallback={
                      <div class="px-2 py-2 text-2xs text-fg-subtle">
                        Sent prompts will appear here.
                      </div>
                    }
                  >
                    <div class="divide-y divide-border/60">
                      <For each={history()}>
                        {(entry) => (
                          <button
                            type="button"
                            onClick={() => {
                              setDraft(entry);
                              setOpenPanel(null);
                              focusTextarea();
                            }}
                            class="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-surface-2 transition cursor-pointer"
                          >
                            <div class="font-mono-code text-2xs text-fg line-clamp-2 whitespace-pre-wrap">
                              {entry}
                            </div>
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              </Show>
            </div>
          </Show>

          {/* Multiline Input */}
          <textarea
            ref={textareaRef}
            spellcheck={false}
            value={draft()}
            onFocus={() => {
              if (openPanel() !== null) setOpenPanel(null);
            }}
            onInput={(e) => {
              setDraft(e.currentTarget.value);
              syncAutocompleteFromTextarea();
            }}
            onClick={() => {
              if (openPanel() !== null) setOpenPanel(null);
              syncAutocompleteFromTextarea();
            }}
            onKeyUp={(e) => {
              if (
                e.key !== 'ArrowUp' &&
                e.key !== 'ArrowDown' &&
                e.key !== 'Escape'
              ) {
                syncAutocompleteFromTextarea();
              }
            }}
            onPaste={(e) => {
              const items = Array.from(e.clipboardData?.items ?? []);
              const pastedFiles: File[] = [];
              for (const it of items) {
                if (it.kind === 'file' && it.type.startsWith('image/')) {
                  const f = it.getAsFile();
                  if (f) pastedFiles.push(f);
                }
              }
              if (pastedFiles.length === 0) {
                for (const f of Array.from(e.clipboardData?.files ?? [])) {
                  if (f.type.startsWith('image/')) pastedFiles.push(f);
                }
              }
              if (pastedFiles.length > 0) {
                e.preventDefault();
                void handleUploadFiles(pastedFiles);
              }
            }}
            onKeyDown={(e) => {
              const opts = autocompleteOptions();
              if (opts.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setAcIndex((i) => (i + 1) % opts.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setAcIndex((i) => (i - 1 + opts.length) % opts.length);
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey)) {
                  e.preventDefault();
                  applyAutocompleteOption(opts[acIndex()]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  const tok = acToken();
                  if (tok) {
                    setAcDismissedKey(`${tok.kind}:${tok.start}:${tok.query}`);
                  }
                  setAcToken(null);
                  return;
                }
              }

              if (
                e.altKey &&
                !e.metaKey &&
                !e.ctrlKey &&
                (e.key === 'ArrowUp' || e.key === 'ArrowDown')
              ) {
                e.preventDefault();
                stepHistory(e.key === 'ArrowUp' ? -1 : 1);
                return;
              }

              if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'Enter') {
                e.preventDefault();
                void handleDispatchPrompt(false);
                return;
              }
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleDispatchPrompt(true);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (openPanel() !== null) {
                  setOpenPanel(null);
                  return;
                }
                collapseComposer();
              }
            }}
            placeholder="Message Claude…  / commands · @ files & secrets · Ctrl+V image"
            aria-label="Multiline prompt composer"
            class="flex-1 min-h-0 w-full resize-none bg-transparent px-3.5 pt-3 pb-2 pr-10 font-mono-code text-sm leading-relaxed text-fg placeholder:text-fg-subtle/65 outline-none focus:outline-none focus-visible:outline-none select-text"
          />

          {/* Pasted Image Attachments Strip */}
          <Show when={attachments().length > 0 || uploadingImage()}>
            <div class="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2 pt-1">
              <For each={attachments()}>
                {(img) => (
                  <div class="inline-flex items-center gap-1.5 rounded-lg border border-border-strong/80 bg-surface-2/80 pl-1 pr-1.5 py-0.5 text-2xs">
                    <img
                      src={img.previewUrl}
                      alt={img.name}
                      class="h-5 w-5 rounded object-cover shrink-0"
                    />
                    <span class="font-mono-code text-fg-muted max-w-[140px] truncate">
                      {img.name}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${img.name}`}
                      onClick={() => removeAttachment(img.id)}
                      class="rounded p-0.5 text-fg-subtle hover:text-danger cursor-pointer"
                    >
                      <IconX class="h-2.5 w-2.5" />
                    </button>
                  </div>
                )}
              </For>
              <Show when={uploadingImage()}>
                <span class="font-mono-code text-2xs text-fg-subtle">
                  Uploading screenshot…
                </span>
              </Show>
            </div>
          </Show>

          {/* Bottom Toolbar */}
          <div class="flex shrink-0 items-center justify-between gap-2 border-t border-border/50 px-2.5 py-1.5 text-xs">
            <div class="flex items-center gap-1 min-w-0">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                class="hidden"
                onChange={(e) => {
                  const files = Array.from(e.currentTarget.files ?? []);
                  e.currentTarget.value = '';
                  if (files.length > 0) void handleUploadFiles(files);
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef?.click()}
                title="Attach image or paste screenshot (Ctrl+V)"
                class="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer shrink-0"
              >
                <IconImage class="h-3.5 w-3.5" />
                <span>Image</span>
              </button>

              <button
                type="button"
                onClick={() => togglePanel('context')}
                aria-expanded={openPanel() === 'context'}
                title="Insert session context or Vault secret"
                class={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-2xs transition cursor-pointer shrink-0 ${
                  openPanel() === 'context'
                    ? 'bg-surface-2 text-fg'
                    : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
                }`}
              >
                <IconPlus class="h-3.5 w-3.5" />
                <span>Context</span>
              </button>

              <button
                type="button"
                onClick={() => togglePanel('templates')}
                aria-expanded={openPanel() === 'templates'}
                aria-label="Prompt templates"
                title="Prompt templates"
                class={`inline-flex items-center justify-center rounded-lg p-1.5 transition cursor-pointer shrink-0 ${
                  openPanel() === 'templates'
                    ? 'bg-surface-2 text-fg'
                    : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
                }`}
              >
                <IconBookmark class="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => togglePanel('history')}
                aria-expanded={openPanel() === 'history'}
                aria-label="Prompt history"
                title="Prompt history (Alt+↑/↓)"
                class={`inline-flex items-center justify-center rounded-lg p-1.5 transition cursor-pointer shrink-0 ${
                  openPanel() === 'history'
                    ? 'bg-surface-2 text-fg'
                    : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
                }`}
              >
                <IconClock class="h-3.5 w-3.5" />
              </button>

              <Show when={lineCount() > 1}>
                <span class="font-mono-code text-[10px] text-fg-subtle tabular-nums px-1 shrink-0">
                  {lineCount()}L
                </span>
              </Show>

              <Show when={feedbackPill()}>
                {(msg) => (
                  <span class="inline-flex items-center gap-1 rounded-md border border-ok-border bg-ok-bg px-1.5 py-0.5 text-[10px] font-medium text-ok shrink-0">
                    <IconCheck class="h-2.5 w-2.5" />
                    <span>{msg()}</span>
                  </span>
                )}
              </Show>

              <Show when={sendError()}>
                {(err) => (
                  <span class="truncate max-w-[180px] text-[11px] text-danger px-1">
                    {err()}
                  </span>
                )}
              </Show>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <Show when={hasContent()}>
                <button
                  type="button"
                  onClick={() => {
                    clearAgentDraftAndAttachments(props.agentId);
                    focusTextarea();
                  }}
                  class="inline-flex items-center rounded-lg px-2 py-1 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                >
                  Clear
                </button>
              </Show>
              <button
                type="button"
                disabled={!hasContent() || sending() || uploadingImage()}
                onClick={() => void handleDispatchPrompt(false)}
                title="Paste into Claude prompt without pressing Enter (Ctrl/⌘+Shift+Enter)"
                class="inline-flex items-center rounded-lg border border-border-strong/80 bg-surface-2/60 px-2.5 py-1 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              >
                Paste
              </button>
              <button
                type="button"
                disabled={!hasContent() || sending() || uploadingImage()}
                onClick={() => void handleDispatchPrompt(true)}
                title="Send prompt and submit (Ctrl/⌘+Enter)"
                class="inline-flex items-center gap-1.5 rounded-lg bg-primary-bg px-3 py-1 text-xs font-semibold text-primary-fg hover:bg-primary-hover shadow-xs disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              >
                <IconSend class="h-3 w-3" />
                <span>{sending() ? 'Sending…' : 'Send'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
}
