import { isMockMode } from './api/config';
import { httpApi } from './api/httpApi';
import type { HarborAPI } from './api/types';

export {
  IS_HOSTED_BUILD,
  DAEMON_URL_STORAGE_KEY,
  ApiError,
  apiUrl,
  daemonBaseUrl,
  isMockMode,
  localImageUrl,
  normalizeDaemonUrl,
  probeDaemon,
  setDaemonBaseUrl,
  setMockMode,
  wsUrl,
} from './api/config';
export type { AgentFileMatch, UploadedAttachment, VersionInfo } from './api/types';

let mockModule: typeof import('./api/mockApi') | null = null;
let mockModulePromise: Promise<typeof import('./api/mockApi')> | null = null;

function loadMockModule(): Promise<typeof import('./api/mockApi')> {
  if (!mockModulePromise) {
    mockModulePromise = import('./api/mockApi')
      .then((mod) => {
        mockModule = mod;
        return mod;
      })
      .catch((err) => {
        mockModulePromise = null;
        throw err;
      });
  }
  return mockModulePromise;
}

async function resolveApi(): Promise<HarborAPI> {
  if (!isMockMode()) return httpApi;
  return (await loadMockModule()).mockApi;
}

export function resetMockState(): void {
  mockModule?.resetMockState();
}

function callApi<K extends keyof HarborAPI>(method: K): HarborAPI[K] {
  return (async (...args: Parameters<HarborAPI[K]>) => {
    const impl = await resolveApi();
    return (impl[method] as (...a: Parameters<HarborAPI[K]>) => ReturnType<HarborAPI[K]>)(...args);
  }) as HarborAPI[K];
}

export const api: HarborAPI = {
  getVersion: callApi('getVersion'),
  listAgents: callApi('listAgents'),
  createAgent: callApi('createAgent'),
  browseDirs: callApi('browseDirs'),
  renameAgent: callApi('renameAgent'),
  setAgentParent: callApi('setAgentParent'),
  archiveAgent: callApi('archiveAgent'),
  restoreAgent: callApi('restoreAgent'),
  touchAgent: callApi('touchAgent'),
  deleteAgent: callApi('deleteAgent'),
  removeTarget: callApi('removeTarget'),
  restartAgent: callApi('restartAgent'),
  discardDiffFile: callApi('discardDiffFile'),
  getDiff: callApi('getDiff'),
  getSingleFileDiff: callApi('getSingleFileDiff'),
  getPlan: callApi('getPlan'),
  getPlanHistory: callApi('getPlanHistory'),
  submitPlan: callApi('submitPlan'),
  updatePlanStep: callApi('updatePlanStep'),
  sendPlanFeedback: callApi('sendPlanFeedback'),
  getPRs: callApi('getPRs'),
  getIssues: callApi('getIssues'),
  updateIssueStatus: callApi('updateIssueStatus'),
  getTests: callApi('getTests'),
  upsertTests: callApi('upsertTests'),
  updateTest: callApi('updateTest'),
  deleteTest: callApi('deleteTest'),
  postIssueGitHubComment: callApi('postIssueGitHubComment'),
  postIssuesGitHubReview: callApi('postIssuesGitHubReview'),
  sendFeedback: callApi('sendFeedback'),
  sendPrompt: callApi('sendPrompt'),
  uploadAttachment: callApi('uploadAttachment'),
  searchAgentFiles: callApi('searchAgentFiles'),
  getDeployments: callApi('getDeployments'),
  dispatchDeployment: callApi('dispatchDeployment'),
  reviewDeploymentApproval: callApi('reviewDeploymentApproval'),
  rerunDeploymentRun: callApi('rerunDeploymentRun'),
  cancelDeploymentRun: callApi('cancelDeploymentRun'),
  sendDeploymentFailureToAgent: callApi('sendDeploymentFailureToAgent'),
  listSecrets: callApi('listSecrets'),
  unlockSecrets: callApi('unlockSecrets'),
  lockSecrets: callApi('lockSecrets'),
  setSecretsPassphrase: callApi('setSecretsPassphrase'),
  removeSecretsPassphrase: callApi('removeSecretsPassphrase'),
  listSecretApprovals: callApi('listSecretApprovals'),
  listSecretAudit: callApi('listSecretAudit'),
  resolveSecretApproval: callApi('resolveSecretApproval'),
  createSecret: callApi('createSecret'),
  updateSecret: callApi('updateSecret'),
  deleteSecret: callApi('deleteSecret'),
  revealSecret: callApi('revealSecret'),
  getJenkinsConfig: callApi('getJenkinsConfig'),
  saveJenkinsConfig: callApi('saveJenkinsConfig'),
  testJenkinsConnection: callApi('testJenkinsConnection'),
  listJenkinsJobs: callApi('listJenkinsJobs'),
  discoverJenkinsMappings: callApi('discoverJenkinsMappings'),
  listConnectors: callApi('listConnectors'),
  createConnector: callApi('createConnector'),
  updateConnector: callApi('updateConnector'),
  deleteConnector: callApi('deleteConnector'),
  rotateConnectorToken: callApi('rotateConnectorToken'),
  testConnector: callApi('testConnector'),
  listConnectorInbox: callApi('listConnectorInbox'),
  dispatchConnectorInbox: callApi('dispatchConnectorInbox'),
  updateConnectorInbox: callApi('updateConnectorInbox'),
  deleteConnectorInbox: callApi('deleteConnectorInbox'),
  listConnectorOutbox: callApi('listConnectorOutbox'),
  resolveConnectorOutbox: callApi('resolveConnectorOutbox'),
  retryConnectorOutbox: callApi('retryConnectorOutbox'),
};
