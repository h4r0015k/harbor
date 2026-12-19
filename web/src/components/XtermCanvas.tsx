import { FitAddon } from '@xterm/addon-fit';
import { type ILink, Terminal } from '@xterm/xterm';
import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { isMockMode, wsUrl } from '../lib/api';
import { getThemeDefinition } from '../lib/themes';
import {
  appendTerminalOutput,
  fontScale,
  getTerminalEpoch,
  getTerminalFontSize,
  getTerminalScrollback,
  hasAgent,
  openImagePreview,
  recordTerminalHistoryOnly,
  setAgentStatus,
  subscribeTerminalOutput,
  theme,
} from '../store/harborStore';

const IMAGE_PATH_RE =
  /(?:~\/|\/|\.\.?\/|[A-Za-z0-9_.-]+\/)[^\s"'`<>()[\]{}]+?\.(?:png|jpe?g|webp|gif|bmp|avif)/gi;

const LEADING_BOUNDARY_RE = /[\s"'`(\[<=,:]/;
const TRAILING_BOUNDARY_RE = /[\s"'`)\]>.,;:!?]/;

interface ImageLineMatch {
  path: string;
  startIndex: number; // 0-based
  endIndex: number;   // exclusive 0-based
}

function findImageMatchesInLine(text: string): ImageLineMatch[] {
  const matches: ImageLineMatch[] = [];
  IMAGE_PATH_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMAGE_PATH_RE.exec(text)) !== null) {
    const raw = m[0];
    const start = m.index;
    const end = start + raw.length;
    if (start > 0 && !LEADING_BOUNDARY_RE.test(text[start - 1])) {
      continue;
    }
    if (start >= 2 && text.slice(Math.max(0, start - 7), start).includes('://')) {
      continue;
    }
    if (end < text.length && !TRAILING_BOUNDARY_RE.test(text[end])) {
      continue;
    }
    matches.push({ path: raw, startIndex: start, endIndex: end });
  }
  return matches;
}

function collectTerminalImagePaths(term: Terminal): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const buf = term.buffer.active;
  for (let i = 0; i < buf.length; i++) {
    const line = buf.getLine(i);
    if (!line) continue;
    const text = line.translateToString(true);
    if (!text) continue;
    for (const match of findImageMatchesInLine(text)) {
      if (!seen.has(match.path)) {
        seen.add(match.path);
        ordered.push(match.path);
      }
    }
  }
  return ordered;
}

interface XtermCanvasProps {
  agentId: string;
  fontSize?: number;
  compact?: boolean;
}

function attachMockTerminal(
  term: Terminal,
  getAgentId: () => string,
): () => void {
  let lineBuffer = '';

  for (const chunk of getTerminalScrollback(getAgentId())) {
    term.write(chunk);
  }

  const unsubscribe = subscribeTerminalOutput((agentId, chunk) => {
    if (agentId === getAgentId()) {
      term.write(chunk);
    }
  });

  const dataSub = term.onData((data) => {
    const currentId = getAgentId();
    if (!currentId) return;

    for (const ch of data) {
      if (ch === '\r') {
        const submitted = lineBuffer.trim();
        const rawLine = lineBuffer;
        lineBuffer = '';
        if (rawLine) {
          recordTerminalHistoryOnly(currentId, rawLine);
        }
        appendTerminalOutput(currentId, '\r\n');

        if (!submitted) {
          appendTerminalOutput(currentId, '\x1b[1;32mclaude>\x1b[0m ');
          continue;
        }

        if (submitted === 'y' || submitted === 'a') {
          setAgentStatus(currentId, 'working', 'Permission granted · running tests');
          appendTerminalOutput(
            currentId,
            '\x1b[32m✓ Allowed. Running command in worktree...\x1b[0m\r\n',
          );
          setTimeout(() => {
            if (!hasAgent(currentId)) return;
            appendTerminalOutput(
              currentId,
              '\x1b[32mPASS ok  harbor/internal/git  0.29s\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m ',
            );
            setAgentStatus(currentId, 'idle', 'Tests passing · ready for review');
          }, 900);
        } else {
          setAgentStatus(currentId, 'working', `Running: ${submitted}`);
          appendTerminalOutput(
            currentId,
            `\x1b[32m✻ [mock claude] Working on: "${submitted}"...\x1b[0m\r\n`,
          );
          setTimeout(() => {
            if (!hasAgent(currentId)) return;
            appendTerminalOutput(
              currentId,
              '\x1b[90m(Simulated PTY — connect a local Harbor daemon for live Claude Code)\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m ',
            );
            setAgentStatus(currentId, 'idle', 'Awaiting next instruction');
          }, 800);
        }
      } else if (ch === '\x7f') {
        if (lineBuffer.length > 0) {
          lineBuffer = lineBuffer.slice(0, -1);
          term.write('\b \b');
        }
      } else if (ch === '\x03') {
        lineBuffer = '';
        appendTerminalOutput(currentId, '^C\r\n\x1b[1;32mclaude>\x1b[0m ');
        setAgentStatus(currentId, 'idle', 'Interrupted');
      } else if (ch >= ' ') {
        lineBuffer += ch;
        term.write(ch);
      }
    }
  });

  return () => {
    dataSub.dispose();
    unsubscribe();
  };
}

export function XtermCanvas(props: XtermCanvasProps) {
  let containerRef: HTMLDivElement | undefined;
  let term: Terminal | undefined;
  let fitAddon: FitAddon | undefined;
  let ws: WebSocket | null = null;
  let lastSessionKey: string | null = null;
  let fitFrameId: number | null = null;
  let reconnectTimer: number | undefined;
  let reconnectAttempts = 0;
  let intentionalClose = false;
  let disposed = false;

  const [reconnectState, setReconnectState] = createSignal<
    'connected' | 'reconnecting' | 'disconnected'
  >('connected');

  const sessionKey = () =>
    `${props.agentId}:${getTerminalEpoch(props.agentId)}`;

  const safeFit = () => {
    if (!containerRef || !fitAddon) return;
    if (containerRef.clientWidth === 0 || containerRef.clientHeight === 0) {
      return;
    }
    try {
      fitAddon.fit();
    } catch {
      // Ignore transient fit errors while layout is animating
    }
  };

  const scheduleFit = () => {
    if (fitFrameId !== null) {
      cancelAnimationFrame(fitFrameId);
    }
    fitFrameId = requestAnimationFrame(() => {
      fitFrameId = null;
      safeFit();
    });
  };

  const closeWS = () => {
    intentionalClose = true;
    if (reconnectTimer !== undefined) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    if (!ws) return;
    const target = ws;
    ws = null;
    target.onopen = null;
    target.onmessage = null;
    target.onclose = null;
    target.onerror = null;
    if (
      target.readyState === WebSocket.OPEN ||
      target.readyState === WebSocket.CONNECTING
    ) {
      target.close();
    }
  };

  const connectWS = (agentId: string, isReconnect = false) => {
    closeWS();
    if (!term || disposed) return;
    intentionalClose = false;
    safeFit();

    const url = wsUrl(`/ws/agents/${encodeURIComponent(agentId)}/terminal`);
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    ws = socket;

    socket.onopen = () => {
      if (ws !== socket || !term) return;
      reconnectAttempts = 0;
      setReconnectState('connected');
      if (isReconnect) {
        term.reset();
      }
      safeFit();
      socket.send(
        JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }),
      );
      requestAnimationFrame(() => {
        if (ws !== socket || !term) return;
        safeFit();
      });
    };

    socket.onmessage = (event) => {
      if (ws !== socket || !term) return;
      if (event.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(event.data));
      } else {
        term.write(String(event.data));
      }
    };

    socket.onclose = (event) => {
      if (ws !== socket) return;
      ws = null;
      if (disposed || intentionalClose) return;

      if (event.code === 4001 || event.code === 1000) {
        setReconnectState('disconnected');
        if (event.code === 1000) {
          term?.write('\r\n\x1b[90m[session exited]\x1b[0m\r\n');
        }
        return;
      }

      const delays = [500, 1000, 2000, 4000, 8000];
      if (reconnectAttempts < delays.length) {
        const delay = delays[reconnectAttempts];
        reconnectAttempts++;
        setReconnectState('reconnecting');
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = undefined;
          connectWS(agentId, true);
        }, delay);
        return;
      }

      setReconnectState('disconnected');
      term?.write('\r\n\x1b[90m[terminal disconnected]\x1b[0m\r\n');
    };
  };

  const resolvedFontSize = () =>
    props.fontSize ?? getTerminalFontSize(fontScale(), props.compact);

  onMount(() => {
    if (!containerRef) return;

    term = new Terminal({
      cursorBlink: true,
      fontSize: resolvedFontSize(),
      lineHeight: 1.4,
      fontFamily:
        '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      theme: getThemeDefinition(theme()).xterm,
      scrollback: 5000,
    });

    fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef);
    safeFit();

    const linkProvider = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        if (!term) {
          callback(undefined);
          return;
        }
        const line = term.buffer.active.getLine(bufferLineNumber - 1);
        if (!line) {
          callback(undefined);
          return;
        }
        const text = line.translateToString(true);
        const matches = findImageMatchesInLine(text);
        if (matches.length === 0) {
          callback(undefined);
          return;
        }
        const activeTerm = term;
        const links: ILink[] = matches.map((m) => ({
          range: {
            start: { x: m.startIndex + 1, y: bufferLineNumber },
            end: { x: m.endIndex, y: bufferLineNumber },
          },
          text: m.path,
          decorations: {
            pointerCursor: true,
            underline: true,
          },
          activate() {
            const allPaths = collectTerminalImagePaths(activeTerm);
            const list = allPaths.length > 0 ? allPaths : [m.path];
            const idx = Math.max(0, list.indexOf(m.path));
            openImagePreview(
              list.map((p) => ({ path: p, agentId: props.agentId })),
              idx,
            );
          },
        }));
        callback(links);
      },
    });

    lastSessionKey = sessionKey();

    let cleanupIO: () => void;

    if (isMockMode()) {
      cleanupIO = attachMockTerminal(term, () => props.agentId);
    } else {
      connectWS(props.agentId);

      const dataSub = term.onData((data) => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data }));
        }
      });

      const resizeSub = term.onResize((e) => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({ type: 'resize', cols: e.cols, rows: e.rows }),
          );
        }
      });

      cleanupIO = () => {
        resizeSub.dispose();
        dataSub.dispose();
        closeWS();
      };
    }

    const resizeObserver = new ResizeObserver(() => {
      scheduleFit();
    });
    resizeObserver.observe(containerRef);

    onCleanup(() => {
      disposed = true;
      if (fitFrameId !== null) {
        cancelAnimationFrame(fitFrameId);
      }
      linkProvider.dispose();
      resizeObserver.disconnect();
      cleanupIO();
      term?.dispose();
    });
  });

  createEffect(() => {
    const nextTheme = getThemeDefinition(theme()).xterm;
    if (term) {
      term.options.theme = nextTheme;
    }
  });

  createEffect(() => {
    const nextSize = resolvedFontSize();
    if (term && term.options.fontSize !== nextSize) {
      term.options.fontSize = nextSize;
      scheduleFit();
    }
  });

  createEffect(() => {
    const key = sessionKey();
    const id = props.agentId;
    if (!term || key === lastSessionKey) return;
    lastSessionKey = key;
    reconnectAttempts = 0;
    setReconnectState('connected');
    term.reset();

    if (isMockMode()) {
      for (const chunk of getTerminalScrollback(id)) {
        term.write(chunk);
      }
    } else {
      connectWS(id);
    }
    queueMicrotask(() => safeFit());
  });

  return (
    <div
      class="relative h-full w-full min-h-0 min-w-0 overflow-hidden"
      onClick={() => term?.focus()}
    >
      <div
        ref={containerRef}
        class={`absolute inset-0 overflow-hidden ${props.compact ? 'xterm-compact' : ''}`}
      />
      <Show when={!isMockMode() && reconnectState() !== 'connected'}>
        <div class="absolute top-2.5 right-3 layer-pane-overlay flex items-center gap-2 rounded-md border border-border-strong bg-surface/95 px-2.5 py-1 text-2xs shadow-lg">
          <span
            class={`h-1.5 w-1.5 rounded-full ${
              reconnectState() === 'reconnecting'
                ? 'bg-warn animate-pulse'
                : 'bg-danger'
            }`}
          />
          <span class="text-fg-muted">
            {reconnectState() === 'reconnecting'
              ? 'Reconnecting terminal...'
              : 'Terminal disconnected'}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              reconnectAttempts = 0;
              connectWS(props.agentId, true);
            }}
            class="rounded border border-border bg-canvas px-1.5 py-0.5 font-medium text-fg hover:border-border-strong cursor-pointer"
          >
            Reconnect now
          </button>
        </div>
      </Show>
    </div>
  );
}
