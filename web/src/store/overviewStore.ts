import { createSignal } from 'solid-js';
import { api } from '../lib/api';
import type { GlobalStats } from '../types';

const [overviewOpen, setOverviewOpen] = createSignal(false);
const [globalStats, setGlobalStats] = createSignal<GlobalStats | null>(null);
const [globalStatsLoading, setGlobalStatsLoading] = createSignal(false);
const [globalStatsError, setGlobalStatsError] = createSignal<string | null>(
  null,
);

export async function fetchGlobalStats(refresh = false): Promise<void> {
  setGlobalStatsLoading(true);
  setGlobalStatsError(null);
  try {
    const res = await api.getGlobalStats({ refresh });
    setGlobalStats(res);
  } catch (err) {
    setGlobalStatsError(
      err instanceof Error ? err.message : 'Unable to load global stats',
    );
  } finally {
    setGlobalStatsLoading(false);
  }
}

export function closeOverview(): void {
  setOverviewOpen(false);
}

export function refreshOverview(): void {
  void fetchGlobalStats(true);
}

export {
  overviewOpen,
  setOverviewOpen,
  globalStats,
  globalStatsLoading,
  globalStatsError,
};
