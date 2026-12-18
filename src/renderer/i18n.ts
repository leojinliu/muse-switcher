import type { LanguageMode } from "../shared/types";

const LANG_STORAGE_KEY = "muse_switcher_language_v1";

export type ResolvedLang = "zh-CN" | "en-US";

export function loadLanguagePref(): LanguageMode {
  try {
    const raw = localStorage.getItem(LANG_STORAGE_KEY);
    if (raw === "zh-CN" || raw === "en-US" || raw === "auto") return raw;
  } catch {
    // ignore
  }
  return "auto";
}

export function saveLanguagePref(mode: LanguageMode): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, mode);
  } catch {
    // ignore
  }
}

export function resolveLang(pref?: LanguageMode): ResolvedLang {
  const mode = pref ?? loadLanguagePref();
  if (mode === "zh-CN" || mode === "en-US") return mode;
  const nav = (typeof navigator !== "undefined" ? navigator.language : "zh-CN") || "zh-CN";
  return nav.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}

const DICT = {
  "zh-CN": {
    navAccounts: "工作台",
    navGroups: "群聊室",
    addAccount: "添加账号",
    newGroup: "新建群聊",
    backWorkspace: "返回工作台",
    pendingApprovalCount: "待确认",
    updating: "更新中",
    updatePrefix: "更新",
    miniModeTitle: "迷你伴侣小窗 (⌘M)",
    miniExpand: "恢复完整窗口",
    tasksTitle: "多号定时任务看板",
    tasksOpenAccount: "切到此号",
    cmdPlaceholder: "输入命令、账号名或快捷指令… (Esc 关闭)",
    cmdTitle: "快速命令面板",
    cmdEmpty: "没有匹配的命令或账号",
    cmdSectionAccounts: "切换账号",
    cmdSectionActions: "快捷操作",
    cmdMiniToggle: "切换迷你伴侣小窗",
    cmdTasksOpen: "打开多号定时任务看板",
    cmdBestQuota: "切换至额度最充裕账号",
    cmdHandoff: "携带上下文接力续聊",
    cmdTheme: "切换浅色 / 深色主题",
    cmdLang: "切换界面语言 (中 / EN)",
    cmdLock: "立即锁定应用",
    cmdZoomIn: "放大当前 Muse 页面 (⌘+)",
    cmdZoomOut: "缩小当前 Muse 页面 (⌘-)",
    cmdZoomReset: "重置当前 Muse 页面缩放 (⌘0)",
    settingsTitle: "偏好设置与更新",
    settingsLangTitle: "界面语言",
    settingsLangDesc: "默认跟随系统语言，支持中英文实时切换。",
    settingsLangAuto: "跟随系统",
    settingsThemeTitle: "界面主题",
    settingsThemeDesc: "跟随系统外观或手动固定浅色 / 深色主题。",
    settingsThemeAuto: "跟随系统",
    settingsThemeLight: "浅色模式",
    settingsThemeDark: "深色模式",
    settingsPinTitle: "应用隐私锁 (PIN)",
    settingsPinDesc: "设置 4–8 位数字密码，离开电脑时可一键锁屏保护多账号工作台。",
    settingsPinSet: "设置 PIN",
    settingsPinChange: "修改 PIN",
    settingsPinClear: "关闭锁屏",
    settingsPinLockNow: "立即锁屏",
    lockHeading: "Muse Space 已锁定",
    lockSub: "请输入隐私 PIN 码继续使用",
    lockPlaceholder: "输入 PIN 码…",
    lockUnlock: "解锁",
    lockWrong: "PIN 码不正确，请重试",
    groupIsolateMem: "隔离主聊记忆",
    groupIsolateMemTip: "发送群聊消息时自动附加防记忆污染声明，避免群聊讨论影响各账号日常主记忆",
    splitView: "分屏",
    splitSecondAccount: "第二账号（中屏）",
    splitThirdAccount: "第三账号（右屏）",
    splitLeftBadge: "左屏",
    splitMiddleBadge: "中屏",
    splitRightBadge: "右屏",
    splitHint: "双屏 50/50 / 三屏等宽并排显示多个账号。",
    splitNeedTwo: "至少需要两个账号才能分屏",
  },
  "en-US": {
    navAccounts: "Workspace",
    navGroups: "Group Chat",
    addAccount: "Add Account",
    newGroup: "New Group",
    backWorkspace: "Back to Workspace",
    pendingApprovalCount: "Pending",
    updating: "Updating",
    updatePrefix: "Update",
    miniModeTitle: "Mini Companion Window (⌘M)",
    miniExpand: "Restore Full Window",
    tasksTitle: "Scheduled Tasks Board",
    tasksOpenAccount: "Open",
    cmdPlaceholder: "Search accounts, commands, or prompts… (Esc to close)",
    cmdTitle: "Command Palette",
    cmdEmpty: "No matching accounts or commands",
    cmdSectionAccounts: "Switch Account",
    cmdSectionActions: "Quick Actions",
    cmdMiniToggle: "Toggle Mini Companion Window",
    cmdTasksOpen: "Open Scheduled Tasks Board",
    cmdBestQuota: "Switch to Best Quota Account",
    cmdHandoff: "Continue Conversation on Best Account",
    cmdTheme: "Toggle Light / Dark Theme",
    cmdLang: "Switch UI Language (ZH / EN)",
    cmdLock: "Lock App Now",
    cmdZoomIn: "Zoom In Active Muse Page (⌘+)",
    cmdZoomOut: "Zoom Out Active Muse Page (⌘-)",
    cmdZoomReset: "Reset Active Muse Zoom (⌘0)",
    settingsTitle: "Preferences & Updates",
    settingsLangTitle: "Interface Language",
    settingsLangDesc: "Follows OS locale by default; switches between Chinese and English immediately.",
    settingsLangAuto: "Auto (System)",
    settingsThemeTitle: "Appearance Theme",
    settingsThemeDesc: "Follow system appearance or pin Light / Dark mode.",
    settingsThemeAuto: "Auto (System)",
    settingsThemeLight: "Light",
    settingsThemeDark: "Dark",
    settingsPinTitle: "Privacy PIN Lock",
    settingsPinDesc: "Set a 4–8 digit PIN to lock your multi-account workspace with one click.",
    settingsPinSet: "Set PIN",
    settingsPinChange: "Change PIN",
    settingsPinClear: "Disable Lock",
    settingsPinLockNow: "Lock Now",
    lockHeading: "Muse Space Locked",
    lockSub: "Enter your privacy PIN to continue",
    lockPlaceholder: "Enter PIN…",
    lockUnlock: "Unlock",
    lockWrong: "Incorrect PIN, please try again",
    groupIsolateMem: "Isolate Main Memory",
    groupIsolateMemTip: "Prepends a memory-isolation notice to group prompts so group discussions don't pollute each account's main chat memory",
    splitView: "Split View",
    splitSecondAccount: "Second account (middle pane)",
    splitThirdAccount: "Third account (right pane)",
    splitLeftBadge: "Left pane",
    splitMiddleBadge: "Middle pane",
    splitRightBadge: "Right pane",
    splitHint: "Two panes 50/50 or three equal panes side by side.",
    splitNeedTwo: "Split view needs at least two accounts",
  },
} as const;

export type I18nKey = keyof (typeof DICT)["zh-CN"];

export function t(key: I18nKey, pref?: LanguageMode): string {
  const lang = resolveLang(pref);
  return DICT[lang][key] ?? DICT["zh-CN"][key];
}
