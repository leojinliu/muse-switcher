/**
 * Helpers for mapping Muse accounts to Google Chrome profile directory names
 * (Muse for Chrome) and validating profile names safely.
 */

const ALIAS_PROFILE_RULES: ReadonlyArray<readonly [needle: string, profile: string]> = [
  ["小小咪头", "Profile 1"],
  ["小咪头", "Default"],
  ["咪头子", "Profile 2"],
  ["阿哒哒", "Profile 3"],
  ["阿哒", "Profile 5"],
];

/**
 * Returns the suggested Chrome profile directory for an account alias, or null
 * if no built-in mapping matches. Longer substrings are checked before shorter
 * ones so "小小咪头" matches "Profile 1" rather than "Default".
 */
export function suggestChromeProfile(alias: string): string | null {
  const trimmed = alias.trim();
  if (!trimmed) return null;
  for (const [needle, profile] of ALIAS_PROFILE_RULES) {
    if (trimmed.includes(needle)) return profile;
  }
  return null;
}

/**
 * Builds the input placeholder for the Chrome Profile field based on alias.
 */
export function chromeProfilePlaceholder(alias: string): string {
  const suggested = suggestChromeProfile(alias);
  return suggested ? `建议：${suggested}（如 Default / Profile 1）` : "Default / Profile 1";
}

/**
 * Validates a Chrome `--profile-directory` name against a safe whitelist:
 * empty -> null; otherwise `Default`, `Profile <digits>`, or a simple name
 * without path separators, quotes, `..`, or leading `-`.
 */
export function validateChromeProfileName(
  raw: string | null | undefined
): { ok: true; value: string | null } | { ok: false; error: string } {
  const val = (raw ?? "").trim();
  if (!val) return { ok: true, value: null };
  if (val.length > 64 || val.startsWith("-") || val === "." || val === ".." || val.includes("..")) {
    return {
      ok: false,
      error: "Chrome Profile 名称无效：仅支持 Default、Profile <数字> 或不含路径分隔符与引号的简单名称",
    };
  }
  if (val === "Default" || /^Profile [0-9]+$/.test(val)) {
    return { ok: true, value: val };
  }
  if (/^[\p{L}\p{N} _.-]+$/u.test(val)) {
    return { ok: true, value: val };
  }
  return {
    ok: false,
    error: "Chrome Profile 名称无效：仅支持 Default、Profile <数字> 或不含路径分隔符与引号的简单名称",
  };
}
