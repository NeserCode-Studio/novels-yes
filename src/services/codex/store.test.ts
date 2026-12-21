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

import { isV2Migrated, loadTypes, migrateToV2 } from "./store";
import {
  codexEntryFileShared,
  codexLegacyBackupDir,
  codexRelationsFile,
  codexTypesFile,
  codexV2MarkerFile,
} from "../paths";

const ROOT = "C:/ws";
const ENTRY_A = "11111111-1111-4111-8111-111111111111";
const ENTRY_B = "22222222-2222-4222-8222-222222222222";
const NOW = 1_700_000_000_000;

function legacyEntry(
  id: string,
  type: string,
  name: string,
  extra: Record<string, unknown> = {}
): string {
  return JSON.stringify({
    id,
    type,
    name,
    aliases: [],
    tags: [],
    body: `${name}的正文`,
    attributes: {},
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
  });
}

const CUSTOM_TYPES = JSON.stringify([
  {
    id: "custom-secret",
    label: "秘传",
    color: { light: "#111111", dark: "#eeeeee" },
    fields: [],
    relationVocab: [],
    builtin: false,
    order: 100,
  },
]);

describe("codex store migration", () => {
  let mock: TauriFsMock;

  beforeEach(() => {
    mock = createTauriFsMock();
    fsMock.current = mock;
  });

  it("没有旧条目时只播种类型并写磁盘标记", async () => {
    expect(await isV2Migrated(ROOT)).toBe(false);

    const report = await migrateToV2(ROOT);

    expect(report).toMatchObject({ entries: 0, relations: 0, backedUp: false });
    expect(mock.read(ROOT, codexV2MarkerFile())).toBeTruthy();
    expect(mock.read(ROOT, codexTypesFile())).toBeTruthy();
    expect(await isV2Migrated(ROOT)).toBe(true);
  });

  it("迁移旧条目后重复运行不再改关系、备份或自定义类型", async () => {
    mock.put(ROOT, codexTypesFile(), CUSTOM_TYPES);
    mock.put(
      ROOT,
      codexEntryFileShared(ENTRY_A),
      legacyEntry(ENTRY_A, "character", "林风", {
        attributes: { age: "二十" },
        relations: [{ targetId: ENTRY_B, kind: "belongs" }],
      })
    );
    mock.put(
      ROOT,
      codexEntryFileShared(ENTRY_B),
      legacyEntry(ENTRY_B, "faction", "青云宗")
    );

    const first = await migrateToV2(ROOT);
    expect(first.entries).toBe(2);
    expect(first.relations).toBe(1);
    expect(first.backedUp).toBe(true);

    const backupA = mock.read(ROOT, `${codexLegacyBackupDir()}/entries/${ENTRY_A}.json`);
    expect(backupA).toContain('"type"');

    const relationRaw = mock.read(ROOT, codexRelationsFile());
    expect(relationRaw).toBeTruthy();
    const relations = JSON.parse(relationRaw!).relations as Array<
      Record<string, unknown>
    >;
    expect(relations).toHaveLength(1);
    expect(relations[0]).toMatchObject({
      fromId: ENTRY_A,
      toId: ENTRY_B,
      kind: "属于",
      inverseKind: "成员",
    });

    const migratedA = JSON.parse(
      mock.read(ROOT, codexEntryFileShared(ENTRY_A))!
    );
    expect(migratedA.typeId).toBe("character");

    const second = await migrateToV2(ROOT);
    expect(second).toMatchObject({ entries: 0, relations: 0, backedUp: false });
    expect(
      JSON.parse(mock.read(ROOT, codexRelationsFile())!).relations
    ).toHaveLength(1);
    expect(
      mock.read(ROOT, `${codexLegacyBackupDir()}/entries/${ENTRY_A}.json`)
    ).toBe(backupA);

    const types = await loadTypes(ROOT);
    expect(types.some((type) => type.id === "custom-secret")).toBe(true);
  });

  it("已是 V2 的条目原样保留，缺标记时也不重建关系", async () => {
    const v2Entry = JSON.stringify({
      id: ENTRY_A,
      typeId: "character",
      name: "林风",
      aliases: ["小林"],
      tags: [],
      summary: "摘要",
      body: "正文",
      fields: { age: { kind: "text", value: "二十" } },
      scope: { kind: "workspace" },
      createdAt: NOW,
      updatedAt: NOW,
    });
    mock.put(ROOT, codexEntryFileShared(ENTRY_A), v2Entry);
    mock.put(
      ROOT,
      codexRelationsFile(),
      JSON.stringify({
        relations: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            fromId: ENTRY_A,
            toId: ENTRY_B,
            kind: "盟友",
            inverseKind: "盟友",
            order: 0,
          },
        ],
      })
    );

    const report = await migrateToV2(ROOT);

    expect(report).toMatchObject({ entries: 0, relations: 0, backedUp: false });
    expect(mock.read(ROOT, codexEntryFileShared(ENTRY_A))).toBe(v2Entry);
    expect(
      JSON.parse(mock.read(ROOT, codexRelationsFile())!).relations
    ).toHaveLength(1);
    expect(mock.read(ROOT, `${codexLegacyBackupDir()}/types.json`)).toBeUndefined();
  });

  it("loadTypes 在内容未变化时不重复写盘", async () => {
    await loadTypes(ROOT);
    const key = `${ROOT}\u0000${codexTypesFile()}`;
    const firstModified = mock.files.get(key)?.modified;

    await loadTypes(ROOT);

    expect(mock.files.get(key)?.modified).toBe(firstModified);
  });
});
