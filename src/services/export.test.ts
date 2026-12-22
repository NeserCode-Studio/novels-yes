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

import { buildExportText, type ExportOptions } from "./export";
import { chapterFile, outlineFile, workMetaFile } from "./paths";
import type { Chapter, OutlineNode } from "@/shared/schema";

const ROOT = "C:/ws";
const WORK_ID = "10000000-0000-4000-8000-000000000001";
const VOL_A = "20000000-0000-4000-8000-000000000001";
const VOL_B = "20000000-0000-4000-8000-000000000002";
const A1 = "30000000-0000-4000-8000-000000000001";
const A2 = "30000000-0000-4000-8000-000000000002";
const LOOSE = "30000000-0000-4000-8000-000000000003";
const B1 = "30000000-0000-4000-8000-000000000004";
const B2 = "30000000-0000-4000-8000-000000000005";
const NOW = 1_700_000_000_000;

const OPTIONS: ExportOptions = {
  format: "txt",
  includeChapterTitle: true,
  includeVolumeTitle: true,
  indentParagraph: false,
  newline: "lf",
  titleFormat: "plain",
};

function outlineNode(
  input: Pick<OutlineNode, "id" | "type" | "title" | "parentId" | "order"> &
    Partial<Pick<OutlineNode, "preface">>
): OutlineNode {
  return {
    status: "draft",
    synopsis: "",
    plotSummary: "",
    preface: "",
    collapsed: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...input,
  };
}

function chapter(id: string, title: string, text: string): Chapter {
  return {
    id,
    title,
    status: "draft",
    cards: [
      {
        id: id.replace("3000", "4000"),
        text,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    revision: 0,
    history: [],
    cursor: { cardIndex: 0, offset: 0 },
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("export service ordering", () => {
  let mock: TauriFsMock;

  beforeEach(() => {
    mock = createTauriFsMock();
    fsMock.current = mock;

    mock.put(
      ROOT,
      workMetaFile(WORK_ID),
      JSON.stringify({
        id: WORK_ID,
        title: "测试作品",
        type: "",
        synopsis: "",
        autoParagraph: true,
        cover: "",
        archived: false,
        createdAt: NOW,
        updatedAt: NOW,
      })
    );
    mock.put(
      ROOT,
      outlineFile(WORK_ID),
      JSON.stringify({
        nodes: [
          outlineNode({
            id: VOL_A,
            type: "volume",
            title: "第一卷",
            parentId: null,
            order: 0,
            preface: "第一卷卷首语",
          }),
          outlineNode({
            id: A1,
            type: "chapter",
            title: "A1",
            parentId: VOL_A,
            order: 0,
          }),
          outlineNode({
            id: A2,
            type: "chapter",
            title: "A2",
            parentId: VOL_A,
            order: 1,
          }),
          outlineNode({
            id: LOOSE,
            type: "chapter",
            title: "游离章",
            parentId: null,
            order: 1,
          }),
          outlineNode({
            id: VOL_B,
            type: "volume",
            title: "第二卷",
            parentId: null,
            order: 2,
          }),
          outlineNode({
            id: B1,
            type: "chapter",
            title: "B1",
            parentId: VOL_B,
            order: 0,
          }),
          outlineNode({
            id: B2,
            type: "chapter",
            title: "B2",
            parentId: VOL_B,
            order: 1,
          }),
        ],
      })
    );

    for (const item of [
      chapter(A1, "A1", "甲一"),
      chapter(A2, "A2", "甲二"),
      chapter(LOOSE, "游离章", "游离正文"),
      chapter(B1, "B1", "乙一"),
      chapter(B2, "B2", "乙二"),
    ]) {
      mock.put(ROOT, chapterFile(WORK_ID, item.id), JSON.stringify(item));
    }
  });

  it("按结构树视觉顺序展开，卷内章不会与其它卷按局部 order 串排", async () => {
    const text = await buildExportText(ROOT, WORK_ID, OPTIONS);

    expect(text).toBe(
      [
        "第一卷",
        "第一卷卷首语",
        "A1",
        "甲一",
        "A2",
        "甲二",
        "游离章",
        "游离正文",
        "第二卷",
        "B1",
        "乙一",
        "B2",
        "乙二",
      ].join("\n\n") + "\n"
    );
  });
});
