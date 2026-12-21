import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTauriFsMock, type TauriFsMock } from "@/test/tauri-fs-mock";

const fsMock = vi.hoisted<{ current: TauriFsMock | null }>(() => ({
  current: null,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown>) => {
    if (!fsMock.current) throw new Error("fs mock not initialized");
    return fsMock.current.invoke(cmd, args);
  },
}));

import { RevisionConflictError } from "@/application/errors";
import { saveChapterCommand } from "@/application/chapter";
import {
  cardsToText,
  countWords,
  deleteChapter,
  loadChapter,
  loadChapterMeta,
  loadChapterMetas,
  saveChapter,
} from "./chapter";
import { chapterFile, chapterIndexFile, chapterTextFile, outlineFile } from "./paths";
import { loadOutline, moveNode, saveOutline } from "./outline";
import type { Chapter } from "@/shared/schema";

const ROOT = "C:/ws";
const WORK_ID = "11111111-1111-4111-8111-111111111111";
const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";
const CARD_ID = "44444444-4444-4444-8444-444444444444";

function chapterFixture(overrides: Partial<Chapter> = {}): Chapter {
  const now = 1_700_000_000_000;
  return {
    id: CHAPTER_ID,
    title: "第一章",
    status: "draft",
    cards: [
      {
        id: CARD_ID,
        text: "第一段",
        createdAt: now,
        updatedAt: now,
      },
    ],
    revision: 0,
    history: [],
    cursor: { cardIndex: 0, offset: 0 },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("chapter service", () => {
  let mock: TauriFsMock;

  beforeEach(() => {
    mock = createTauriFsMock();
    fsMock.current = mock;
  });

  it("保存章节时同步写入 json/txt 并递增 revision 与历史快照", async () => {
    const first = await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    expect(first.revision).toBe(1);
    await loadChapterMetas(ROOT, WORK_ID);

    const updated = {
      ...first,
      cards: [
        {
          ...first.cards[0],
          text: "改过的第一段",
        },
      ],
    };
    const second = await saveChapter(ROOT, WORK_ID, updated, true);
    expect(second.revision).toBe(2);
    expect(second.history).toHaveLength(1);
    expect(second.history[0].cards[0].text).toBe("第一段");
    expect(mock.read(ROOT, chapterTextFile(WORK_ID, CHAPTER_ID))).toBe(
      "改过的第一段"
    );

    const index = JSON.parse(mock.read(ROOT, chapterIndexFile(WORK_ID)) ?? "{}");
    expect(index.chapters[CHAPTER_ID].words).toBe(
      countWords("改过的第一段")
    );
    expect(index.sources[CHAPTER_ID].size).toBeGreaterThan(0);
  });

  it("chapter 文件损坏时保存失败并保留原文件与备份", async () => {
    const file = chapterFile(WORK_ID, CHAPTER_ID);
    mock.put(ROOT, file, "{ not valid json");
    await expect(
      saveChapter(ROOT, WORK_ID, chapterFixture(), true)
    ).rejects.toMatchObject({ code: "data_corrupt" });
    expect(mock.read(ROOT, file)).toBe("{ not valid json");
    expect(
      Array.from(mock.files.keys()).some((key) => key.includes(".corrupt-"))
    ).toBe(true);
  });

  it("json 写入失败时回滚派生 txt，不留下不一致的文本", async () => {
    const first = await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    const updated = {
      ...first,
      cards: [{ ...first.cards[0], text: "新的文本" }],
    };
    mock.failNextWrite(ROOT, chapterFile(WORK_ID, CHAPTER_ID));
    await expect(saveChapter(ROOT, WORK_ID, updated, true)).rejects.toThrow(
      "disk full"
    );
    expect(mock.read(ROOT, chapterTextFile(WORK_ID, CHAPTER_ID))).toBe(
      cardsToText(first.cards)
    );
    const disk = JSON.parse(mock.read(ROOT, chapterFile(WORK_ID, CHAPTER_ID))!);
    expect(disk.revision).toBe(first.revision);
  });

  it("loadChapterMetas 命中缓存，磁盘文件变化后重建", async () => {
    await saveChapter(ROOT, WORK_ID, chapterFixture({ id: CHAPTER_ID }), false);
    const first = await loadChapterMetas(ROOT, WORK_ID);
    expect(first[CHAPTER_ID].words).toBe(countWords("第一段"));

    /* 只改索引里的字数，确认缓存命中时返回索引内容而不重读章文件 */
    const index = JSON.parse(mock.read(ROOT, chapterIndexFile(WORK_ID))!);
    index.chapters[CHAPTER_ID].words = 999;
    mock.put(ROOT, chapterIndexFile(WORK_ID), JSON.stringify(index));
    const cached = await loadChapterMetas(ROOT, WORK_ID);
    expect(cached[CHAPTER_ID].words).toBe(999);

    /* 章文件发生变化（size 改变）后缓存失效并重建 */
    const diskChapter = JSON.parse(
      mock.read(ROOT, chapterFile(WORK_ID, CHAPTER_ID))!
    );
    diskChapter.cards[0].text = "磁盘上被外部改长的第一段内容";
    mock.put(ROOT, chapterFile(WORK_ID, CHAPTER_ID), JSON.stringify(diskChapter));
    const refreshed = await loadChapterMetas(ROOT, WORK_ID);
    expect(refreshed[CHAPTER_ID].words).toBe(
      countWords("磁盘上被外部改长的第一段内容")
    );
  });

  it("损坏的章节索引被备份后按磁盘重建", async () => {
    await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    mock.put(ROOT, chapterIndexFile(WORK_ID), "{ broken index");
    const metas = await loadChapterMetas(ROOT, WORK_ID);
    expect(metas[CHAPTER_ID].title).toBe("第一章");
    const rebuilt = JSON.parse(mock.read(ROOT, chapterIndexFile(WORK_ID))!);
    expect(rebuilt.chapters[CHAPTER_ID].title).toBe("第一章");
    expect(
      Array.from(mock.files.keys()).some((key) =>
        key.includes("chapter-index.json.corrupt-")
      )
    ).toBe(true);
  });

  it("loadChapterMeta 只刷新单章索引条目而不触发整部重扫", async () => {
    await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    await saveChapter(
      ROOT,
      WORK_ID,
      chapterFixture({ id: OTHER_ID, title: "第二章" }),
      false
    );
    await loadChapterMetas(ROOT, WORK_ID);

    const disk = JSON.parse(mock.read(ROOT, chapterFile(WORK_ID, CHAPTER_ID))!);
    disk.title = "改标题";
    disk.revision += 1;
    disk.cards[0].text = "新内容";
    mock.put(ROOT, chapterFile(WORK_ID, CHAPTER_ID), JSON.stringify(disk));

    const meta = await loadChapterMeta(ROOT, WORK_ID, CHAPTER_ID);
    expect(meta?.title).toBe("改标题");
    const index = JSON.parse(mock.read(ROOT, chapterIndexFile(WORK_ID))!);
    expect(index.chapters[CHAPTER_ID].title).toBe("改标题");
    expect(index.chapters[OTHER_ID].title).toBe("第二章");
  });

  it("删除章节会清掉 json/txt 与索引条目", async () => {
    await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    await saveChapter(
      ROOT,
      WORK_ID,
      chapterFixture({ id: OTHER_ID, title: "第二章" }),
      false
    );
    await loadChapterMetas(ROOT, WORK_ID);
    await deleteChapter(ROOT, WORK_ID, CHAPTER_ID);
    expect(mock.read(ROOT, chapterFile(WORK_ID, CHAPTER_ID))).toBeUndefined();
    expect(
      mock.read(ROOT, chapterTextFile(WORK_ID, CHAPTER_ID))
    ).toBeUndefined();
    const index = JSON.parse(mock.read(ROOT, chapterIndexFile(WORK_ID))!);
    expect(index.chapters[CHAPTER_ID]).toBeUndefined();
    expect(index.chapters[OTHER_ID]).toBeDefined();
  });

  it("expectedRevision 与磁盘不一致时抛出 RevisionConflictError", async () => {
    const saved = await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    await expect(
      saveChapter(
        ROOT,
        WORK_ID,
        { ...saved, revision: 99 },
        true,
        true,
        saved.revision - 1
      )
    ).rejects.toBeInstanceOf(RevisionConflictError);
  });
});

describe("saveChapterCommand", () => {
  let mock: TauriFsMock;

  beforeEach(() => {
    mock = createTauriFsMock();
    fsMock.current = mock;
  });

  it("无改动时返回 wrote=false 且不写盘", async () => {
    const saved = await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    const result = await saveChapterCommand({
      root: ROOT,
      workId: WORK_ID,
      chapter: saved,
      cards: saved.cards,
      source: "ui",
    });
    expect(result.wrote).toBe(false);
    expect(result.chapter.revision).toBe(saved.revision);
    const disk = JSON.parse(mock.read(ROOT, chapterFile(WORK_ID, CHAPTER_ID))!);
    expect(disk.revision).toBe(saved.revision);
  });

  it("并发的两次保存串行执行并依次递增 revision", async () => {
    const saved = await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    const nextA = [{ ...saved.cards[0], text: "A" }];
    const nextB = [{ ...saved.cards[0], text: "B" }];
    const [a, b] = await Promise.all([
      saveChapterCommand({
        root: ROOT,
        workId: WORK_ID,
        chapter: saved,
        cards: nextA,
      }),
      saveChapterCommand({
        root: ROOT,
        workId: WORK_ID,
        chapter: saved,
        cards: nextB,
      }),
    ]);
    expect(a.chapter.revision).toBe(saved.revision + 1);
    expect(b.chapter.revision).toBe(saved.revision + 2);
    const disk = await loadChapter(ROOT, WORK_ID, CHAPTER_ID);
    expect(disk?.revision).toBe(saved.revision + 2);
    expect(disk?.cards[0].text).toBe("B");
  });

  it("expectedRevision 过期时拒绝写入", async () => {
    const saved = await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    await expect(
      saveChapterCommand({
        root: ROOT,
        workId: WORK_ID,
        chapter: saved,
        cards: [{ ...saved.cards[0], text: "stale" }],
        expectedRevision: saved.revision - 1,
      })
    ).rejects.toBeInstanceOf(RevisionConflictError);
    const disk = await loadChapter(ROOT, WORK_ID, CHAPTER_ID);
    expect(disk?.cards[0].text).toBe("第一段");
  });

  it("回调失败不会回滚已完成保存", async () => {
    const saved = await saveChapter(ROOT, WORK_ID, chapterFixture(), false);
    const onSaved = vi.fn(async () => {
      throw new Error("callback failed");
    });
    const result = await saveChapterCommand(
      {
        root: ROOT,
        workId: WORK_ID,
        chapter: saved,
        cards: [{ ...saved.cards[0], text: "已保存" }],
      },
      { onSaved }
    );
    expect(result.wrote).toBe(true);
    expect(onSaved).toHaveBeenCalledTimes(1);
    const disk = await loadChapter(ROOT, WORK_ID, CHAPTER_ID);
    expect(disk?.cards[0].text).toBe("已保存");
  });
});

describe("outline service moveNode", () => {
  let mock: TauriFsMock;

  beforeEach(() => {
    mock = createTauriFsMock();
    fsMock.current = mock;
  });

  it("同级移动与跨父级移动都会重排 order", async () => {
    const now = Date.now();
    const v1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const v2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const c1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const c2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const c3 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    await saveOutline(ROOT, WORK_ID, {
      nodes: [
        { id: v1, type: "volume", title: "卷一", parentId: null, order: 0, status: "draft", synopsis: "", plotSummary: "", preface: "", collapsed: false, createdAt: now, updatedAt: now },
        { id: v2, type: "volume", title: "卷二", parentId: null, order: 1, status: "draft", synopsis: "", plotSummary: "", preface: "", collapsed: false, createdAt: now, updatedAt: now },
        { id: c1, type: "chapter", title: "章一", parentId: v1, order: 0, status: "draft", synopsis: "", plotSummary: "", preface: "", collapsed: false, createdAt: now, updatedAt: now },
        { id: c2, type: "chapter", title: "章二", parentId: v1, order: 1, status: "draft", synopsis: "", plotSummary: "", preface: "", collapsed: false, createdAt: now, updatedAt: now },
        { id: c3, type: "chapter", title: "章三", parentId: null, order: 2, status: "draft", synopsis: "", plotSummary: "", preface: "", collapsed: false, createdAt: now, updatedAt: now },
      ],
    });

    const moved = await moveNode(ROOT, WORK_ID, c1, v1, 1);
    const orderIn = (outline: typeof moved, parentId: string | null) =>
      outline.nodes
        .filter((n) => n.parentId === parentId)
        .sort((a, b) => a.order - b.order)
        .map((n) => n.id);
    expect(orderIn(moved, v1)).toEqual([c2, c1]);

    const across = await moveNode(ROOT, WORK_ID, c3, v2, 0);
    expect(across.nodes.find((n) => n.id === c3)?.parentId).toBe(v2);
    expect(orderIn(across, null)).toEqual([v1, v2]);
    expect(orderIn(across, v2)).toEqual([c3]);

    const persisted = await loadOutline(ROOT, WORK_ID);
    expect(persisted.nodes.find((n) => n.id === c3)?.parentId).toBe(v2);
    expect(mock.read(ROOT, outlineFile(WORK_ID))).toContain(c3);
  });
});
