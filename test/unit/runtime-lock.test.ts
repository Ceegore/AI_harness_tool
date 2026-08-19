import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { acquireRuntimeLock } from "../../src/runtime/lock.js";

describe("runtime lock", () => {
  it("acquires atomically, heartbeats, and releases only its owner", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "oph-lock-"));
    try {
      let tick = new Date("2026-01-01T00:00:00.000Z");
      const lock = await acquireRuntimeLock(root, "run-1", { pid: 9876, hostName: "test-host", now: () => tick, isProcessAlive: () => false });
      expect(JSON.parse(await readFile(path.join(root, "lock.json"), "utf8")).runId).toBe("run-1");
      tick = new Date("2026-01-01T00:00:06.000Z");
      await lock.heartbeat();
      expect(JSON.parse(await readFile(path.join(root, "lock.json"), "utf8")).heartbeatAt).toBe(tick.toISOString());
      await lock.release();
      await expect(readFile(path.join(root, "lock.json"))).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("rejects an active lock and safely recovers a dead stale lock", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "oph-lock-"));
    try {
      const now = new Date("2026-01-01T00:01:00.000Z");
      await acquireRuntimeLock(root, "run-1", { pid: 100, hostName: "test-host", now: () => now, isProcessAlive: () => true });
      await expect(acquireRuntimeLock(root, "run-2", { pid: 200, hostName: "test-host", now: () => now, isProcessAlive: () => true })).rejects.toThrow("already locked");
      const stale = await acquireRuntimeLock(root, "run-3", { pid: 300, hostName: "test-host", now: () => new Date("2026-01-01T00:02:00.000Z"), isProcessAlive: () => false });
      await stale.release();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("does not take over a lock from another host", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "oph-lock-"));
    try {
      const now = new Date("2026-01-01T00:01:00.000Z");
      const owner = await acquireRuntimeLock(root, "run-1", { pid: 100, hostName: "remote-host", now: () => now, isProcessAlive: () => false });
      await expect(acquireRuntimeLock(root, "run-2", { pid: 200, hostName: "local-host", now: () => new Date("2026-01-01T01:00:00.000Z"), isProcessAlive: () => false })).rejects.toThrow("another host");
      await owner.release();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
