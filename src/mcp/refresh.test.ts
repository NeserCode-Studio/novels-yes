import { describe, expect, it } from "vitest";

import { APP_COMMANDS } from "@/application/registry";
import {
  EMPTY_REFRESH_PLAN,
  REFRESH_CLASSIFIED_IDS,
  planMcpRefresh,
  refreshSkipReason,
} from "@/mcp/refresh";

const WORK_ID = "11111111-1111-4111-8111-111111111111";
const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
const ENTRY_ID = "33333333-3333-4333-8333-333333333333";

const RESOURCE_PATTERNS: readonly RegExp[] = [
  /^novels:\/\/workspace$/,
  /^novels:\/\/workspace\/recent$/,
  /^novels:\/\/works$/,
  /^novels:\/\/works\/[0-9a-f-]{36}$/i,
  /^novels:\/\/works\/[0-9a-f-]{36}\/outline$/i,
  /^novels:\/\/works\/[0-9a-f-]{36}\/chapters$/i,
  /^novels:\/\/works\/[0-9a-f-]{36}\/chapters\/[0-9a-f-]{36}$/i,
  /^novels:\/\/works\/[0-9a-f-]{36}\/chapters\/[0-9a-f-]{36}\/text$/i,
  /^novels:\/\/works\/[0-9a-f-]{36}\/stats$/i,
  /^novels:\/\/codex\/types$/,
  /^novels:\/\/codex\/entries\/[0-9a-f-]{36}$/i,
  /^novels:\/\/trash$/,
  /^novels:\/\/drafts$/,
  /^novels:\/\/settings$/,
];

function expectSupportedUris(uris: readonly string[]) {
  for (const uri of uris) {
    expect(
      RESOURCE_PATTERNS.some((pattern) => pattern.test(uri)),
      `unsupported MCP resource URI: ${uri}`
    ).toBe(true);
  }
}

describe("planMcpRefresh", () => {
  it("classifies every registered command", () => {
    for (const command of APP_COMMANDS) {
      if (command.annotations?.readOnlyHint) {
        expect(
          planMcpRefresh(command.id, {}, {}, null),
          `read-only command ${command.id} must not trigger a refresh`
        ).toEqual(EMPTY_REFRESH_PLAN);
        expect(REFRESH_CLASSIFIED_IDS.has(command.id)).toBe(false);
      } else {
        expect(
          REFRESH_CLASSIFIED_IDS.has(command.id),
          `write command ${command.id} is not covered by the refresh classifier`
        ).toBe(true);
      }
    }
  });

  it("only names registered commands", () => {
    const registered = new Set(APP_COMMANDS.map((command) => command.id));
    for (const id of REFRESH_CLASSIFIED_IDS) {
      expect(registered.has(id), `classified unknown command ${id}`).toBe(true);
    }
  });

  it("gives every deliberately empty write plan a documented reason", () => {
    for (const id of REFRESH_CLASSIFIED_IDS) {
      const result = planMcpRefresh(id, {}, {}, null);
      if (result.domains.length === 0 && result.uris.length === 0) {
        expect(refreshSkipReason(id), `missing skip reason for ${id}`).toBeTruthy();
      }
    }
  });

  it("keeps chapter body writes scoped to that chapter", () => {
    const result = planMcpRefresh(
      "novels_chapter_save",
      { work_id: WORK_ID, chapter_id: CHAPTER_ID, text: "hello" },
      { workId: WORK_ID, chapterId: CHAPTER_ID }
    );
    expect(result.library).toBe(false);
    expect(result.outline).toBe(false);
    expect(result.chapterMetas).toBe(true);
    expect(result.domains).toEqual(["chapters", "stats"]);
    expect(result.workId).toBe(WORK_ID);
    expect(result.chapterId).toBe(CHAPTER_ID);
    expect(result.uris).toEqual([
      `novels://works/${WORK_ID}`,
      `novels://works/${WORK_ID}/chapters`,
      `novels://works/${WORK_ID}/chapters/${CHAPTER_ID}`,
      `novels://works/${WORK_ID}/chapters/${CHAPTER_ID}/text`,
      `novels://works/${WORK_ID}/stats`,
    ]);
    expectSupportedUris(result.uris);
  });

  it("does not refresh the outline for stats or draft writes", () => {
    const stats = planMcpRefresh(
      "novels_stats_update",
      { work_id: WORK_ID },
      { workId: WORK_ID }
    );
    expect(stats.outline).toBe(false);
    expect(stats.chapterMetas).toBe(false);
    expect(stats.domains).toEqual(["stats"]);
    expectSupportedUris(stats.uris);

    const draft = planMcpRefresh(
      "novels_draft_save",
      { work_id: WORK_ID },
      { workId: WORK_ID }
    );
    expect(draft.outline).toBe(false);
    expect(draft.domains).toEqual(["drafts"]);
    expect(draft.uris).toEqual(["novels://drafts"]);
  });

  it("uses the created work or entry id from the result", () => {
    const work = planMcpRefresh(
      "novels_work_create",
      { title: "New" },
      {},
      { work: { id: WORK_ID } }
    );
    expect(work.library).toBe(true);
    expect(work.workId).toBe(WORK_ID);
    expect(work.uris).toContain(`novels://works/${WORK_ID}`);

    const entry = planMcpRefresh(
      "novels_codex_entry_update",
      {},
      {},
      { entry: { id: ENTRY_ID } }
    );
    expect(entry.codex).toBe(true);
    expect(entry.uris).toEqual([`novels://codex/entries/${ENTRY_ID}`]);
  });

  it("does not refresh for read-only scans or external exports", () => {
    expect(
      planMcpRefresh("novels_workspace_scan", { apply: false })
    ).toEqual(EMPTY_REFRESH_PLAN);
    expect(planMcpRefresh("novels_export_file", {})).toEqual(EMPTY_REFRESH_PLAN);
    expect(planMcpRefresh("novels_workspace_reveal", {})).toEqual(
      EMPTY_REFRESH_PLAN
    );
  });

  it("classifies timeline writes without inventing a resource route", () => {
    const result = planMcpRefresh(
      "novels_timeline_batch_upsert",
      { work_id: WORK_ID },
      { workId: WORK_ID }
    );
    expect(result.domains).toEqual(["timeline"]);
    expect(result.uris).toEqual([]);
    expect(result.workId).toBe(WORK_ID);
  });

  it("falls back safely for unknown tools", () => {
    expect(planMcpRefresh("novels_unknown_tool", {})).toEqual(EMPTY_REFRESH_PLAN);
    expect(refreshSkipReason("novels_unknown_tool")).toBeNull();
  });
});
