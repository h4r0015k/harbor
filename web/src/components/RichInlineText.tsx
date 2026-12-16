import { createMemo, For, Match, Switch } from 'solid-js';

interface TextSegment {
  text: string;
  kind: 'text' | 'code' | 'bold';
}

const TECHNICAL_TOKEN_RE =
  /`[^`\n]+`|\*\*[^*\n]+\*\*|\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[A-Za-z0-9_./:{}-]+|\b[A-Za-z_][A-Za-z0-9_]*=(?:\{[^}\s]+\}|'[^']*')|\b[A-Za-z_][A-Za-z0-9_]*\([^()\n]{1,40}\)|(?<=^|[\s(])\/(?:[A-Za-z0-9_.:{}-]+\/[A-Za-z0-9_.:{}-]*[A-Za-z0-9_{}-]|[a-z0-9]+(?:-[a-z0-9]+)+)(?=[.,):;\s]|$)|\b(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}(?::\d+(?:-\d+)?)?\b|\b[A-Z][A-Za-z0-9]+:[A-Z][A-Za-z0-9_]+\b|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_.*]*(?:\/[A-Za-z0-9_.*]+)*(?::\d+(?:-\d+)?)?\b|\b(?:[1-5]xx|401\/403)\b/g;

function tokenizeTechnicalText(text: string): TextSegment[] {
  if (!text) return [];
  const out: TextSegment[] = [];
  let lastIdx = 0;
  TECHNICAL_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TECHNICAL_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out.push({ text: text.slice(lastIdx, match.index), kind: 'text' });
    }
    const raw = match[0];
    if (raw.startsWith('**') && raw.endsWith('**') && raw.length >= 4) {
      out.push({ text: raw.slice(2, -2), kind: 'bold' });
    } else {
      const clean =
        raw.startsWith('`') && raw.endsWith('`') && raw.length >= 2
          ? raw.slice(1, -1)
          : raw;
      out.push({ text: clean, kind: 'code' });
    }
    lastIdx = match.index + raw.length;
  }

  if (lastIdx < text.length) {
    out.push({ text: text.slice(lastIdx), kind: 'text' });
  }
  return out;
}

export function RichInlineText(props: { text: string }) {
  const segments = createMemo(() => tokenizeTechnicalText(props.text));
  return (
    <For each={segments()}>
      {(seg) => (
        <Switch fallback={<>{seg.text}</>}>
          <Match when={seg.kind === 'code'}>
            <code class="rounded bg-surface-2 border border-border/70 px-1 py-0.2 font-mono-code text-[0.92em] text-fg">
              {seg.text}
            </code>
          </Match>
          <Match when={seg.kind === 'bold'}>
            <strong class="font-semibold text-fg">{seg.text}</strong>
          </Match>
        </Switch>
      )}
    </For>
  );
}
