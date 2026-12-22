import { describe, expect, it } from "vitest";

import { RefreshQueue } from "@/mcp/refresh-queue";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("RefreshQueue", () => {
  it("按入队顺序串行执行，不阻塞调用方", async () => {
    const queue = new RefreshQueue();
    const first = deferred();
    const order: string[] = [];

    const firstRun = queue.enqueue(
      async () => {
        order.push("first:start");
        await first.promise;
        order.push("first:end");
      },
      () => undefined
    );
    const secondRun = queue.enqueue(
      async () => {
        order.push("second");
      },
      () => undefined
    );

    expect(order).toEqual([]);
    await Promise.resolve();
    expect(order).toEqual(["first:start"]);

    first.resolve();
    await Promise.all([firstRun, secondRun]);
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  it("前一个刷新失败后仍继续执行后续刷新并上报错误", async () => {
    const queue = new RefreshQueue();
    const errors: unknown[] = [];
    const order: string[] = [];

    const failed = queue.enqueue(
      async () => {
        order.push("failed");
        throw new Error("refresh failed");
      },
      (error) => errors.push(error)
    );
    const next = queue.enqueue(
      async () => {
        order.push("next");
      },
      (error) => errors.push(error)
    );

    await Promise.all([failed, next]);
    expect(order).toEqual(["failed", "next"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
  });
});
