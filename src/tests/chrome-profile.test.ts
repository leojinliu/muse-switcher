import test from "node:test";
import assert from "node:assert/strict";
import {
  chromeProfilePlaceholder,
  suggestChromeProfile,
  validateChromeProfileName,
} from "../shared/chrome-profile";

test("suggestChromeProfile maps built-in aliases without prefix collision", () => {
  assert.equal(suggestChromeProfile("小咪头"), "Default");
  assert.equal(suggestChromeProfile("小小咪头"), "Profile 1");
  assert.equal(suggestChromeProfile("咪头子"), "Profile 2");
  assert.equal(suggestChromeProfile("阿哒哒"), "Profile 3");
  assert.equal(suggestChromeProfile("阿哒"), "Profile 5");
  assert.equal(suggestChromeProfile("主力 小小咪头 号"), "Profile 1");
  assert.equal(suggestChromeProfile("主力 阿哒哒 号"), "Profile 3");
  assert.equal(suggestChromeProfile("其他账号"), null);
  assert.equal(suggestChromeProfile("  "), null);
});

test("chromeProfilePlaceholder shows alias-based hint when matched", () => {
  assert.equal(chromeProfilePlaceholder("小咪头"), "建议：Default（如 Default / Profile 1）");
  assert.equal(chromeProfilePlaceholder("其他账号"), "Default / Profile 1");
});

test("validateChromeProfileName accepts safe names and rejects injection/traversal", () => {
  assert.deepEqual(validateChromeProfileName(""), { ok: true, value: null });
  assert.deepEqual(validateChromeProfileName("   "), { ok: true, value: null });
  assert.deepEqual(validateChromeProfileName(" Default "), { ok: true, value: "Default" });
  assert.deepEqual(validateChromeProfileName("Profile 1"), { ok: true, value: "Profile 1" });
  assert.deepEqual(validateChromeProfileName("Profile 12"), { ok: true, value: "Profile 12" });
  assert.deepEqual(validateChromeProfileName("Work_01-Main"), { ok: true, value: "Work_01-Main" });

  for (const bad of [
    "../Default",
    "a/b",
    "a\\b",
    'Profile 1" --no-sandbox',
    "Profile'1",
    "-incognito",
    ".",
    "..",
    "Default;calc",
    "Default\n--flag",
    "a".repeat(65),
  ]) {
    const res = validateChromeProfileName(bad);
    assert.equal(res.ok, false, `expected rejection for ${JSON.stringify(bad)}`);
  }
});
