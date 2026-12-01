import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { createEffect, onCleanup, onMount } from 'solid-js';
import { USE_MOCK_API } from '../lib/api';
import { getThemeDefinition } from '../lib/themes';
import {
  appendTerminalOutput,
  fontScale,
  getTerminalEpoch,
  getTerminalFontSize,
  getTerminalScrollback,
  hasAgent,
  recordTerminalHistoryOnly,
  setAgentStatus,
  subscribeTerminalOutput,
  theme,
} from '../store/harborStore';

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
              '\x1b[90m(Mock session — VITE_MOCK=1)\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m ',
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

  const connectWS = (agentId: string) => {
    closeWS();
    if (!term) return;
    safeFit();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws/agents/${encodeURIComponent(agentId)}/terminal`;
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    ws = socket;

    socket.onopen = () => {
      if (ws !== socket || !term) return;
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

    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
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

    lastSessionKey = sessionKey();

    let cleanupIO: () => void;

    if (USE_MOCK_API) {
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
      if (fitFrameId !== null) {
        cancelAnimationFrame(fitFrameId);
      }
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
    term.reset();

    if (USE_MOCK_API) {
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
    </div>
  );
}
