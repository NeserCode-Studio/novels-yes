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

import { saveOutline } from "./outline";
import { saveOutlineNodeFields } from "./outline-actions";
import { loadOutline } from "./outline";

const ROOT = "C:/ws";
const WORK_ID = "11111111-1111-4111-8111-111111111111";
const VOLUME_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHAPTER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW = 1_700_000_000_000;

async function seedOutline() {
  await saveOutline(ROOT, WORK_ID, {
    nodes: [
      {
        id: VOLUME_ID,
        type: "volume",
        title: "卷一",
        parentId: null,
        order: 0,
        status: "draft",
        synopsis: "",
        plotSummary: "",
        preface: "",
        collapsed: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: CHAPTER_ID,
        type: "chapter",
        title: "第一章",
        parentId: VOLUME_ID,
        order: 0,
        status: "draft",
        synopsis: "",
        plotSummary: "",
        preface: "",
        collapsed: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  });
}

describe("outline collapsed persistence", () => {
  let mock: TauriFsMock;

  beforeEach(async () => {
    mock = createTauriFsMock();
    fsMock.current = mock;
    await seedOutline();
  });

  it("卷折叠状态保存到 outline.json，重新读取时保持", async () => {
    await saveOutlineNodeFields(ROOT, WORK_ID, VOLUME_ID, { collapsed: true });
    const persisted = await loadOutline(ROOT, WORK_ID);
    expect(
      persisted.nodes.find((node) => node.id === VOLUME_ID)?.collapsed
    ).toBe(true);
    expect(mock.read(ROOT, `works/${WORK_ID}/outline.json`)).toContain(
      '"collapsed": true'
    );
  });

  it("章节点不接受 collapsed 字段，也不被卷折叠影响", async () => {
    await expect(
      saveOutlineNodeFields(ROOT, WORK_ID, CHAPTER_ID, { collapsed: true })
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await saveOutlineNodeFields(ROOT, WORK_ID, VOLUME_ID, { collapsed: true });
    const persisted = await loadOutline(ROOT, WORK_ID);
    expect(
      persisted.nodes.find((node) => node.id === CHAPTER_ID)?.collapsed
    ).toBe(false);
  });
});
