import { AppError } from "@/application/errors";
import { withKeyedLock, workLockKey } from "@/application/locks";
import { createLogger } from "@/lib/logger";
import {
  createChapter as createChapterFile,
  deleteChapter as deleteChapterFile,
  emptyChapter,
  loadChapter,
  removeChapterIndexEntries,
  renameChapter,
  saveChapter,
} from "./chapter";
import {
  addNodeUnlocked,
  applyNodePatch,
  collectSubtreeIds,
  loadOutline,
  removeNodeFromOutline,
  saveOutlineUnlocked,
  validateNodePlacement,
} from "./outline";
import { chapterFile, chapterTextFile, zhuqueDetectionFile } from "./paths";
import { moveToTrash, restoreFromTrash } from "./trash";
import { loadWork } from "./workspace";
import { OUTLINE_NODE_TOOL_PROFILES } from "@/shared/outline-tools";
import type { Chapter, Outline, OutlineNode } from "@/shared/schema";

type NodePatch = Partial<
  Pick<
    OutlineNode,
    "title" | "status" | "synopsis" | "plotSummary" | "preface" | "collapsed"
  >
>;

const log = createLogger("OutlineActions");

const PATCH_FIELD_BY_TOOL_FIELD: Record<string, keyof NodePatch> = {
  title: "title",
  status: "status",
  synopsis: "synopsis",
  plot_summary: "plotSummary",
  preface: "preface",
  collapsed: "collapsed",
};

const TOOL_FIELD_BY_PATCH_FIELD: Record<keyof NodePatch, string> = {
  title: "title",
  status: "status",
  synopsis: "synopsis",
  plotSummary: "plot_summary",
  preface: "preface",
  collapsed: "collapsed",
};

/** 按节点类型的 MCP 契约过滤可写字段，非法字段直接拒绝而不是静默丢弃。 */
function filterPatchForType(
  type: OutlineNode["type"],
  patch: NodePatch
): NodePatch {
  const allowed = new Set<keyof NodePatch>();
  for (const field of OUTLINE_NODE_TOOL_PROFILES[type].writableFields) {
    const mapped = PATCH_FIELD_BY_TOOL_FIELD[field];
    if (mapped) allowed.add(mapped);
  }
  const keys = (Object.keys(patch) as (keyof NodePatch)[]).filter(
    (key) => patch[key] !== undefined
  );
  const invalid = keys.filter((key) => !allowed.has(key));
  if (invalid.length) {
    throw new AppError(
      "invalid_argument",
      "One or more fields are not valid for this outline node type.",
      {
        node_type: type,
        fields: invalid.map((key) => TOOL_FIELD_BY_PATCH_FIELD[key] ?? key),
      }
    );
  }
  const out: NodePatch = {};
  for (const key of keys) {
    (out as Record<string, unknown>)[key] = patch[key];
  }
  return out;
}

function trashNodeShape(node: OutlineNode) {
  return {
    id: node.id,
    type: node.type,
    title: node.title,
    parentId: node.parentId,
    order: node.order,
    status: node.status,
    synopsis: node.synopsis,
    preface: node.preface,
    plotSummary: node.plotSummary,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
  };
}

/**
 * 在同一把 work lock 内创建章文件与结构树节点；任一步失败都回滚。
 * parentId 必须是现有卷或 null。
 */
export async function createChapterOutline(
  root: string,
  workId: string,
  title: string,
  parentId: string | null,
  synopsis = "",
  meta?: { status?: "draft" | "revising" | "final" }
): Promise<{ outline: Outline; chapterId: string; chapter: Chapter }> {
  const normalized = title.trim();
  if (!normalized) {
    throw new AppError("invalid_argument", "Chapter title is required.");
  }

  return withKeyedLock(workLockKey(root, workId), async () => {
    const outline = await loadOutline(root, workId);
    validateNodePlacement(outline, "chapter", parentId);

    const chapter = await createChapterFile(root, workId, normalized);
    try {
      const next = await addNodeUnlocked(root, workId, {
        id: chapter.id,
        type: "chapter",
        title: normalized,
        parentId,
        status: meta?.status,
        synopsis,
      });
      return { outline: next, chapterId: chapter.id, chapter };
    } catch (err) {
      let rollbackError: unknown = null;
      try {
        await deleteChapterFile(root, workId, chapter.id);
      } catch (rollbackErr) {
        rollbackError = rollbackErr;
      }
      if (rollbackError) {
        throw new AppError(
          "operation_failed",
          "Chapter creation failed and the empty chapter file could not be removed.",
          {
            chapter_id: chapter.id,
            cause: err instanceof Error ? err.message : String(err),
            rollback:
              rollbackError instanceof Error
                ? rollbackError.message
                : String(rollbackError),
          }
        );
      }
      throw err;
    }
  });
}

/**
 * 保存节点字段；章节点改标题时同步章文件标题，失败时补偿回滚。
 *
 * 在 work lock 内重新读取 outline，校验节点存在与 expectedUpdatedAt，
 * 避免调用方拿着锁外的旧节点覆盖并发修改。
 */
export async function saveOutlineNodeFields(
  root: string,
  workId: string,
  nodeOrId: OutlineNode | string,
  patch: NodePatch,
  options: {
    expectedUpdatedAt?: number;
    expectedType?: OutlineNode["type"];
  } = {}
): Promise<Outline> {
  const nodeId = typeof nodeOrId === "string" ? nodeOrId : nodeOrId.id;
  const normalizedPatch: NodePatch = { ...patch };
  if (normalizedPatch.title !== undefined) {
    normalizedPatch.title = normalizedPatch.title.trim();
    if (!normalizedPatch.title) {
      throw new AppError("invalid_argument", "Node title is required.");
    }
  }

  return withKeyedLock(workLockKey(root, workId), async () => {
    const outline = await loadOutline(root, workId);
    const node = outline.nodes.find((item) => item.id === nodeId);
    if (!node) {
      throw new AppError("not_found", "The outline node was not found.", {
        node_id: nodeId,
      });
    }
    if (options.expectedType && node.type !== options.expectedType) {
      throw new AppError(
        "invalid_argument",
        `node_id must reference a ${options.expectedType} node.`,
        { actual_type: node.type }
      );
    }
    if (
      options.expectedUpdatedAt !== undefined &&
      node.updatedAt !== options.expectedUpdatedAt
    ) {
      throw new AppError(
        "revision_conflict",
        "The outline node changed. Reload it before writing.",
        { current_updated_at: node.updatedAt }
      );
    }

    const filteredPatch = filterPatchForType(node.type, normalizedPatch);
    if (Object.keys(filteredPatch).length === 0) {
      throw new AppError(
        "invalid_argument",
        "At least one valid update field is required.",
        { node_type: node.type }
      );
    }
    let rollbackChapter: (() => Promise<void>) | null = null;

    if (
      node.type === "chapter" &&
      filteredPatch.title !== undefined &&
      filteredPatch.title !== node.title
    ) {
      /* 章文件存在但损坏时 loadChapter 会抛 data_corrupt，这里不会走新建分支覆盖它。 */
      const chapter = await loadChapter(root, workId, node.id);
      if (chapter) {
        await renameChapter(
          root,
          workId,
          chapter,
          filteredPatch.title,
          chapter.revision
        );
        rollbackChapter = async () => {
          const current = await loadChapter(root, workId, node.id);
          if (!current) return;
          await renameChapter(
            root,
            workId,
            current,
            node.title,
            current.revision
          );
        };
      } else {
        await saveChapter(
          root,
          workId,
          emptyChapter(node.id, filteredPatch.title),
          false
        );
        rollbackChapter = async () => {
          await deleteChapterFile(root, workId, node.id);
        };
      }
    }

    try {
      const next = applyNodePatch(
        outline,
        nodeId,
        filteredPatch,
        options.expectedUpdatedAt
      );
      await saveOutlineUnlocked(root, workId, next);
      return next;
    } catch (err) {
      if (rollbackChapter) {
        try {
          await rollbackChapter();
        } catch (rollbackErr) {
          throw new AppError(
            "operation_failed",
            "Outline update failed and the chapter file rollback also failed.",
            {
              node_id: nodeId,
              cause: err instanceof Error ? err.message : String(err),
              rollback:
                rollbackErr instanceof Error
                  ? rollbackErr.message
                  : String(rollbackErr),
            }
          );
        }
      }
      throw err;
    }
  });
}

/** 删除章/卷子树：整棵子树进回收站并移除结构树节点；场景不支持删除。 */
export async function deleteOutlineBranch(
  root: string,
  workId: string,
  nodeId: string
): Promise<Outline> {
  return withKeyedLock(workLockKey(root, workId), async () => {
    const outline = await loadOutline(root, workId);
    const node = outline.nodes.find((item) => item.id === nodeId);
    if (!node) {
      throw new AppError("not_found", "The outline node was not found.", {
        node_id: nodeId,
      });
    }
    if (node.type === "scene") {
      throw new AppError(
        "invalid_argument",
        "Scene deletion is not supported because scenes have no trash lifecycle."
      );
    }

    const removedIds = collectSubtreeIds(outline, nodeId);
    const subtree = outline.nodes.filter((item) => removedIds.has(item.id));
    const chapterIds = subtree
      .filter((item) => item.type === "chapter")
      .map((item) => item.id);
    const work = await loadWork(root, workId);
    const parent = node.parentId
      ? outline.nodes.find((item) => item.id === node.parentId)
      : null;

    const trashed = await moveToTrash(root, {
      kind: node.type,
      originId: node.id,
      workId,
      paths: chapterIds.flatMap((chapterId) => [
        chapterFile(workId, chapterId),
        chapterTextFile(workId, chapterId),
        zhuqueDetectionFile(workId, chapterId),
      ]),
      title: node.title,
      sourceTitle: [work.title, parent?.type === "volume" ? parent.title : ""]
        .filter(Boolean)
        .join(" / "),
      preview: node.preface || node.synopsis || node.plotSummary || "",
      modifiedAt: Math.max(
        node.updatedAt,
        ...subtree.map((item) => item.updatedAt)
      ),
      parentId: node.parentId,
      order: node.order,
      node: trashNodeShape(node),
      subtree: subtree.map(trashNodeShape),
    });

    const next = removeNodeFromOutline(outline, nodeId);
    try {
      await saveOutlineUnlocked(root, workId, next);
    } catch (err) {
      try {
        await restoreFromTrash(root, trashed.itemId);
      } catch (rollbackErr) {
        throw new AppError(
          "operation_failed",
          "Outline deletion failed and the trash rollback also failed.",
          {
            node_id: nodeId,
            cause: err instanceof Error ? err.message : String(err),
            rollback:
              rollbackErr instanceof Error
                ? rollbackErr.message
                : String(rollbackErr),
          }
        );
      }
      throw err;
    }

    await removeChapterIndexEntries(root, workId, chapterIds).catch((err) => {
      // 索引是派生缓存，删除条目失败不影响真相来源；下次读取会按磁盘重建。
      log.warn("chapter index removal failed", { workId, chapterIds, err });
    });
    return next;
  });
}
