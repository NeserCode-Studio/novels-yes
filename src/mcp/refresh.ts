/**
 * MCP 写入后的刷新分类器。
 *
 * 旧实现每次写盘都刷新整个作品库、结构树、章索引，并广播全部资源 URI；
 * 一次草稿保存也会拖着重载整部作品。这里按命令声明真正受影响的范围：
 * 需要重载哪些内存状态、要广播哪些领域事件、要通知哪些资源 URI。
 *
 * 纯函数，不访问 React 或 Tauri，便于对全部注册命令做覆盖测试。
 */

import type { DataInvalidationDomain } from "@/lib/data-events";

export interface McpRefreshContext {
  root?: string | null;
  workId?: string | null;
  chapterId?: string | null;
}

export type McpResourceKind =
  | "workspace"
  | "workspaceRecent"
  | "works"
  | "work"
  | "outline"
  | "chapters"
  | "chapter"
  | "chapterText"
  | "workStats"
  | "codexTypes"
  | "codexEntry"
  | "trash"
  | "drafts"
  | "settings";

export interface McpRefreshPlan {
  /** 需要重新装载作品库清单与作品元数据。 */
  library: boolean;
  /** 需要重载当前作品的结构树。 */
  outline: boolean;
  /** 需要重载章元信息索引。 */
  chapterMetas: boolean;
  /** 需要重载素材库内存索引。 */
  codex: boolean;
  /** 广播给界面订阅方的领域失效。 */
  domains: readonly DataInvalidationDomain[];
  /** 通过 mcp_notify_resources_changed 通知的资源 URI。 */
  uris: readonly string[];
  /** 本次写操作实际影响的作品（缺省时用调用上下文）。 */
  workId: string | null;
  /** 本次写操作实际影响的章节。 */
  chapterId: string | null;
}

export const EMPTY_REFRESH_PLAN: McpRefreshPlan = Object.freeze({
  library: false,
  outline: false,
  chapterMetas: false,
  codex: false,
  domains: [],
  uris: [],
  workId: null,
  chapterId: null,
});

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function uuidValue(value: unknown): string | null {
  const text = stringValue(value);
  return text && UUID_PATTERN.test(text) ? text : null;
}

function nestedRecord(
  record: Record<string, unknown>,
  key: string
): Record<string, unknown> {
  return asRecord(record[key]);
}

function resolveWorkId(
  args: Record<string, unknown>,
  context: McpRefreshContext,
  result: Record<string, unknown>
): string | null {
  return (
    uuidValue(args.work_id) ??
    uuidValue(result.work_id) ??
    uuidValue(nestedRecord(result, "work").id) ??
    uuidValue(result.deleted_work_id) ??
    uuidValue(context.workId)
  );
}

function resolveChapterId(
  args: Record<string, unknown>,
  context: McpRefreshContext,
  result: Record<string, unknown>
): string | null {
  return (
    uuidValue(args.chapter_id) ??
    uuidValue(nestedRecord(result, "chapter").id) ??
    uuidValue(result.chapter_id) ??
    uuidValue(context.chapterId)
  );
}

function resourceUri(
  kind: McpResourceKind,
  workId: string | null,
  chapterId: string | null,
  entryId: string | null
): string | null {
  switch (kind) {
    case "workspace":
      return "novels://workspace";
    case "workspaceRecent":
      return "novels://workspace/recent";
    case "works":
      return "novels://works";
    case "trash":
      return "novels://trash";
    case "drafts":
      return "novels://drafts";
    case "settings":
      return "novels://settings";
    case "codexTypes":
      return "novels://codex/types";
    case "codexEntry":
      return entryId ? `novels://codex/entries/${entryId}` : null;
    case "work":
      return workId ? `novels://works/${workId}` : null;
    case "outline":
      return workId ? `novels://works/${workId}/outline` : null;
    case "chapters":
      return workId ? `novels://works/${workId}/chapters` : null;
    case "chapter":
      return workId && chapterId
        ? `novels://works/${workId}/chapters/${chapterId}`
        : null;
    case "chapterText":
      return workId && chapterId
        ? `novels://works/${workId}/chapters/${chapterId}/text`
        : null;
    case "workStats":
      return workId ? `novels://works/${workId}/stats` : null;
  }
}

interface PlanInput {
  domains?: readonly DataInvalidationDomain[];
  library?: boolean;
  outline?: boolean;
  chapterMetas?: boolean;
  codex?: boolean;
  resources?: readonly McpResourceKind[];
  workId?: string | null;
  chapterId?: string | null;
  entryId?: string | null;
}

function plan(input: PlanInput): McpRefreshPlan {
  const workId = input.workId ?? null;
  const chapterId = input.chapterId ?? null;
  const uris: string[] = [];
  for (const kind of input.resources ?? []) {
    const uri = resourceUri(kind, workId, chapterId, input.entryId ?? null);
    if (uri && !uris.includes(uri)) uris.push(uri);
  }
  return {
    library: input.library ?? false,
    outline: input.outline ?? false,
    chapterMetas: input.chapterMetas ?? false,
    codex: input.codex ?? false,
    domains: [...new Set(input.domains ?? [])],
    uris,
    workId,
    chapterId,
  };
}

const NO_REFRESH_REASONS: Record<string, string> = {
  novels_workspace_create: "lifecycle",
  novels_workspace_open: "lifecycle",
  novels_workspace_close: "lifecycle",
  novels_workspace_delete: "lifecycle",
  novels_workspace_migrate: "lifecycle",
  novels_workspace_reveal: "external file manager only",
  novels_work_select: "ui selection only",
  novels_export_file: "writes outside the workspace",
};

/**
 * 分类一个已成功执行的写命令。只处理写命令；只读命令返回空计划。
 * `args` 传解析后的输入（snake_case），`result` 传命令返回值。
 */
export function planMcpRefresh(
  toolName: string,
  argsValue: unknown,
  context: McpRefreshContext = {},
  resultValue: unknown = null
): McpRefreshPlan {
  const args = asRecord(argsValue);
  const result = asRecord(resultValue);
  const workId = resolveWorkId(args, context, result);
  const chapterId = resolveChapterId(args, context, result);
  const entryId =
    uuidValue(args.entry_id) ??
    uuidValue(nestedRecord(result, "entry").id) ??
    uuidValue(result.entry_id) ??
    null;

  switch (toolName) {
    /* ---------- 工作区 ---------- */
    case "novels_workspace_set_alias":
      return plan({
        domains: ["workspace"],
        library: true,
        resources: ["workspace"],
      });

    case "novels_workspace_recent_remove":
      return plan({
        domains: ["workspace"],
        resources: ["workspaceRecent"],
      });

    case "novels_workspace_scan":
      if (args.apply === false) {
        return { ...EMPTY_REFRESH_PLAN };
      }
      return plan({
        domains: ["workspace", "works", "outline", "chapters", "trash"],
        library: true,
        outline: true,
        chapterMetas: true,
        resources: [
          "workspace",
          "workspaceRecent",
          "works",
          "trash",
          "work",
          "outline",
          "chapters",
        ],
        workId,
        chapterId,
      });

    /* ---------- 作品 ---------- */
    case "novels_work_select":
      return plan({ resources: ["workspace", "works"] });

    case "novels_work_create": {
      const createdWorkId =
        uuidValue(nestedRecord(result, "work").id) ??
        uuidValue(result.work_id) ??
        null;
      return plan({
        domains: ["workspace", "works"],
        library: true,
        resources: ["workspace", "workspaceRecent", "works", "work"],
        workId: createdWorkId,
      });
    }

    case "novels_work_update":
      return plan({
        domains: ["works"],
        library: true,
        resources: ["works", "work"],
        workId,
      });

    case "novels_work_archive":
    case "novels_work_unarchive":
      return plan({
        domains: ["workspace", "works"],
        library: true,
        resources: ["workspace", "works", "work"],
        workId,
      });

    case "novels_work_delete":
      return plan({
        domains: ["workspace", "works", "outline", "chapters", "trash"],
        library: true,
        outline: true,
        chapterMetas: true,
        resources: ["workspace", "works", "trash", "work", "outline", "chapters"],
        workId,
        chapterId,
      });

    case "novels_work_reparagraph":
      return plan({
        domains: ["chapters", "stats"],
        chapterMetas: true,
        resources: ["work", "chapters", "workStats"],
        workId,
      });

    /* ---------- 大纲 / 节点 ---------- */
    case "novels_volume_create":
    case "novels_volume_update":
    case "novels_scene_create":
    case "novels_scene_update":
    case "novels_node_move":
      return plan({
        domains: ["outline"],
        outline: true,
        resources: ["work", "outline"],
        workId,
      });

    case "novels_chapter_create":
      return plan({
        domains: ["outline", "chapters"],
        outline: true,
        chapterMetas: true,
        resources: ["work", "outline", "chapters", "chapter"],
        workId,
        chapterId,
      });

    case "novels_node_update":
      return plan({
        domains: ["outline", "chapters"],
        outline: true,
        chapterMetas: true,
        resources: ["work", "outline", "chapters", "chapter"],
        workId,
        chapterId:
          stringValue(nestedRecord(result, "node").type) === "chapter"
            ? uuidValue(nestedRecord(result, "node").id)
            : null,
      });

    case "novels_chapter_outline_update":
      return plan({
        domains: ["outline", "chapters"],
        outline: true,
        chapterMetas: true,
        resources: ["work", "outline", "chapters", "chapter"],
        workId,
        chapterId: uuidValue(args.node_id) ?? chapterId,
      });

    case "novels_node_delete":
    case "novels_outline_reconcile":
      return plan({
        domains: ["outline", "chapters", "trash"],
        outline: true,
        chapterMetas: true,
        resources: ["work", "outline", "chapters", "trash"],
        workId,
        chapterId,
      });

    /* ---------- 章节正文 ---------- */
    case "novels_chapter_save":
    case "novels_chapter_append":
    case "novels_chapter_replace":
    case "novels_chapter_split_card":
    case "novels_chapter_merge_cards":
    case "novels_chapter_history_restore":
      return plan({
        domains: ["chapters", "stats"],
        chapterMetas: true,
        resources: ["work", "chapters", "chapter", "chapterText", "workStats"],
        workId,
        chapterId,
      });

    case "novels_chapter_history_delete":
      return plan({
        domains: ["chapters"],
        chapterMetas: true,
        resources: ["chapters", "chapter"],
        workId,
        chapterId,
      });

    /* ---------- 素材库 ---------- */
    case "novels_codex_type_create":
    case "novels_codex_type_update":
    case "novels_codex_type_delete":
      return plan({
        domains: ["codex"],
        codex: true,
        resources: ["codexTypes"],
      });

    case "novels_codex_entry_create":
    case "novels_codex_entry_update":
      return plan({
        domains: ["codex"],
        codex: true,
        resources: ["codexEntry"],
        entryId,
      });

    case "novels_codex_entry_delete":
      return plan({ domains: ["codex"], codex: true });

    case "novels_codex_relation_add": {
      const fromId = uuidValue(args.from_id);
      const toId = uuidValue(args.to_id);
      const uri = resourceUri("codexEntry", null, null, fromId);
      const second = resourceUri("codexEntry", null, null, toId);
      return {
        ...plan({ domains: ["codex"], codex: true }),
        uris: [uri, second].filter((value): value is string => Boolean(value)),
      };
    }

    case "novels_codex_relation_delete":
      return plan({ domains: ["codex"], codex: true });

    case "novels_codex_mentions_scan":
      return plan({
        domains: ["codex", "chapters"],
        codex: true,
        resources: ["codexTypes", "work", "chapters"],
        workId,
      });

    /* ---------- 时间线 ---------- */
    case "novels_timeline_batch_upsert":
    case "novels_timeline_event_chapters_set":
    case "novels_timeline_emotion_point_upsert":
      return plan({ domains: ["timeline"], workId, chapterId });

    /* ---------- 草稿 ---------- */
    case "novels_draft_save":
    case "novels_draft_delete":
      return plan({
        domains: ["drafts"],
        resources: ["drafts"],
        workId,
        chapterId,
      });

    /* ---------- 导入导出 ---------- */
    case "novels_import_commit": {
      if (args.target === "chapter") {
        return plan({
          domains: ["chapters", "stats"],
          chapterMetas: true,
          resources: [
            "work",
            "chapters",
            "chapter",
            "chapterText",
            "workStats",
          ],
          workId,
          chapterId,
        });
      }
      const importedWorkId =
        uuidValue(result.work_id) ?? uuidValue(nestedRecord(result, "work").id);
      return plan({
        domains: ["workspace", "works", "outline", "chapters"],
        library: true,
        chapterMetas: false,
        resources: [
          "workspace",
          "workspaceRecent",
          "works",
          "work",
          "outline",
          "chapters",
        ],
        workId: importedWorkId,
      });
    }

    /* ---------- 统计 / 设置 ---------- */
    case "novels_stats_update":
    case "novels_stats_recalculate":
      return plan({
        domains: ["stats"],
        resources: ["work", "workStats"],
        workId,
      });

    case "novels_preferences_update":
    case "novels_app_settings_update":
      return plan({ domains: ["settings"], resources: ["settings"] });

    /* ---------- 回收站 ---------- */
    case "novels_trash_restore":
      return plan({
        domains: ["workspace", "works", "outline", "chapters", "trash"],
        library: true,
        outline: true,
        chapterMetas: true,
        resources: [
          "workspace",
          "works",
          "trash",
          "work",
          "outline",
          "chapters",
        ],
        workId,
        chapterId,
      });

    case "novels_trash_purge":
    case "novels_trash_purge_all":
      return plan({ domains: ["trash"], resources: ["trash"] });

    default:
      return { ...EMPTY_REFRESH_PLAN };
  }
}

/**
 * 所有非只读命令都必须显式分类；测试会用注册表核对。
 * 只读命令不在此集合内，计划必须为空。
 */
export const REFRESH_CLASSIFIED_IDS: ReadonlySet<string> = new Set([
  "novels_workspace_create",
  "novels_workspace_open",
  "novels_workspace_close",
  "novels_workspace_delete",
  "novels_workspace_migrate",
  "novels_workspace_set_alias",
  "novels_workspace_recent_remove",
  "novels_workspace_reveal",
  "novels_workspace_scan",
  "novels_work_select",
  "novels_work_create",
  "novels_work_update",
  "novels_work_archive",
  "novels_work_unarchive",
  "novels_work_delete",
  "novels_work_reparagraph",
  "novels_volume_create",
  "novels_chapter_create",
  "novels_scene_create",
  "novels_node_update",
  "novels_node_move",
  "novels_node_delete",
  "novels_outline_reconcile",
  "novels_volume_update",
  "novels_chapter_outline_update",
  "novels_scene_update",
  "novels_chapter_save",
  "novels_chapter_append",
  "novels_chapter_replace",
  "novels_chapter_split_card",
  "novels_chapter_merge_cards",
  "novels_chapter_history_restore",
  "novels_chapter_history_delete",
  "novels_codex_type_create",
  "novels_codex_type_update",
  "novels_codex_type_delete",
  "novels_codex_entry_create",
  "novels_codex_entry_update",
  "novels_codex_entry_delete",
  "novels_codex_relation_add",
  "novels_codex_relation_delete",
  "novels_codex_mentions_scan",
  "novels_draft_save",
  "novels_draft_delete",
  "novels_import_commit",
  "novels_export_file",
  "novels_stats_update",
  "novels_stats_recalculate",
  "novels_timeline_batch_upsert",
  "novels_timeline_event_chapters_set",
  "novels_timeline_emotion_point_upsert",
  "novels_trash_restore",
  "novels_trash_purge",
  "novels_trash_purge_all",
  "novels_preferences_update",
  "novels_app_settings_update",
]);

/** 用于诊断：空计划且没有领域与 URI 的写命令需要显式理由。 */
export function refreshSkipReason(toolName: string): string | null {
  return NO_REFRESH_REASONS[toolName] ?? null;
}
