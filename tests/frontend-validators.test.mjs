// Tests for the response validators the approvals view runs on every Host payload (AP-1).
// The decision logic itself lives in the Desktop session; this package only checks that the
// data it renders has the shape the view depends on.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activate,
  defaultApprovalSettings,
  normalizeReadSettings,
  toCanonicalSettings,
  validateChunk,
  validatePage,
  validateSettings,
  validateStatistics,
} from "../com.xsec.desktop/frontend/index.js";

const SESSION = "session-1";
const REVISION = "a".repeat(64);

function row(overrides = {}) {
  return { session_id: SESSION, request_id: "req-1", id: "row-1", created_at: 1_700_000_000_000, ...overrides };
}

test("validatePage accepts rows of the current session with a null cursor", () => {
  const page = { rows: [row(), row({ id: "row-2", created_at: 1_700_000_001_000 })], nextCursor: null };
  assert.equal(validatePage(page, SESSION), page);
});

test("validatePage rejects rows that belong to another session", () => {
  const page = { rows: [row({ session_id: "session-2" })], nextCursor: null };
  assert.throws(() => validatePage(page, SESSION), /分页数据无效/);
});

test("validatePage accepts a cursor that names the last row", () => {
  const page = { rows: [row()], nextCursor: { createdAt: 1_700_000_000_000, id: "row-1" } };
  assert.equal(validatePage(page, SESSION), page);
});

test("validatePage rejects a cursor that does not name the last row", () => {
  const page = { rows: [row()], nextCursor: { createdAt: 1_700_000_000_000, id: "other" } };
  assert.throws(() => validatePage(page, SESSION), /游标无效/);
});

test("validateChunk counts the offset in UTF-8 bytes, not characters", () => {
  // "审批" is 2 characters but 6 bytes in UTF-8.
  const chunk = { data: "审批", nextOffset: 6, revision: REVISION };
  assert.equal(validateChunk(chunk, 0, REVISION), chunk);
  assert.throws(() => validateChunk({ data: "审批", nextOffset: 2, revision: REVISION }, 0, REVISION), /分片位置无效/);
});

test("validateChunk accepts the final chunk with a null nextOffset", () => {
  const chunk = { data: "done", nextOffset: null, revision: REVISION };
  assert.equal(validateChunk(chunk, 12, REVISION), chunk);
});

test("validateChunk rejects a revision that changed mid-record", () => {
  assert.throws(() => validateChunk({ data: "x", nextOffset: null, revision: "b".repeat(64) }, 0, REVISION), /分片版本无效/);
});

test("validateChunk rejects a revision that is not a SHA-256 hex digest", () => {
  assert.throws(() => validateChunk({ data: "x", nextOffset: null, revision: "not-a-digest" }, 0, undefined), /分片版本无效/);
});

test("validateStatistics accepts counts and a rate between 0 and 1", () => {
  const stats = {
    approval_request_count: 4,
    allowed_count: 2,
    denied_count: 1,
    manual_review_count: 1,
    bypass_count: 0,
    allow_rate: 0.5,
  };
  assert.doesNotThrow(() => validateStatistics(stats));
});

test("validateStatistics rejects negative counts and rates above 1", () => {
  const stats = {
    approval_request_count: 1,
    allowed_count: 0,
    denied_count: 0,
    manual_review_count: 0,
    bypass_count: 0,
    allow_rate: 1,
  };
  assert.throws(() => validateStatistics({ ...stats, denied_count: -1 }), /统计数据无效/);
  assert.throws(() => validateStatistics({ ...stats, allow_rate: 1.5 }), /统计数据无效/);
});

test("settings read/save/reload round-trip handles empty config and camelCase form payloads", async () => {
  const store = new Map();
  const requests = [];
  const host = {
    context: { kind: "settings-page" },
    onTheme: () => ({ dispose() {} }),
    async request(method, params) {
      requests.push({ method, params });
      if (method === "host.config.get") {
        if (!store.has(params.key)) return { found: false };
        return { found: true, value: store.get(params.key) };
      }
      if (method === "host.config.set") {
        store.set(params.key, params.value);
        return { ok: true };
      }
      throw new Error(`unexpected method: ${method}`);
    },
  };

  const page = activate(host);

  // 1. Empty initial load ({ found: false }) returns canonical defaults
  const initial = await page.readSettings();
  assert.deepEqual(validateSettings(initial), defaultApprovalSettings());
  assert.equal(initial.llm.use_default_model, true);

  // 2. Null stored value ({ found: true, value: null }) also returns canonical defaults
  store.set("settings", null);
  const fromNull = await page.readSettings();
  assert.deepEqual(validateSettings(fromNull), defaultApprovalSettings());

  // 3. Save converts camelCase form input to canonical snake_case and persists it
  const saved = await page.writeSettings({
    autoEnabled: true,
    fullAccess: false,
    allowLocalReadonly: true,
    lowConfidenceThreshold: 0.85,
    llm: { model: "gpt-4.1", timeoutMs: 15_000, temperature: 0 },
    fullAccessAcknowledged: false,
  });
  assert.equal(validateSettings(saved), saved);
  assert.equal(saved.auto_enabled, true);
  assert.equal(saved.low_confidence_threshold, 0.85);
  assert.deepEqual(saved.llm, {
    use_default_model: false,
    model: "gpt-4.1",
    timeout_ms: 15_000,
    temperature: 0,
  });

  // 4. Reload returns the persisted canonical snake_case object and passes validation
  const reloaded = await page.readSettings();
  assert.deepEqual(validateSettings(reloaded), saved);

  // 5. Saving with empty model sets use_default_model: true
  const defaultModelSaved = await page.writeSettings({
    autoEnabled: false,
    fullAccess: false,
    allowLocalReadonly: false,
    lowConfidenceThreshold: 0.5,
    llm: { model: "   ", timeoutMs: 20_000, temperature: 0 },
    fullAccessAcknowledged: false,
  });
  assert.equal(defaultModelSaved.llm.use_default_model, true);
  assert.equal(defaultModelSaved.llm.model, "");
  assert.deepEqual(validateSettings(await page.readSettings()), defaultModelSaved);

  // 6. Malformed stored value still fails validation (fail-fast)
  assert.throws(() => validateSettings(normalizeReadSettings({ found: true, value: { bad: true } })), /审批设置响应无效/);
  assert.throws(() => toCanonicalSettings({ autoEnabled: "yes" }), /审批设置响应无效/);
  assert.ok(requests.some((r) => r.method === "host.config.get"));
  assert.ok(requests.some((r) => r.method === "host.config.set"));
});
