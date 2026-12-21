import { describe, expect, it } from "vitest";
import { withKeyedLock } from "./locks";

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("withKeyedLock", () => {
  it("同一 key 串行执行，不同 key 并行", async () => {
    const events: string[] = [];
    const first = withKeyedLock("k", async () => {
      events.push("a-start");
      await tick(20);
      events.push("a-end");
    });
    const second = withKeyedLock("k", async () => {
      events.push("b-start");
      await tick(1);
      events.push("b-end");
    });
    const other = withKeyedLock("other", async () => {
      events.push("c-start");
      await tick(1);
      events.push("c-end");
    });
    await Promise.all([first, second, other]);
    expect(events.indexOf("a-end")).toBeLessThan(events.indexOf("b-start"));
    expect(events.indexOf("c-start")).toBeLessThan(events.indexOf("a-end"));
  });

  it("前一个操作失败后仍释放锁并传播错误", async () => {
    const failing = withKeyedLock("k", async () => {
      await tick(5);
      throw new Error("boom");
    });
    await expect(failing).rejects.toThrow("boom");
    const result = await withKeyedLock("k", async () => 42);
    expect(result).toBe(42);
  });
});
