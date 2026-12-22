/**
 * 写后刷新的独立串行链。
 *
 * 刷新不再占着 MCP 命令队列槽：命令完成后立即释放队列并回复客户端，
 * 刷新按写入顺序在本链上依次执行。这样下一次 MCP 写不必等待上一
 * 次的全量重载，同时同一时刻仍只有一个刷新在读内存索引。
 */
export class RefreshQueue {
  private tail: Promise<void> = Promise.resolve();

  enqueue(
    task: () => Promise<void>,
    onError: (error: unknown) => void
  ): Promise<void> {
    const run = this.tail
      .then(task)
      .catch((error) => {
        onError(error);
      })
      .then(() => undefined);
    this.tail = run;
    return run;
  }
}
