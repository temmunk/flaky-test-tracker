import { describe, expect, it, vi } from "vitest";
import { createPgBossQueue, type BossLike } from "../src/server/queue";

function fakeBoss(opts: { startFailures?: number; createQueueFailures?: number } = {}) {
  let startFailures = opts.startFailures ?? 0;
  let createQueueFailures = opts.createQueueFailures ?? 0;
  const boss = {
    on: vi.fn(),
    start: vi.fn(async () => {
      if (startFailures-- > 0) throw new Error("start failed");
    }),
    createQueue: vi.fn(async () => {
      if (createQueueFailures-- > 0) throw new Error("createQueue failed");
    }),
    send: vi.fn(async () => "job-id"),
  } satisfies BossLike;
  return boss;
}

describe("createPgBossQueue", () => {
  it("registers an error listener before starting", async () => {
    const boss = fakeBoss();
    const queue = createPgBossQueue("postgres://x", () => boss);
    await queue.send("rescore", {});
    expect(boss.on).toHaveBeenCalledWith("error", expect.any(Function));
    expect(boss.on.mock.invocationCallOrder[0]!).toBeLessThan(boss.start.mock.invocationCallOrder[0]!);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const listener = boss.on.mock.calls[0]![1] as (err: Error) => void;
      listener(new Error("bg"));
      expect(spy).toHaveBeenCalledWith("pg-boss error", expect.any(Error));
    } finally {
      spy.mockRestore();
    }
  });

  it("retries start on the next send after a failed start", async () => {
    const boss = fakeBoss({ startFailures: 1 });
    const factory = vi.fn(() => boss);
    const queue = createPgBossQueue("postgres://x", factory);
    await expect(queue.send("rescore", { a: 1 })).rejects.toThrow("start failed");
    await expect(queue.send("rescore", { a: 2 })).resolves.toBeUndefined();
    expect(boss.start).toHaveBeenCalledTimes(2);
    expect(boss.send).toHaveBeenCalledTimes(1);
    expect(boss.send).toHaveBeenCalledWith("rescore", { a: 2 });
  });

  it("retries createQueue on the next send after it failed", async () => {
    const boss = fakeBoss({ createQueueFailures: 1 });
    const queue = createPgBossQueue("postgres://x", () => boss);
    await expect(queue.send("check-run", {})).rejects.toThrow("createQueue failed");
    await expect(queue.send("check-run", {})).resolves.toBeUndefined();
    expect(boss.createQueue).toHaveBeenCalledTimes(2);
    expect(boss.start).toHaveBeenCalledTimes(1);
    await queue.send("check-run", {});
    expect(boss.createQueue).toHaveBeenCalledTimes(2);
  });
});
