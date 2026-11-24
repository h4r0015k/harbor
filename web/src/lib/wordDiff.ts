import type { DiffLine } from '../types';

export interface DiffSegment {
  text: string;
  changed: boolean;
}

function tokenizeWords(text: string): string[] {
  return text.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g) ?? [];
}

function coalesceSegments(segments: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      out.push({ ...seg });
    }
  }
  return out;
}

function computeLineWordDiff(
  oldText: string,
  newText: string,
): { oldSegs: DiffSegment[]; newSegs: DiffSegment[] } {
  const a = tokenizeWords(oldText);
  const b = tokenizeWords(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix + prefix < a.length &&
    suffix + prefix < b.length &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  // If lines share almost nothing meaningful, highlight only when some common tokens exist
  const hasShared = prefix > 0 || suffix > 0;
  if (!hasShared) {
    return {
      oldSegs: [{ text: oldText, changed: false }],
      newSegs: [{ text: newText, changed: false }],
    };
  }

  const build = (tokens: string[]): DiffSegment[] => {
    const midEnd = tokens.length - suffix;
    return coalesceSegments([
      { text: tokens.slice(0, prefix).join(''), changed: false },
      { text: tokens.slice(prefix, midEnd).join(''), changed: true },
      { text: tokens.slice(midEnd).join(''), changed: false },
    ]);
  };

  return {
    oldSegs: build(a),
    newSegs: build(b),
  };
}

export function computeHunkWordDiffs(
  lines: DiffLine[],
): Map<DiffLine, DiffSegment[]> {
  const map = new Map<DiffLine, DiffSegment[]>();
  let i = 0;

  while (i < lines.length) {
    if (lines[i].type === 'context') {
      i++;
      continue;
    }

    const dels: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') {
      dels.push(lines[i]);
      i++;
    }

    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i]);
      i++;
    }

    const pairCount = Math.min(dels.length, adds.length);
    for (let k = 0; k < pairCount; k++) {
      const { oldSegs, newSegs } = computeLineWordDiff(
        dels[k].content,
        adds[k].content,
      );
      map.set(dels[k], oldSegs);
      map.set(adds[k], newSegs);
    }
  }

  return map;
}
