import test from "node:test"
import assert from "node:assert/strict"
import { LIMITS, SUPPORTED_HOST, supportsHost } from "../src/types.ts"

test("supportsHost accepts only exact 2.5.1", () => {
  assert.equal(SUPPORTED_HOST, "2.5.1")
  assert.equal(supportsHost("2.5.1"), true)
  for (const v of ["2.5.0", "2.5.2", "2.5.1-preview", undefined, null, 251, ""]) {
    assert.equal(supportsHost(v), false, String(v))
  }
})

test("LIMITS has the exact contract values", () => {
  assert.deepEqual(LIMITS, {
    nodes: 250,
    depth: 16,
    page: 50,
    requests: 300,
    membershipDeadlineMs: 20000,
    requestDeadlineMs: 5000,
    membershipIntervalMs: 30000,
    activeIntervalMs: 5000,
    activeTtlMs: 15000,
    debounceMs: 250,
  })
})
