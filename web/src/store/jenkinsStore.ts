import { createSignal } from 'solid-js';
import { api } from '../lib/api';
import type {
  JenkinsConfig,
  JenkinsDiscoverResult,
  JenkinsJobMapping,
  JenkinsJobSummary,
  JenkinsTestResult,
} from '../types';
import { announce } from './uiPrefs';

const [jenkinsConfig, setJenkinsConfig] = createSignal<JenkinsConfig>({
  secretId: '',
  repoJobs: {},
});
const [jenkinsConfigLoading, setJenkinsConfigLoading] = createSignal(false);
const [jenkinsJobs, setJenkinsJobs] = createSignal<JenkinsJobSummary[]>([]);
const [jenkinsJobsLoading, setJenkinsJobsLoading] = createSignal(false);

let onJenkinsConfigSaved: (() => void) | null = null;

export function setJenkinsSavedHandler(handler: () => void): void {
  onJenkinsConfigSaved = handler;
}

export async function loadJenkinsConfig(): Promise<JenkinsConfig> {
  setJenkinsConfigLoading(true);
  try {
    const cfg = await api.getJenkinsConfig();
    const normalized: JenkinsConfig = {
      secretId: cfg.secretId ?? '',
      secretKey: cfg.secretKey,
      proxySecretId: cfg.proxySecretId ?? '',
      proxySecretKey: cfg.proxySecretKey,
      serverUrl: cfg.serverUrl,
      repoJobs: cfg.repoJobs ?? {},
    };
    setJenkinsConfig(normalized);
    return normalized;
  } catch {
    const fallback: JenkinsConfig = { secretId: '', repoJobs: {} };
    setJenkinsConfig(fallback);
    return fallback;
  } finally {
    setJenkinsConfigLoading(false);
  }
}

export async function saveJenkinsConfig(input: {
  secretId: string;
  proxySecretId?: string;
  repoJobs: Record<string, JenkinsJobMapping[]>;
}): Promise<JenkinsConfig> {
  const saved = await api.saveJenkinsConfig(input);
  const normalized: JenkinsConfig = {
    secretId: saved.secretId ?? '',
    secretKey: saved.secretKey,
    proxySecretId: saved.proxySecretId ?? '',
    proxySecretKey: saved.proxySecretKey,
    serverUrl: saved.serverUrl,
    repoJobs: saved.repoJobs ?? {},
  };
  setJenkinsConfig(normalized);
  onJenkinsConfigSaved?.();
  announce('Saved Jenkins configuration');
  return normalized;
}

export function testJenkinsConnection(
  secretId: string,
  proxySecretId?: string,
): Promise<JenkinsTestResult> {
  return api.testJenkinsConnection(secretId, proxySecretId);
}

export async function loadJenkinsJobs(
  secretId?: string,
  proxySecretId?: string,
): Promise<JenkinsJobSummary[]> {
  setJenkinsJobsLoading(true);
  try {
    const list = await api.listJenkinsJobs(secretId, proxySecretId);
    setJenkinsJobs(list ?? []);
    return list ?? [];
  } finally {
    setJenkinsJobsLoading(false);
  }
}

export function discoverJenkinsMappings(
  secretId: string,
  repos: string[],
  proxySecretId?: string,
): Promise<JenkinsDiscoverResult> {
  return api.discoverJenkinsMappings(secretId, repos, proxySecretId);
}

export {
  jenkinsConfig,
  jenkinsConfigLoading,
  jenkinsJobs,
  jenkinsJobsLoading,
};
