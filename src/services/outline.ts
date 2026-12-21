/**
 * 结构树服务：卷 / 章 / 场景的扁平节点数组，持久化到 outline.json。
 *
 * 节点关系由 parentId 表达，顺序由 order 表达，避免用文件夹层级
 * 隐式表达层级，保证排序与升降级可靠。
 *
 * 所有写入口都串行化在 work lock 上；跨文件的复合写操作
 * （outline-actions）在同一把锁内调用 *Unlocked / applyNodePatch 辅助函数，
 * 避免锁嵌套死锁，也保证同一部作品只有一个写者。
 */

import { AppError } from "@/application/errors";
import { withKeyedLock, workLockKey } from "@/application/locks";
import { createFs, joinRel } from "./fs";
import { outlineFile } from "./paths";
import { failCorruptFile } from "./data-integrity";
import {
  chapterSchema,
  outlineSchema,
  outlineNodeSchema,
  type Outline,
  type OutlineNode,
} from "@/shared/schema";
import { createLogger } from "@/lib/logger";

const log = createLogger("OutlineService");

export type OutlineNodePatch = Partial<
  Pick<
    OutlineNode,
    | "title"
    | "status"
    | "synopsis"
    | "preface"
    | "plotSummary"
    | "collapsed"
    | "order"
    | "parentId"
  >
>;

export function emptyOutline(): Outline {
  return { nodes: [] };
}

/** 读取结构树；文件不存在返回空树，存在但解析失败则备份并抛 data_corrupt。 */
export async function loadOutline(
  root: string,
  workId: string,
  options: { readOnly?: boolean } = {}
): Promise<Outline> {
  const fs2 = createFs(root);
  const file = outlineFile(workId);
  if (!(await fs2.exists(file))) return emptyOutline();
  const raw = await fs2.readText(file);
  try {
    return outlineSchema.parse(JSON.parse(raw));
  } catch (err) {
    return failCorruptFile(root, file, err, raw, {
      backup: !options.readOnly,
    });
  }
}

/** 在已持有 work lock 时持久化结构树。 */
export async function saveOutlineUnlocked(
  root: string,
  workId: string,
  outline: Outline
): Promise<void> {
  const fs2 = createFs(root);
  const validated = outlineSchema.parse(outline);
  await fs2.writeText(outlineFile(workId), JSON.stringify(validated, null, 2));
}

/** 持久化结构树（加 work lock）。 */
export async function saveOutline(
  root: string,
  workId: string,
  outline: Outline
): Promise<void> {
  await withKeyedLock(workLockKey(root, workId), () =>
    saveOutlineUnlocked(root, workId, outline)
  );
}

/** 计算同一父节点下的最大 order，用于追加新节点。 */
export function nextOrder(outline: Outline, parentId: string | null): number {
  const siblings = outline.nodes.filter((n) => n.parentId === parentId);
  return siblings.length ? Math.max(...siblings.map((n) => n.order)) + 1 : 0;
}

/**
 * 校验节点能否挂在指定父级下，规则与创建命令保持一致：
 * 卷在顶层；章在顶层或卷内；场景在章或场景内。
 */
export function validateNodePlacement(
  outline: Outline,
  type: OutlineNode["type"],
  parentId: string | null
): void {
  if (type === "volume") {
    if (parentId !== null) {
      throw new AppError(
        "invalid_argument",
        "Volumes must be top-level nodes.",
        { parent_id: parentId }
      );
    }
    return;
  }
  if (parentId === null) {
    if (type === "chapter") return;
    throw new AppError(
      "invalid_argument",
      "parent_id must reference a chapter or scene.",
      { parent_id: parentId }
    );
  }
  const parent = outline.nodes.find((node) => node.id === parentId);
  if (type === "chapter") {
    if (!parent || parent.type !== "volume") {
      throw new AppError(
        "invalid_argument",
        "parent_id must reference an existing volume in this work.",
        { parent_id: parentId, actual_type: parent?.type ?? null }
      );
    }
    return;
  }
  if (!parent || (parent.type !== "chapter" && parent.type !== "scene")) {
    throw new AppError(
      "invalid_argument",
      "parent_id must reference a chapter or scene.",
      { parent_id: parentId, actual_type: parent?.type ?? null }
    );
  }
}

/** 在已持有 work lock 时新增节点（volume / chapter / scene）。 */
export async function addNodeUnlocked(
  root: string,
  workId: string,
  input: {
    type: OutlineNode["type"];
    title: string;
    parentId: string | null;
    /**
     * 显式指定节点 id。
     *
     * 章节点必须复用章文件自身的 id：正文落盘在 `chapters/<id>.json`，
     * 而打开哪一章由结构树 id 决定。两者若各自生成随机 id，
     * 打开章节就会按结构树 id 去找一个不存在的文件。
     */
    id?: string;
    /** 建章时顺手带上状态与摘要，省得建完再去详情里改。 */
    status?: "draft" | "revising" | "final";
    synopsis?: string;
    preface?: string;
  }
): Promise<Outline> {
  const outline = await loadOutline(root, workId);
  const id = input.id ?? crypto.randomUUID();
  if (outline.nodes.some((node) => node.id === id)) {
    throw new AppError(
      "invalid_argument",
      "An outline node with this id already exists.",
      { node_id: id }
    );
  }
  validateNodePlacement(outline, input.type, input.parentId);
  const now = Date.now();
  const node: OutlineNode = outlineNodeSchema.parse({
    id,
    type: input.type,
    title: input.title,
    parentId: input.parentId,
    order: nextOrder(outline, input.parentId),
    status: input.status,
    synopsis: input.synopsis,
    preface: input.preface,
    createdAt: now,
    updatedAt: now,
  });
  const next = { nodes: [...outline.nodes, node] };
  await saveOutlineUnlocked(root, workId, next);
  return next;
}

/** 新增节点（volume / chapter / scene）。 */
export async function addNode(
  root: string,
  workId: string,
  input: Parameters<typeof addNodeUnlocked>[2]
): Promise<Outline> {
  return withKeyedLock(workLockKey(root, workId), () =>
    addNodeUnlocked(root, workId, input)
  );
}

/**
 * 对已加载的 outline 应用节点字段补丁（纯函数）。
 *
 * 节点缺失与 expectedUpdatedAt 不匹配都抛出可观察错误，
 * 不再静默写回未变化的内容。
 */
export function applyNodePatch(
  outline: Outline,
  nodeId: string,
  patch: OutlineNodePatch,
  expectedUpdatedAt?: number,
  now = Date.now()
): Outline {
  const node = outline.nodes.find((item) => item.id === nodeId);
  if (!node) {
    throw new AppError("not_found", "The outline node was not found.", {
      node_id: nodeId,
    });
  }
  if (expectedUpdatedAt !== undefined && node.updatedAt !== expectedUpdatedAt) {
    throw new AppError(
      "revision_conflict",
      "The outline node changed. Reload it before writing.",
      { current_updated_at: node.updatedAt }
    );
  }
  const nodes = outline.nodes.map((item) =>
    item.id === nodeId
      ? outlineNodeSchema.parse({ ...item, ...patch, updatedAt: now })
      : item
  );
  return { nodes };
}

/** 原地更新节点字段（title / status / synopsis / collapsed 等）。 */
export async function updateNode(
  root: string,
  workId: string,
  nodeId: string,
  patch: OutlineNodePatch,
  options: { expectedUpdatedAt?: number } = {}
): Promise<Outline> {
  return withKeyedLock(workLockKey(root, workId), async () => {
    const outline = await loadOutline(root, workId);
    const next = applyNodePatch(
      outline,
      nodeId,
      patch,
      options.expectedUpdatedAt
    );
    await saveOutlineUnlocked(root, workId, next);
    return next;
  });
}

/** 在已加载的 outline 上收集节点及其全部后代 id。 */
export function collectSubtreeIds(
  outline: Outline,
  nodeId: string
): Set<string> {
  const node = outline.nodes.find((item) => item.id === nodeId);
  if (!node) {
    throw new AppError("not_found", "The outline node was not found.", {
      node_id: nodeId,
    });
  }
  const ids = new Set<string>([nodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of outline.nodes) {
      if (item.parentId && ids.has(item.parentId) && !ids.has(item.id)) {
        ids.add(item.id);
        changed = true;
      }
    }
  }
  return ids;
}

/** 在已加载的 outline 上移除节点及其全部后代。 */
export function removeNodeFromOutline(
  outline: Outline,
  nodeId: string
): Outline {
  const toRemove = collectSubtreeIds(outline, nodeId);
  return { nodes: outline.nodes.filter((item) => !toRemove.has(item.id)) };
}

/** 删除节点及其所有后代（级联）。 */
export async function removeNode(
  root: string,
  workId: string,
  nodeId: string
): Promise<Outline> {
  return withKeyedLock(workLockKey(root, workId), async () => {
    const outline = await loadOutline(root, workId);
    const next = removeNodeFromOutline(outline, nodeId);
    await saveOutlineUnlocked(root, workId, next);
    return next;
  });
}

/**
 * 移动节点：改父级并重排同级顺序。
 *
 * 结构树是扁平数组 + `parentId`，所以"排序"和"升降级"是同一个操作。
 * 三个约束：
 *
 * 1. **不能移进自己的子树**。会把祖先挪到后代底下，形成环，
 *    之后树遍历会死循环。搬运前先沿 parentId 链检查。
 * 2. **order 要整体重算**。只改被拖动那一个的 order 会留下空洞和重复，
 *    排序结果取决于历史操作顺序，不再可预期。这里在目标父级下
 *    按最终顺序重新编号 0..n-1。
 * 3. **只影响源父级与目标父级**，其余节点的 order 保持不变。
 */
export async function moveNode(
  root: string,
  workId: string,
  nodeId: string,
  targetParentId: string | null,
  targetIndex: number
): Promise<Outline> {
  if (!Number.isInteger(targetIndex) || targetIndex < 0) {
    throw new AppError(
      "invalid_argument",
      "target_index must be a non-negative integer.",
      { target_index: targetIndex }
    );
  }
  return withKeyedLock(workLockKey(root, workId), async () => {
    const outline = await loadOutline(root, workId);
    const node = outline.nodes.find((item) => item.id === nodeId);
    if (!node) {
      throw new AppError("not_found", "The outline node was not found.", {
        node_id: nodeId,
      });
    }

    if (targetParentId !== null) {
      const target = outline.nodes.find((item) => item.id === targetParentId);
      if (!target) {
        throw new AppError(
          "invalid_argument",
          "target_parent_id must reference an existing node.",
          { target_parent_id: targetParentId }
        );
      }
    }
    validateNodePlacement(outline, node.type, targetParentId);

    /* 环检测：目标若在自己的子树里则拒绝。 */
    let cursor = targetParentId;
    while (cursor) {
      if (cursor === nodeId) {
        throw new AppError(
          "invalid_argument",
          "Cannot move a node into its own subtree.",
          { node_id: nodeId, target_parent_id: targetParentId }
        );
      }
      cursor = outline.nodes.find((item) => item.id === cursor)?.parentId ?? null;
    }

    const sourceParentId = node.parentId;
    log.debug("[moveNode] enter", {
      nodeId,
      sourceParentId,
      targetParentId,
      targetIndex,
      currentOrder: outline.nodes
        .filter((item) => item.parentId === sourceParentId)
        .sort((a, b) => a.order - b.order)
        .map((item) => ({ id: item.id.slice(0, 4), order: item.order })),
    });
    if (sourceParentId === targetParentId) {
      /*
       * 同级内换位：先取出再按目标下标插入。
       * targetIndex 指的是"移除自己之后"的最终位置，
       * 否则向下移动会把节点插到自己前面一位。
       */
      const siblings = outline.nodes
        .filter((item) => item.parentId === targetParentId)
        .sort((a, b) => a.order - b.order)
        .filter((item) => item.id !== nodeId);
      const clamped = Math.max(0, Math.min(targetIndex, siblings.length));
      siblings.splice(clamped, 0, node);
      /*
       * 必须过 persistSideOrders 重排 order：splice 只调整了数组次序，
       * 节点自带的 order 仍是旧值，直接写盘等于什么都没改。
       */
      const [renumbered] = persistSideOrders([siblings]);
      const result = await persistOrder(root, workId, outline, renumbered);
      log.debug("[moveNode] same-parent done", {
        nodeId,
        result: result.nodes
          .filter((item) => item.parentId === sourceParentId)
          .sort((a, b) => a.order - b.order)
          .map((item) => ({ id: item.id.slice(0, 4), order: item.order })),
      });
      return result;
    }

    /* 跨父级：从源侧取走，插入目标侧。 */
    const fromSide = outline.nodes
      .filter((item) => item.parentId === sourceParentId && item.id !== nodeId)
      .sort((a, b) => a.order - b.order);
    const toSide = outline.nodes
      .filter((item) => item.parentId === targetParentId)
      .sort((a, b) => a.order - b.order);
    const clamped = Math.max(0, Math.min(targetIndex, toSide.length));
    toSide.splice(clamped, 0, { ...node, parentId: targetParentId });

    /* 两侧都要重排：源侧留下空洞、目标侧插入后序号冲突。 */
    const renumbered = persistSideOrders([fromSide, toSide]);
    return persistOrder(root, workId, outline, renumbered.flat());
  });
}

/** 把若干组"已排好序的兄弟列表"合并成节点补丁表。 */
function persistSideOrders(sides: OutlineNode[][]): OutlineNode[][] {
  return sides.map((siblings) =>
    siblings.map((n, i) => outlineNodeSchema.parse({ ...n, order: i }))
  );
}

/** 把补丁写回整棵树并落盘。 */
async function persistOrder(
  root: string,
  workId: string,
  outline: Outline,
  ordered: OutlineNode[]
): Promise<Outline> {
  const patches = new Map(ordered.map((n) => [n.id, n]));
  const next: Outline = {
    nodes: outline.nodes.map((n) => patches.get(n.id) ?? n),
  };
  await saveOutlineUnlocked(root, workId, next);
  log.debug("[persistOrder] written", {
    workId,
    touched: patches.size,
    ids: [...patches.keys()].map((id) => id.slice(0, 4)),
  });
  return next;
}

/** 按创建时间邻近度配对出的章节 id 校正方案。 */
export interface ChapterIdReconcilePlan {
  outline: Outline;
  mapping: Record<string, string>;
  ambiguous: string[];
  unmatched: string[];
}

/**
 * 修复历史遗留：结构树里的章 id 与章文件名对不上。
 *
 * 成因是早期版本建章时，章文件与结构树节点各自生成了一个随机 id，
 * 于是 `chapters/<outlineId>.json` 永远不存在。对用户的表现是
 * "章节切不动、保存后重进是空章"。
 *
 * 配对依据用创建时间邻近度：同一次建章产生的两个 createdAt 只差十几毫秒，
 * 而彼此无关的章节相隔通常以秒计（这里放宽到 5 秒以兼容慢盘）。
 * 标题不可靠——早期版本所有章都叫"新建章节"，按标题配对会歧义。
 *
 * 只接受互相都是最近邻的配对（双向唯一），并要求时间差在容差内，
 * 避免把两章内容串错。对不上的保持原样，宁可不修也不弄错。
 *
 * 本函数只读取和计算，不写盘；实际落盘必须走 reconcileChapterIds，
 * 它会在锁内重读、备份旧 outline 后再写。
 */
export async function planChapterIdReconciliation(
  root: string,
  workId: string,
  outline: Outline
): Promise<ChapterIdReconcilePlan> {
  const unchanged: ChapterIdReconcilePlan = {
    outline,
    mapping: {},
    ambiguous: [],
    unmatched: [],
  };
  const fs2 = createFs(root);
  let files: string[];
  try {
    files = await fs2.readDir(joinRel("works", workId, "chapters"));
  } catch {
    return unchanged;
  }

  const onDisk = files.filter((f) => f.endsWith(".json"));
  if (!onDisk.length) return unchanged;
  const diskIds = new Set(onDisk.map((f) => f.slice(0, -".json".length)));

  const broken = outline.nodes.filter(
    (n) => n.type === "chapter" && !diskIds.has(n.id)
  );
  if (!broken.length) return unchanged;

  const claimed = new Set(
    outline.nodes
      .filter((n) => n.type === "chapter" && diskIds.has(n.id))
      .map((n) => n.id)
  );
  /** 盘面上无人认领的章文件。 */
  const free = onDisk
    .map((f) => f.slice(0, -".json".length))
    .filter((id) => !claimed.has(id));
  if (!free.length) {
    return { ...unchanged, unmatched: broken.map((n) => n.id) };
  }

  /** 读出每个游离章文件的创建时间与标题。 */
  const infos = new Map<string, { createdAt: number; title: string }>();
  for (const id of free) {
    try {
      const raw = await fs2.readText(
        joinRel("works", workId, "chapters", id + ".json")
      );
      const parsed = chapterSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        infos.set(id, {
          createdAt: parsed.data.createdAt,
          title: parsed.data.title,
        });
      }
    } catch (err) {
      log.warn("reconcile: chapter unreadable", id, err);
    }
  }
  if (!infos.size) {
    return { ...unchanged, unmatched: broken.map((n) => n.id) };
  }

  /** 同一次建章产生的两个 createdAt 只差十几毫秒；容差放宽到 5 秒以兼容慢盘，超过这个跨度就不认。 */
  const TOLERANCE_MS = 5_000;
  const used = new Set<string>();
  const mapping = new Map<string, string>();
  const ambiguous: string[] = [];
  for (const node of broken) {
    /* 在尚未被认领的游离章文件里找时间最近的一个。 */
    let bestId: string | null = null;
    let bestDelta = Infinity;
    for (const [diskId, info] of infos) {
      if (used.has(diskId)) continue;
      const delta = Math.abs(info.createdAt - node.createdAt);
      if (delta > TOLERANCE_MS) continue;
      if (delta < bestDelta) {
        bestDelta = delta;
        bestId = diskId;
      }
    }
    if (!bestId) continue;

    /*
     * 双向唯一性校验：该文件到这个节点的距离必须严格小于它到任何其他
     * 待配对节点的距离。否则说明两个章节在时间上挨得太近，分不清谁是谁，
     * 这时宁可不修，也不把两章内容串起来。
     */
    const fileCreatedAt = infos.get(bestId)!.createdAt;
    let isAmbiguous = false;
    for (const other of broken) {
      if (other.id === node.id || used.has(other.id)) continue;
      if (Math.abs(fileCreatedAt - other.createdAt) <= bestDelta) {
        isAmbiguous = true;
        break;
      }
    }
    if (isAmbiguous) {
      ambiguous.push(node.id);
      continue;
    }

    used.add(bestId);
    mapping.set(node.id, bestId);
  }
  const mappingRecord = Object.fromEntries(mapping);
  const matched = new Set(Object.keys(mappingRecord));
  const ambiguousSet = new Set(ambiguous);
  const unmatched = broken
    .map((node) => node.id)
    .filter((id) => !matched.has(id) && !ambiguousSet.has(id));
  if (!mapping.size) {
    return { outline, mapping: {}, ambiguous, unmatched };
  }

  const next: Outline = {
    nodes: outline.nodes.map((n) => {
      const diskId = mapping.get(n.id);
      return diskId ? { ...n, id: diskId } : n;
    }),
  };
  return { outline: next, mapping: mappingRecord, ambiguous, unmatched };
}

/** 改写 outline 前把旧文件另存一份，便于人工回溯。 */
async function backupOutlineBeforeRewrite(
  root: string,
  workId: string
): Promise<string> {
  const fs2 = createFs(root);
  const file = outlineFile(workId);
  const raw = await fs2.readText(file);
  const dest = `${file}.bak-${Date.now()}`;
  try {
    await fs2.writeText(dest, raw);
  } catch (err) {
    log.error("outline backup failed", { workId, dest, err });
    throw new AppError(
      "operation_failed",
      "Could not back up outline.json before reconciliation; no changes were written.",
      { file, backup: dest }
    );
  }
  return dest;
}

/**
 * 显式应用章节 id 校正：在 work lock 内重读、计算、备份旧 outline 后落盘。
 * 无配对时原样返回，不写盘也不产生备份。
 */
export async function reconcileChapterIds(
  root: string,
  workId: string
): Promise<Outline> {
  return withKeyedLock(workLockKey(root, workId), async () => {
    const outline = await loadOutline(root, workId);
    const plan = await planChapterIdReconciliation(root, workId, outline);
    const mappingCount = Object.keys(plan.mapping).length;
    if (!mappingCount) return outline;
    const backup = await backupOutlineBeforeRewrite(root, workId);
    await saveOutlineUnlocked(root, workId, plan.outline);
    log.warn("reconciled chapter ids", {
      workId,
      mapping: plan.mapping,
      ambiguous: plan.ambiguous,
      unmatched: plan.unmatched,
      backup,
    });
    return plan.outline;
  });
}
