import { createSignal } from 'solid-js';

export const IS_HOSTED_BUILD = import.meta.env.VITE_HOSTED === '1';
export const DAEMON_URL_STORAGE_KEY = 'harbor:daemonUrl';
const DEFAULT_LOCAL_DAEMON_URL = 'http://127.0.0.1:7777';

export function normalizeDaemonUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return null;
    }
    return u.origin;
  } catch {
    return null;
  }
}

function resolveInitialDaemonUrl(): string {
  if (!IS_HOSTED_BUILD || typeof window === 'undefined') {
    return '';
  }
  try {
    const param = new URLSearchParams(window.location.search).get('daemon');
    if (param) {
      const parsed = normalizeDaemonUrl(param);
      if (parsed) return parsed;
    }
    const saved = window.localStorage.getItem(DAEMON_URL_STORAGE_KEY);
    if (saved) {
      const parsed = normalizeDaemonUrl(saved);
      if (parsed) return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_LOCAL_DAEMON_URL;
}

const [isMockMode, setMockMode] = createSignal<boolean>(
  IS_HOSTED_BUILD || import.meta.env.VITE_MOCK === '1',
);
const [daemonBaseUrl, _setDaemonBaseUrl] = createSignal<string>(
  resolveInitialDaemonUrl(),
);

export function setDaemonBaseUrl(url: string): void {
  _setDaemonBaseUrl(normalizeDaemonUrl(url) ?? '');
}

export function apiUrl(path: string): string {
  const base = daemonBaseUrl();
  return base ? `${base}${path}` : path;
}

export function localImageUrl(path: string, agentId?: string): string {
  const params = new URLSearchParams({ path });
  if (agentId) {
    params.set('agentId', agentId);
  }
  return apiUrl(`/api/fs/image?${params.toString()}`);
}

export function wsUrl(path: string): string {
  const base = daemonBaseUrl();
  if (base) {
    const normalized = normalizeDaemonUrl(base);
    if (normalized) {
      const u = new URL(normalized);
      const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${u.host}${path}`;
    }
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

export async function probeDaemon(baseUrl = daemonBaseUrl()): Promise<boolean> {
  const trimmed = baseUrl.trim();
  let url = '/api/health';
  if (trimmed) {
    const normalized = normalizeDaemonUrl(trimmed);
    if (!normalized) return false;
    url = `${normalized}/api/health`;
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 1200);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export { isMockMode, setMockMode, daemonBaseUrl };


export function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

export class ApiError extends Error {
  code?: string;
  status?: number;
  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (
    init?.body !== undefined &&
    !(init.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, {
    ...init,
    headers,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = `${res.status} ${res.statusText}${text ? `: ${text}` : ''}`;
    let code: string | undefined;
    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: string; code?: string };
        if (parsed.error) msg = parsed.error;
        if (parsed.code) code = parsed.code;
      } catch {
        // Keep raw error text
      }
    }
    throw new ApiError(msg, code, res.status);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

