import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocalStorageState } from "ahooks";

import { useI18n } from "@/composables";
import { OutlineContext, type OutlineContextValue, type OutlineLoadError } from "./outline";
import { useLongTask } from "./long-task";
import { useWorkspace } from "./workspace";
import { useLibrary } from "./library";
import { loadOutline } from "@/services/outline";
import { describeDataFailure } from "@/services/data-integrity";
import { loadChapterMeta, loadChapterMetas } from "@/services/chapter";
import { createLogger } from "@/lib/logger";
import { matchesInvalidation, subscribeDataInvalidated } from "@/lib/data-events";
import type { OutlineNode } from "@/shared/schema";
import type { ChapterMeta } from "@/services/chapter";

const log = createLogger("OutlineProvider");

const LAST_CHAPTER_KEY = "novels-yes:last-chapter";

export function OutlineProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { run: runLongTask } = useLongTask();
  const { root } = useWorkspace();
  const { currentWorkId, setCurrentWorkId } = useLibrary();

  const [outline, setOutline] = useState<{ nodes: OutlineNode[] }>({
    nodes: [],
  });
  const [loadError, setLoadError] = useState<OutlineLoadError | null>(null);
  const [currentChapterId, setCurrentChapterId] = useState<string | null>(null);
  /** 阅读位置：滚动正文时更新，只驱动结构树高亮。 */
  const [readingChapterId, setReadingChapterId] = useState<string | null>(null);
  const [pendingParagraphId, setPendingParagraphId] = useState<string | null>(
    null
  );
  const [chapterMetas, setChapterMetas] = useState<Record<string, ChapterMeta>>(
    {}
  );
  const pendingJumpRef = useRef<{ workId: string; chapterId: string } | null>(
    null
  );
  const [lastByWork, setLastByWork] = useLocalStorageState<
    Record<string, string>
  >(LAST_CHAPTER_KEY, { defaultValue: {} });

  /** 切换作品时装载结构树，并恢复上次打开的章节。 */
  useEffect(() => {
    if (!root || !currentWorkId) {
      setOutline({ nodes: [] });
      setLoadError(null);
      setCurrentChapterId(null);
      setReadingChapterId(null);
      setPendingParagraphId(null);
      return;
    }
    let alive = true;
    setLoadError(null);
    loadOutline(root, currentWorkId)
      .then((next) => {
        if (!alive) return;
        setOutline(next);
        setLoadError(null);
        const pending = pendingJumpRef.current;
        const requested =
          pending?.workId === currentWorkId &&
          next.nodes.some((node) => node.id === pending.chapterId)
            ? pending.chapterId
            : null;
        if (requested) pendingJumpRef.current = null;
        const remembered = (lastByWork ?? {})[currentWorkId] ?? null;
        const exists =
          remembered && next.nodes.some((n) => n.id === remembered);
        setCurrentChapterId(requested ?? (exists ? remembered : null));
        setReadingChapterId(null);
      })
      .catch((err) => {
        log.error("outline load failed", err);
        if (!alive) return;
        setOutline({ nodes: [] });
        setCurrentChapterId(null);
        setLoadError({ ...describeDataFailure(err), root, workId: currentWorkId });
      });
    return () => {
      alive = false;
    };
    // lastByWork 只在装载时读一次，不作为依赖以免重复装载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, currentWorkId]);

  /**
   * 其它页面改了当前作品的结构（回收站恢复、深度扫描、维护脚本）时
   * 重载树，但不动当前打开的章节。MCP 写入由 bridge 直接调用 reload，
   * 这里忽略 MCP 来源，避免同一次写入重载两遍。
   */
  useEffect(() => {
    if (!currentWorkId || !currentChapterId) return;
    setLastByWork({ ...(lastByWork ?? {}), [currentWorkId]: currentChapterId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentWorkId, currentChapterId]);

  /*
   * 阅读位置跟随编辑目标。
   *
   * 点结构树、点"下一章"、草稿箱跳章，都是"人去哪一章"的显式指令，
   * 阅读位置必须立刻跟上，否则高亮还停在上一章，像是点错了。
   * 反过来（滚动改阅读位置）不碰这里——那正是二者要分开的原因。
   */
  useEffect(() => {
    setReadingChapterId(currentChapterId);
  }, [currentChapterId]);

  const reload = useCallback(async () => {
    if (!root || !currentWorkId) return;
    try {
      const next = await loadOutline(root, currentWorkId);
      setOutline(next);
      setLoadError(null);
    } catch (err) {
      log.error("outline reload failed", err);
      setLoadError({ ...describeDataFailure(err), root, workId: currentWorkId });
      throw err;
    }
  }, [root, currentWorkId]);

  /** 订阅外部结构变更；换作品时旧订阅立即失效，避免写回旧快照。 */
  useEffect(() => {
    if (!root || !currentWorkId) return;
    let alive = true;
    const unsubscribe = subscribeDataInvalidated((detail) => {
      if (detail.source === "mcp") return;
      if (
        !matchesInvalidation(detail, {
          domains: ["outline"],
          root,
          workId: currentWorkId,
        })
      ) {
        return;
      }
      void (async () => {
        try {
          const next = await loadOutline(root, currentWorkId);
          if (!alive) return;
          setOutline(next);
          setLoadError(null);
        } catch (err) {
          log.error("outline reload failed", err);
          if (!alive) return;
          setLoadError({
            ...describeDataFailure(err),
            root,
            workId: currentWorkId,
          });
        }
      })();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [root, currentWorkId]);

  const openChapter = useCallback(
    (workId: string, chapterId: string, paragraphId: string | null = null) => {
      setPendingParagraphId(paragraphId);
      pendingJumpRef.current = { workId, chapterId };
      if (workId === currentWorkId) {
        if (outline.nodes.some((node) => node.id === chapterId)) {
          pendingJumpRef.current = null;
        }
        setCurrentChapterId(chapterId);
        return;
      }
      setCurrentWorkId(workId);
    },
    [currentWorkId, outline.nodes, setCurrentWorkId]
  );

  /** 章元信息（字数 / 正文更新时间）：切作品时读一次，保存后再刷新。 */
  const reloadChapterMetas = useCallback(async () => {
    if (!root || !currentWorkId) {
      setChapterMetas({});
      return;
    }
    setChapterMetas(await loadChapterMetas(root, currentWorkId));
  }, [root, currentWorkId]);

  const refreshChapterMeta = useCallback(
    async (chapterId: string) => {
      if (!root || !currentWorkId) return;
      const meta = await loadChapterMeta(root, currentWorkId, chapterId);
      if (!meta) return;
      setChapterMetas((prev) => ({ ...prev, [chapterId]: meta }));
    },
    [root, currentWorkId]
  );

  /** 维护类章节写入（段落整理、恢复）后同步字数与更新时间。 */
  useEffect(() => {
    if (!root || !currentWorkId) return;
    return subscribeDataInvalidated((detail) => {
      if (detail.source === "mcp") return;
      if (
        !matchesInvalidation(detail, {
          domains: ["chapters"],
          root,
          workId: currentWorkId,
        })
      ) {
        return;
      }
      const work = detail.chapterId
        ? refreshChapterMeta(detail.chapterId)
        : reloadChapterMetas();
      void work.catch((err) => log.warn("chapter meta refresh failed", err));
    });
  }, [
    root,
    currentWorkId,
    refreshChapterMeta,
    reloadChapterMetas,
  ]);

  const chapters = useMemo(
    () =>
      outline.nodes
        .filter((n) => n.type === "chapter")
        .sort((a, b) => a.order - b.order),
    [outline]
  );

  const volumes = useMemo(
    () =>
      outline.nodes
        .filter((n) => n.type === "volume")
        .sort((a, b) => a.order - b.order),
    [outline]
  );

  const metasKey = useMemo(
    () => chapters.map((c) => c.id).join(","),
    [chapters]
  );
  useEffect(() => {
    if (!root || !currentWorkId) {
      setChapterMetas({});
      return;
    }
    let alive = true;
    void runLongTask(
      {
        title: t("LongTask.chapterIndex.title"),
        description: t("LongTask.chapterIndex.description"),
      },
      async (task) => {
        const next = await loadChapterMetas(root, currentWorkId, (progress) => {
          task.update({
            done: progress.done,
            total: progress.total,
            detail: progress.title
              ? `${progress.done}/${progress.total} · ${progress.title}`
              : t(
                  progress.phase === "write"
                    ? "LongTask.chapterIndex.writing"
                    : "LongTask.chapterIndex.scanning"
                ),
          });
        });
        if (alive) setChapterMetas(next);
      }
    ).catch((err) => log.error("chapter index load failed", err));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, currentWorkId, metasKey]);

  const value = useMemo<OutlineContextValue>(
    () => ({
      outline,
      loadError,
      currentChapterId,
      readingChapterId,
      pendingParagraphId,
      setPendingParagraphId,
      setReadingChapterId,
      chapters,
      volumes,
      chapterMetas,
      setOutline,
      setCurrentChapterId,
      openChapter,
      reload,
      reloadChapterMetas,
      refreshChapterMeta,
    }),
    [
      outline,
      loadError,
      currentChapterId,
      readingChapterId,
      pendingParagraphId,
      chapters,
      volumes,
      chapterMetas,
      openChapter,
      reload,
      reloadChapterMetas,
      refreshChapterMeta,
    ]
  );

  return (
    <OutlineContext.Provider value={value}>{children}</OutlineContext.Provider>
  );
}
