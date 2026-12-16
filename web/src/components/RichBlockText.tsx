import { createMemo, For, Match, Show, Switch } from 'solid-js';
import { RichInlineText } from './RichInlineText';

type RichBlock =
  | { kind: 'paragraph'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'code'; code: string }
  | { kind: 'table'; headers: string[]; rows: string[][] };

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return false;
  const cells = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|');
  return cells.length > 0 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function parseBlocks(raw: string): RichBlock[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: RichBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: 'code', code: codeLines.join('\n') });
      continue;
    }

    // Markdown table
    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, '').trim());
        i++;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, '').trim());
        i++;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    // Paragraph (accumulate until blank line or structured block)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !(
        lines[i].trim().startsWith('|') &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      )
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: 'paragraph', text: paraLines.join(' ') });
    }
  }

  return blocks;
}

function splitAutoBulletLead(item: string): { lead: string; rest: string } | null {
  if (item.startsWith('**')) return null;
  const match = item.match(/^([A-Za-z][A-Za-z0-9 /-]{1,28}):\s+(.*)$/);
  if (!match) return null;
  return { lead: match[1], rest: match[2] };
}

export function plainSummaryText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !isTableSeparator(l))
    .map((l) =>
      l
        .replace(/^[-*•]\s+/, '')
        .replace(/^\d+[.)]\s+/, '')
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .replace(/\|/g, ' · ')
        .replace(/\*\*([^*]+)\*\*/g, '$1'),
    )
    .join(' · ');
}

export function RichBlockText(props: {
  text: string;
  muted?: boolean;
  strike?: boolean;
}) {
  const blocks = createMemo(() => parseBlocks(props.text));
  const textTone = () =>
    props.strike
      ? 'text-fg-subtle line-through'
      : props.muted
        ? 'text-fg-muted'
        : 'text-fg/90';

  return (
    <div class="space-y-2">
      <For each={blocks()}>
        {(block) => (
          <Switch>
            <Match when={block.kind === 'paragraph' && block}>
              {(b) => (
                <p class={`text-[13px] leading-[1.6] ${textTone()}`}>
                  <RichInlineText text={b().text} />
                </p>
              )}
            </Match>

            <Match when={block.kind === 'ul' && block}>
              {(b) => (
                <ul class={`space-y-1.5 text-[13px] leading-[1.55] ${textTone()}`}>
                  <For each={b().items}>
                    {(item) => {
                      const autoLead = () => splitAutoBulletLead(item);
                      return (
                        <li class="flex items-start gap-2">
                          <span class="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-fg-subtle" />
                          <span class="min-w-0 flex-1">
                            <Show
                              when={autoLead()}
                              fallback={<RichInlineText text={item} />}
                            >
                              {(lead) => (
                                <>
                                  <span class="font-semibold text-fg">
                                    {lead().lead}:{' '}
                                  </span>
                                  <RichInlineText text={lead().rest} />
                                </>
                              )}
                            </Show>
                          </span>
                        </li>
                      );
                    }}
                  </For>
                </ul>
              )}
            </Match>

            <Match when={block.kind === 'ol' && block}>
              {(b) => (
                <ol class={`space-y-1.5 text-[13px] leading-[1.55] ${textTone()}`}>
                  <For each={b().items}>
                    {(item, idx) => (
                      <li class="flex items-start gap-2">
                        <span class="w-4 shrink-0 text-right font-mono-code text-xs tabular-nums text-fg-subtle pt-[1px]">
                          {idx() + 1}.
                        </span>
                        <span class="min-w-0 flex-1">
                          <RichInlineText text={item} />
                        </span>
                      </li>
                    )}
                  </For>
                </ol>
              )}
            </Match>

            <Match when={block.kind === 'code' && block}>
              {(b) => (
                <pre class="rounded border border-border bg-canvas/80 px-2.5 py-2 font-mono-code text-xs leading-relaxed text-fg-muted overflow-x-auto">
                  {b().code}
                </pre>
              )}
            </Match>

            <Match when={block.kind === 'table' && block}>
              {(b) => (
                <div class="rounded border border-border bg-canvas/50 overflow-x-auto">
                  <table class="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr class="border-b border-border bg-surface/70">
                        <For each={b().headers}>
                          {(h) => (
                            <th class="px-2.5 py-1.5 font-semibold text-fg whitespace-nowrap">
                              <RichInlineText text={h} />
                            </th>
                          )}
                        </For>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-border/60">
                      <For each={b().rows}>
                        {(row) => (
                          <tr class="hover:bg-surface/35">
                            <For each={row}>
                              {(cell) => (
                                <td class={`px-2.5 py-1.5 align-top ${textTone()}`}>
                                  <RichInlineText text={cell} />
                                </td>
                              )}
                            </For>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </div>
              )}
            </Match>
          </Switch>
        )}
      </For>
    </div>
  );
}
