import {
  createChapter as createChapterFile,
  deleteChapter as deleteChapterFile,
  emptyChapter,
  loadChapter,
  removeChapterIndexEntries,
  renameChapter,
  saveChapter,
} from "./chapter";
import { addNode, loadOutline, removeNode, updateNode } from "./outline";
import { chapterFile, chapterTextFile, zhuqueDetectionFile } from "./paths";
import { moveToTrash } from "./trash";
import { loadWork } from "./workspace";
import type { Outline, OutlineNode } from "@/shared/schema";

type NodePatch = Partial<
  Pick<
    OutlineNode,
    "title" | "status" | "synopsis" | "plotSummary" | "preface" | "collapsed"
  >
>;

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

export async function createChapterOutline(
  root: string,
  workId: string,
  title: string,
  parentId: string | null,
  synopsis = ""
): Promise<{ outline: Outline; chapterId: string }> {
  const normalized = title.trim();
  if (!normalized) throw new Error("Chapter title is required.");

  const chapter = await createChapterFile(root, workId, normalized);
  try {
    const outline = await addNode(root, workId, {
      id: chapter.id,
      type: "chapter",
      title: normalized,
      parentId,
      synopsis,
    });
    return { outline, chapterId: chapter.id };
  } catch (err) {
    await deleteChapterFile(root, workId, chapter.id).catch(() => undefined);
    throw err;
  }
}

export async function saveOutlineNodeFields(
  root: string,
  workId: string,
  node: OutlineNode,
  patch: NodePatch
): Promise<Outline> {
  const normalizedPatch = { ...patch };
  if (normalizedPatch.title !== undefined) {
    normalizedPatch.title = normalizedPatch.title.trim();
    if (!normalizedPatch.title) throw new Error("Node title is required.");
  }

  if (
    node.type === "chapter" &&
    normalizedPatch.title !== undefined &&
    normalizedPatch.title !== node.title
  ) {
    /* 章文件存在但损坏时 loadChapter 会抛 data_corrupt，这里不会走新建分支覆盖它。 */
    const chapter = await loadChapter(root, workId, node.id);
    if (chapter) {
      await renameChapter(root, workId, chapter, normalizedPatch.title);
    } else {
      await saveChapter(
        root,
        workId,
        emptyChapter(node.id, normalizedPatch.title),
        false
      );
    }
  }

  return updateNode(root, workId, node.id, normalizedPatch);
}

export async function deleteOutlineBranch(
  root: string,
  workId: string,
  nodeId: string
): Promise<Outline> {
  const outline = await loadOutline(root, workId);
  const node = outline.nodes.find((item) => item.id === nodeId);
  if (!node) throw new Error("Outline node was not found.");
  if (node.type === "scene") {
    throw new Error("Scene deletion is not supported.");
  }

  const removedIds = new Set([node.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of outline.nodes) {
      if (
        item.parentId &&
        removedIds.has(item.parentId) &&
        !removedIds.has(item.id)
      ) {
        removedIds.add(item.id);
        changed = true;
      }
    }
  }

  const subtree = outline.nodes.filter((item) => removedIds.has(item.id));
  const chapterIds = subtree
    .filter((item) => item.type === "chapter")
    .map((item) => item.id);
  const work = await loadWork(root, workId);
  const parent = node.parentId
    ? outline.nodes.find((item) => item.id === node.parentId)
    : null;

  await moveToTrash(root, {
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

  await removeChapterIndexEntries(root, workId, chapterIds);
  return removeNode(root, workId, node.id);
}
