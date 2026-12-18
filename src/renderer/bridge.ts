import type {
  AppSection,
  AppSettings,
  ExternalAgentKind,
  GroupMemberRole,
  GroupSharedSkill,
  GroupWorkflowMode,
  ManagerSnapshot,
  MemberKey,
  MemberKind,
  ProxyTestResult,
  ScheduledTaskItem,
  SyncImportSummary,
  WebDavConfig,
  WebDavPushResult,
  WebDavTestResult,
} from "../shared/types";

export interface MuseDesktopApi {
  getSnapshot: () => Promise<ManagerSnapshot>;
  onSnapshot: (cb: (snap: ManagerSnapshot) => void) => () => void;
  setSection: (section: AppSection) => Promise<ManagerSnapshot>;
  setModalOpen: (open: boolean) => Promise<void>;
  setSidebarCollapsed: (collapsed: boolean) => Promise<void>;
  startWindowDrag: () => Promise<void>;
  toggleWindowZoom: () => Promise<void>;
  setMiniMode: (enabled: boolean) => Promise<{ mini: boolean }>;
  setActiveMuseZoom: (deltaOrZero: number) => Promise<{ zoomPercent: number }>;
  scanScheduledTasks: () => Promise<ScheduledTaskItem[]>;
  createAccount: (payload: {
    alias?: string;
    color?: string;
    note?: string;
    proxyUrl?: string;
    chromeProfile?: string | null;
    timezone?: string;
    cookieText?: string;
    tags?: string[];
    pinned?: boolean;
  }) => Promise<ManagerSnapshot>;
  selectAccount: (accountId: string) => Promise<ManagerSnapshot>;
  setSplitView: (payload: {
    enabled: boolean;
    secondAccountId: string | null;
    paneCount?: number;
    thirdAccountId?: string | null;
  }) => Promise<ManagerSnapshot>;
  updateAccount: (payload: {
    accountId: string;
    alias?: string;
    color?: string;
    email?: string | null;
    note?: string;
    proxyUrl?: string | null;
    chromeProfile?: string | null;
    timezone?: string | null;
    cookieText?: string;
    tags?: string[];
    pinned?: boolean;
  }) => Promise<ManagerSnapshot>;
  togglePinAccount: (accountId: string) => Promise<ManagerSnapshot>;
  deleteAccount: (accountId: string) => Promise<ManagerSnapshot>;
  reorderAccounts: (orderedIds: string[]) => Promise<ManagerSnapshot>;
  clearAccountSession: (accountId: string) => Promise<ManagerSnapshot>;
  refreshAccountQuota: (accountId?: string) => Promise<ManagerSnapshot>;
  copyAccountCookies: (
    accountId: string,
    format: "json" | "netscape" | "header"
  ) => Promise<{ count: number; format: string }>;
  testProxy: (proxyUrl: string) => Promise<ProxyTestResult>;
  reloadActiveMuse: () => Promise<void>;
  navigateActiveMuse: (action: "back" | "forward" | "home") => Promise<void>;
  copyActiveMuseUrl: () => Promise<{ url: string }>;
  switchToBestQuotaAccount: () => Promise<ManagerSnapshot>;
  continueConversationOnBestAccount: () => Promise<ManagerSnapshot>;
  openChromeProfile: (accountId: string) => Promise<{ ok: boolean; profile: string }>;
  openExternalUrl: (url: string) => Promise<void>;
  revealDownload: (path?: string) => Promise<boolean>;
  cancelDownload: (id: string) => Promise<ManagerSnapshot>;
  clearFinishedDownloads: () => Promise<ManagerSnapshot>;
  selectGroupChat: (groupId: string | null) => Promise<ManagerSnapshot>;
  createGroupChat: (name: string, members: MemberKey[]) => Promise<ManagerSnapshot>;
  updateGroupChat: (groupId: string, name: string, members: MemberKey[]) => Promise<ManagerSnapshot>;
  deleteGroupChat: (groupId: string) => Promise<ManagerSnapshot>;
  updateGroupKnowledge: (payload: {
    groupId: string;
    sharedContext: string;
    sharedSkills: GroupSharedSkill[];
    memberRoles: GroupMemberRole[];
  }) => Promise<ManagerSnapshot>;
  appendGroupSharedContext: (groupId: string, snippet: string) => Promise<ManagerSnapshot>;
  pinLatestRoundConclusion: (groupId: string) => Promise<ManagerSnapshot>;
  updateGroupWorkflow: (
    groupId: string,
    workflowMode: GroupWorkflowMode,
    maxRelayHops: number
  ) => Promise<ManagerSnapshot>;
  startGroupNewTopic: (groupId: string, keepSharedContext: boolean) => Promise<ManagerSnapshot>;
  sendGroupMessage: (payload: {
    requestId: string;
    groupId: string;
    content: string;
    targetMembers?: MemberKey[];
    autoChannels?: MemberKind[];
  }) => Promise<ManagerSnapshot>;
  retryGroupMessage: (groupId: string, messageId: string) => Promise<ManagerSnapshot>;

  upsertExternalAgent: (payload: {
    id?: string;
    kind: ExternalAgentKind;
    name: string;
    baseUrl?: string;
    replaceKey?: boolean;
    model?: string;
    command?: string;
    args?: string[];
    workdir?: string | null;
  }) => Promise<ManagerSnapshot>;
  deleteExternalAgent: (id: string) => Promise<ManagerSnapshot>;
  openExternalWeb: (payload: { id: string }) => Promise<ManagerSnapshot>;
  closeExternalWeb: (payload: Record<string, never>) => Promise<ManagerSnapshot>;

  saveSiteAdapterOverrides: (rawJson: string) => Promise<ManagerSnapshot>;
  resetSiteAdapterOverrides: () => Promise<ManagerSnapshot>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<ManagerSnapshot>;

  exportEncryptedBackup: (
    passphrase: string
  ) => Promise<{ savedPath: string | null; accountCount: number; cookieAccountCount: number }>;
  importEncryptedBackup: (
    passphrase: string
  ) => Promise<{ snapshot: ManagerSnapshot; summary: SyncImportSummary | null }>;
  importLegacyChromeExport: () => Promise<{ snapshot: ManagerSnapshot; imported: number }>;
  testWebDav: (cfg: WebDavConfig) => Promise<WebDavTestResult>;
  pushWebDav: (cfg: WebDavConfig, passphrase: string) => Promise<WebDavPushResult>;
  pullWebDav: (
    cfg: WebDavConfig,
    passphrase: string
  ) => Promise<{ snapshot: ManagerSnapshot; summary: SyncImportSummary }>;

  checkForUpdates: (silent?: boolean) => Promise<ManagerSnapshot>;
  installUpdate: () => Promise<ManagerSnapshot>;
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        museBridge?: {
          postMessage: (msg: { method: string; args: unknown[] }) => Promise<unknown>;
        };
      };
    };
    __TAURI_INTERNALS__?: {
      invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
    __museOnSnapshot?: (snap: ManagerSnapshot) => void;
  }
}

const listeners = new Set<(snap: ManagerSnapshot) => void>();
window.__museOnSnapshot = (snap: ManagerSnapshot) => {
  for (const cb of listeners) cb(snap);
};

export async function invoke<T>(method: string, ...args: unknown[]): Promise<T> {
  const macHandler = window.webkit?.messageHandlers?.museBridge;
  if (macHandler) {
    return (await macHandler.postMessage({ method, args })) as T;
  }
  const tauriInvoke = window.__TAURI_INTERNALS__?.invoke;
  if (tauriInvoke) {
    return await tauriInvoke<T>("muse_dispatch", { method, args });
  }
  throw new Error("请在 Muse Space 桌面客户端中运行");
}

export function createNativeMuseApi(): MuseDesktopApi {
  return {
    getSnapshot: () => invoke("getSnapshot"),
    onSnapshot: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    setSection: (section) => invoke("setSection", section),
    setModalOpen: (open) => invoke("setModalOpen", open),
    setSidebarCollapsed: (collapsed) => invoke("setSidebarCollapsed", collapsed),
    startWindowDrag: () => invoke("startWindowDrag"),
    toggleWindowZoom: () => invoke("toggleWindowZoom"),
    setMiniMode: (enabled) => invoke("setMiniMode", Boolean(enabled)),
    setActiveMuseZoom: (deltaOrZero) => invoke("setActiveMuseZoom", Number(deltaOrZero)),
    scanScheduledTasks: () => invoke("scanScheduledTasks"),
    createAccount: (payload) => invoke("createAccount", payload),
    selectAccount: (accountId) => invoke("selectAccount", accountId),
    setSplitView: (payload) => invoke("setSplitView", payload),
    updateAccount: (payload) => invoke("updateAccount", payload),
    togglePinAccount: (accountId) => invoke("togglePinAccount", accountId),
    deleteAccount: (accountId) => invoke("deleteAccount", accountId),
    reorderAccounts: (orderedIds) => invoke("reorderAccounts", orderedIds),
    clearAccountSession: (accountId) => invoke("clearAccountSession", accountId),
    refreshAccountQuota: (accountId) => invoke("refreshAccountQuota", accountId ?? ""),
    copyAccountCookies: (accountId, format) => invoke("copyAccountCookies", accountId, format),
    testProxy: (proxyUrl) => invoke("testProxy", proxyUrl),
    reloadActiveMuse: () => invoke("reloadActiveMuse"),
    navigateActiveMuse: (action) => invoke("navigateActiveMuse", action),
    copyActiveMuseUrl: () => invoke("copyActiveMuseUrl"),
    switchToBestQuotaAccount: () => invoke("switchToBestQuotaAccount"),
    continueConversationOnBestAccount: () => invoke("continueConversationOnBestAccount"),
    openChromeProfile: (accountId) => invoke("openChromeProfile", accountId),
    openExternalUrl: (url) => invoke("openExternalUrl", url),
    revealDownload: (path) => invoke("revealDownload", path ?? ""),
    cancelDownload: (id) => invoke("cancelDownload", id),
    clearFinishedDownloads: () => invoke("clearFinishedDownloads"),
    selectGroupChat: (groupId) => invoke("selectGroupChat", groupId),
    createGroupChat: (name, members) => invoke("createGroupChat", name, members),
    updateGroupChat: (groupId, name, members) => invoke("updateGroupChat", groupId, name, members),
    deleteGroupChat: (groupId) => invoke("deleteGroupChat", groupId),
    updateGroupKnowledge: (payload) => invoke("updateGroupKnowledge", payload),
    appendGroupSharedContext: (groupId, snippet) => invoke("appendGroupSharedContext", groupId, snippet),
    pinLatestRoundConclusion: (groupId) => invoke("pinLatestRoundConclusion", groupId),
    updateGroupWorkflow: (groupId, workflowMode, maxRelayHops) =>
      invoke("updateGroupWorkflow", groupId, workflowMode, maxRelayHops),
    startGroupNewTopic: (groupId, keepSharedContext) =>
      invoke("startGroupNewTopic", groupId, keepSharedContext),
    sendGroupMessage: (payload) => invoke("sendGroupMessage", payload),
    retryGroupMessage: (groupId, messageId) => invoke("retryGroupMessage", groupId, messageId),

    upsertExternalAgent: (payload) => invoke("upsertExternalAgent", payload),
    deleteExternalAgent: (id) => invoke("deleteExternalAgent", id),
    openExternalWeb: (payload) => invoke("openExternalWeb", payload),
    closeExternalWeb: (payload) => invoke("closeExternalWeb", payload),

    saveSiteAdapterOverrides: (rawJson) => invoke("saveSiteAdapterOverrides", rawJson),
    resetSiteAdapterOverrides: () => invoke("resetSiteAdapterOverrides"),
    updateSettings: (patch) => invoke("updateSettings", patch),

    exportEncryptedBackup: (passphrase) => invoke("exportEncryptedBackup", passphrase),
    importEncryptedBackup: (passphrase) => invoke("importEncryptedBackup", passphrase),
    importLegacyChromeExport: () => invoke("importLegacyChromeExport"),
    testWebDav: (cfg) => invoke("testWebDav", cfg),
    pushWebDav: (cfg, passphrase) => invoke("pushWebDav", cfg, passphrase),
    pullWebDav: (cfg, passphrase) => invoke("pullWebDav", cfg, passphrase),

    checkForUpdates: (silent) => invoke("checkForUpdates", Boolean(silent)),
    installUpdate: () => invoke("installUpdate"),
  };
}
