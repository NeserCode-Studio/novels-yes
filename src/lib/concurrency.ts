/**
 * 有界并发工具。
 *
 * 磁盘装载、全文检索这类工作是 IO 密集型，串行会明显拖慢启动与大作品
 * 搜索；但无限并行又会打开过多文件句柄。这里固定并发上限，并保证结果
 * 顺序与输入一致，让调用方的排序、进度和截断逻辑保持确定性。
 */

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const width = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: width }, () => runWorker()));
  return results;
}
