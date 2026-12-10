import { createSignal } from 'solid-js';
import {
  resolveInitialTheme,
  THEME_STORAGE_KEY,
  THEMES,
  type ThemeId,
} from '../lib/themes';
import type { FontScale } from '../types';

const FONT_SCALE_STORAGE_KEY = 'harbor.fontScale';

function resolveInitialFontScale(): FontScale {
  try {
    const saved = window.localStorage.getItem(FONT_SCALE_STORAGE_KEY);
    if (saved === 'compact' || saved === 'default' || saved === 'large') {
      return saved;
    }
  } catch {
    // Storage unavailable
  }
  return 'default';
}

const [theme, setThemeSignal] = createSignal<ThemeId>(resolveInitialTheme());
const [fontScale, setFontScaleSignal] = createSignal<FontScale>(
  resolveInitialFontScale(),
);
const [statusAnnouncement, setStatusAnnouncement] = createSignal('');

function applyThemeToDom(next: ThemeId): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = next;
  }
}

function applyFontScaleToDom(next: FontScale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.fontScale = next;
  }
}

applyThemeToDom(theme());
applyFontScaleToDom(fontScale());

export function setTheme(next: ThemeId): void {
  setThemeSignal(next);
  applyThemeToDom(next);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Storage unavailable
  }
}

export function setFontScale(next: FontScale): void {
  setFontScaleSignal(next);
  applyFontScaleToDom(next);
  try {
    window.localStorage.setItem(FONT_SCALE_STORAGE_KEY, next);
  } catch {
    // Storage unavailable
  }
}

export function getTerminalFontSize(scale: FontScale, compact = false): number {
  if (scale === 'compact') return compact ? 10.5 : 12;
  if (scale === 'large') return compact ? 12.5 : 14;
  return compact ? 11.5 : 13;
}

export function cycleTheme(): void {
  const idx = THEMES.findIndex((t) => t.id === theme());
  const next = THEMES[(idx + 1) % THEMES.length];
  setTheme(next.id);
  setStatusAnnouncement(`Theme switched to ${next.name}`);
}

export function announce(message: string): void {
  setStatusAnnouncement('');
  queueMicrotask(() => setStatusAnnouncement(message));
}

export { theme, fontScale, statusAnnouncement };
