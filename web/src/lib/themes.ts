import type { ITheme } from '@xterm/xterm';

export type ThemeId = 'dark' | 'light';

interface ThemeDefinition {
  id: ThemeId;
  name: string;
  colorScheme: 'dark' | 'light';
  swatch: {
    bg: string;
    surface: string;
    accent: string;
    fg: string;
  };
  xterm: ITheme;
}

export const THEME_STORAGE_KEY = 'harbor:theme';

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: 'dark',
    name: 'Obsidian',
    colorScheme: 'dark',
    swatch: {
      bg: '#0f1013',
      surface: '#15171c',
      accent: '#6395ff',
      fg: '#eceef2',
    },
    xterm: {
      background: '#0f1013',
      foreground: '#eceef2',
      cursor: '#eceef2',
      selectionBackground: '#2c3345',
      black: '#1d2027',
      brightBlack: '#7e8694',
      red: '#f87171',
      green: '#4ade80',
      yellow: '#e5b567',
      blue: '#6395ff',
      magenta: '#c792ea',
      cyan: '#56d4dd',
      white: '#eceef2',
    },
  },
  {
    id: 'light',
    name: 'Paper',
    colorScheme: 'light',
    swatch: {
      bg: '#ffffff',
      surface: '#f6f6f4',
      accent: '#2563eb',
      fg: '#17181c',
    },
    xterm: {
      background: '#ffffff',
      foreground: '#17181c',
      cursor: '#17181c',
      selectionBackground: '#dbeafe',
      black: '#17181c',
      brightBlack: '#686f7d',
      red: '#dc2626',
      green: '#15803d',
      yellow: '#a16207',
      blue: '#1d4ed8',
      magenta: '#7e22ce',
      cyan: '#0e7490',
      white: '#f6f6f4',
    },
  },
];

function isThemeId(value: string | null): value is ThemeId {
  return THEMES.some((t) => t.id === value);
}

export function getThemeDefinition(id: ThemeId): ThemeDefinition {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function resolveInitialTheme(): ThemeId {
  if (typeof window === 'undefined') {
    return import.meta.env.VITE_HOSTED === '1' ? 'light' : 'dark';
  }
  try {
    const param = new URLSearchParams(window.location.search).get('theme');
    if (isThemeId(param)) return param;
  } catch {
    // Ignore URL parse issues
  }
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeId(stored)) return stored;
  } catch {
    // Storage unavailable
  }
  if (import.meta.env.VITE_HOSTED === '1') {
    return 'light';
  }
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches
  ) {
    return 'light';
  }
  return 'dark';
}
