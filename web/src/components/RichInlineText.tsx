import { createMemo, For, Show } from 'solid-js';

interface TextSegment {
  text: string;
  code: boolean;
}

const TECHNICAL_TOKEN_RE =
  /`[^`\n]+`|\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[A-Za-z0-9_./:{}-]+|\b[A-Za-z_][A-Za-z0-9_]*=(?:\{[^}\s]+\}|'[^']*')|\b[A-Za-z_][A-Za-z0-9_]*\([^()\n]{1,40}\)|(?<=^|[\s(])\/(?:[A-Za-z0-9_.:{}-]+\/[A-Za-z0-9_.:{}-]*[A-Za-z0-9_{}-]|[a-z0-9]+(?:-[a-z0-9]+)+)(?=[.,):;\s]|$)|\b(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}(?::\d+(?:-\d+)?)?\b|\b[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_.*]*(?:\/[A-Za-z0-9_.*]+)*(?::\d+(?:-\d+)?)?\b|\b(?:[1-5]xx|401\/403)\b/g;

function tokenizeTechnicalText(text: string): TextSegment[] {
  if (!text) return [];
  const out: TextSegment[] = [];
  let lastIdx = 0;
  TECHNICAL_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TECHNICAL_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out.push({ text: text.slice(lastIdx, match.index), code: false });
    }
    const raw = match[0];
    const clean =
      raw.startsWith('`') && raw.endsWith('`') && raw.length >= 2
        ? raw.slice(1, -1)
        : raw;
    out.push({ text: clean, code: true });
    lastIdx = match.index + raw.length;
  }

  if (lastIdx < text.length) {
    out.push({ text: text.slice(lastIdx), code: false });
  }
  return out;
}

export function RichInlineText(props: { text: string }) {
  const segments = createMemo(() => tokenizeTechnicalText(props.text));
  return (
    <For each={segments()}>
      {(seg) => (
        <Show when={seg.code} fallback={<>{seg.text}</>}>
          <code class="rounded bg-surface-2 border border-border/70 px-1 py-0.2 font-mono-code text-[0.92em] text-fg">
            {seg.text}
          </code>
        </Show>
      )}
    </For>
  );
}
