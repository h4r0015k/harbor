import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { createEffect, onCleanup, onMount } from 'solid-js';
import { getThemeDefinition } from '../lib/themes';
import {
  appendTerminalOutput,
  getTerminalScrollback,
  hasAgent,
  recordTerminalHistoryOnly,
  requestAgentPlan,
  runAgentCodeReview,
  setAgentStatus,
  subscribeTerminalOutput,
  theme,
} from '../store/harborStore';

interface XtermCanvasProps {
  agentId: string;
  fontSize?: number;
  compact?: boolean;
}

export function XtermCanvas(props: XtermCanvasProps) {
  let containerRef: HTMLDivElement | undefined;
  let term: Terminal | undefined;
  let fitAddon: FitAddon | undefined;
  let lineBuffer = '';
  let lastAgentId: string | null = null;
  let fitFrameId: number | null = null;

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

  onMount(() => {
    if (!containerRef) return;

    term = new Terminal({
      cursorBlink: true,
      fontSize: props.fontSize ?? 13,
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

    lastAgentId = props.agentId;
    for (const chunk of getTerminalScrollback(props.agentId)) {
      term.write(chunk);
    }

    const unsubscribe = subscribeTerminalOutput((agentId, chunk) => {
      if (agentId === props.agentId) {
        term?.write(chunk);
      }
    });

    const dataSub = term.onData((data) => {
      const currentId = props.agentId;
      if (!currentId || !term) return;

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
          } else if (/\breview\b/i.test(submitted)) {
            void runAgentCodeReview(currentId);
          } else if (/\bplan\b/i.test(submitted)) {
            void requestAgentPlan(currentId, submitted);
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
                '\x1b[90m(Mock session — connect Go PTY backend for live claude I/O.)\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m ',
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

    const resizeObserver = new ResizeObserver(() => {
      scheduleFit();
    });
    resizeObserver.observe(containerRef);

    onCleanup(() => {
      if (fitFrameId !== null) {
        cancelAnimationFrame(fitFrameId);
      }
      resizeObserver.disconnect();
      dataSub.dispose();
      unsubscribe();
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
    const id = props.agentId;
    if (!term || id === lastAgentId) return;
    lastAgentId = id;
    lineBuffer = '';
    term.reset();
    for (const chunk of getTerminalScrollback(id)) {
      term.write(chunk);
    }
    queueMicrotask(() => safeFit());
  });

  return (
    <div
      ref={containerRef}
      class={`h-full w-full overflow-hidden ${props.compact ? 'xterm-compact' : ''}`}
      onClick={() => term?.focus()}
    />
  );
}
