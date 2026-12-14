export interface AttachedImage {
  id: string;
  name: string;
  path: string;
  previewUrl: string;
}

export type AutocompleteMode =
  | { kind: 'slash'; start: number; end: number; query: string }
  | { kind: 'at'; start: number; end: number; query: string };

export interface AutocompleteOption {
  key: string;
  label: string;
  detail: string;
  badge: string;
  insertText: string;
}

export type ComposerPanel = 'context' | 'templates' | 'history' | null;

export const HEIGHT_STORAGE_KEY = 'harbor.terminalComposerHeight';
export const DEFAULT_HEIGHT = 152;
export const MIN_EXPANDED_HEIGHT = 104;
export const COLLAPSE_THRESHOLD = 64;
export const COLLAPSED_HEIGHT = 28;

export function maxComposerHeight(): number {
  if (typeof window === 'undefined') return 520;
  return Math.max(180, Math.min(520, Math.floor(window.innerHeight * 0.6)));
}

export function clampComposerHeight(h: number): number {
  return Math.max(
    MIN_EXPANDED_HEIGHT,
    Math.min(maxComposerHeight(), Math.round(h)),
  );
}

export function loadInitialHeight(): number {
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

export function detectAutocompleteToken(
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
