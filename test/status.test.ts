import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeStatus } from "../src/status.js";

test("T6: documented status values map per PLAN.md §4", () => {
  const cases: Array<[string, string]> = [
    ["active", "running"],
    ["waiting", "waiting_for_user"],
    ["blocked", "blocked"],
    ["stalled", "stalled"],
    ["failed", "failed"],
    ["finished", "ready_for_review"],
    ["settled", "settled"],
    ["inactive", "idle"],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(normalizeStatus(raw, null, 0).status, expected, `status=${raw}`);
  }
});

test("T6: state is used only when status is absent", () => {
  assert.equal(normalizeStatus(null, "working", 0).status, "running");
  assert.equal(normalizeStatus(null, "asking", 0).status, "waiting_for_user");
  assert.equal(normalizeStatus(null, "failed", 0).status, "failed");
  assert.equal(normalizeStatus(null, "idle", 0).status, "idle");
  // status wins over state
  assert.equal(normalizeStatus("finished", "working", 0).status, "ready_for_review");
  assert.equal(normalizeStatus("inactive", "working", 0).status, "idle");
});

test("T6: undocumented values give unknown; present-but-unknown status still wins over state", () => {
  assert.equal(normalizeStatus("hibernating", null, 0).status, "unknown");
  assert.equal(normalizeStatus("hibernating", "working", 0).status, "unknown");
  assert.equal(normalizeStatus(null, "dreaming", 0).status, "unknown");
  assert.equal(normalizeStatus(null, null, 0).status, "unknown");
});

test("prototype keys never map to a status", () => {
  for (const key of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(normalizeStatus(key, null, 0).status, "unknown");
    assert.equal(normalizeStatus(null, key, 0).status, "unknown");
  }
});

test("no false completion: idle is never ready_for_review", () => {
  for (const [status, state] of [
    ["inactive", null],
    [null, "idle"],
    ["inactive", "idle"],
    ["settled", "idle"],
  ] as Array<[string | null, string | null]>) {
    assert.notEqual(normalizeStatus(status, state, 0).status, "ready_for_review");
  }
  // Only status=finished produces ready_for_review.
  assert.equal(normalizeStatus(null, "finished", 0).status, "unknown");
});

test("open asks mean waiting_for_user, except a failure stays visible", () => {
  assert.equal(normalizeStatus("active", null, 1).status, "waiting_for_user");
  assert.equal(normalizeStatus("inactive", "idle", 2).status, "waiting_for_user");
  assert.equal(normalizeStatus("finished", null, 1).status, "waiting_for_user");
  assert.equal(normalizeStatus(null, null, 1).status, "waiting_for_user");
  assert.equal(normalizeStatus("failed", null, 3).status, "failed");
  assert.match(normalizeStatus("active", null, 1).reason, /open_asks=1/);
});

test("reason names the field that produced the status", () => {
  assert.equal(normalizeStatus("finished", "idle", 0).reason, "status=finished");
  assert.match(normalizeStatus(null, "idle", 0).reason, /^state=idle/);
});
