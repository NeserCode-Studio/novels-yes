/**
 * 工作区服务：选择 / 创建工作区目录，并维护 novels-yes.json 清单。
 *
 * 工作区根是用户选定的文件夹（通过 @tauri-apps/plugin-dialog 选择）。
 * 这里不持有全局状态，所有方法都需要 caller 传入 root。
 * 全局状态由 WorkspaceContext 在 React 侧维护。
 */

import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { createFs } from "./fs";
import { joinRel } from "./fs";
import { moveToTrash } from "./trash";
import {
  loadOutline,
  nextOrder,
  reconcileChapterIds,
  saveOutlineUnlocked,
} from "./outline";
import { withKeyedLock, workLockKey, workspaceLockKey } from "@/application/locks";
import { corruptDataError, failCorruptFile } from "./data-integrity";
import { isAppError } from "@/application/errors";
import { workspaceFile, workMetaFile, workDir, WORKS_DIR } from "./paths";
import {
  chapterSchema,
  outlineNodeSchema,
  workspaceSchema,
  type Outline,
  type OutlineNode,
  type Workspace,
  workSchema,
  type Work,
} from "@/shared/schema";
import { createLogger } from "@/lib/logger";

const log = createLogger("WorkspaceService");

/** 默认工作区清单。 */
export function emptyWorkspace(): Workspace {
  return { version: 1, alias: "", order: [], archived: [] };
}

/** 弹出目录选择框，返回用户选定的绝对路径或 null。 */
export async function pickWorkspaceDir(
  title = "选择 novels-yes 书库目录"
): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title,
  });
  if (Array.isArray(selected)) return selected[0] ?? null;
  return selected;
}

/** 永久删除整个工作区目录；该操作没有回收站兜底。 */
export async function deleteWorkspaceDir(root: string): Promise<void> {
  await invoke("workspace_delete", { root });
}

export interface WorkspaceMigrationResult {
  root: string;
  sourceRemoved: boolean;
}

/** 把当前工作区迁移到用户选择的空目录。 */
export async function migrateWorkspaceDir(
  root: string,
  target: string
): Promise<WorkspaceMigrationResult> {
  return invoke<WorkspaceMigrationResult>("workspace_migrate", {
    root,
    target,
  });
}

/**
 * 在系统文件管理器里打开工作区目录。
 *
 * 用 `revealItemInDir` 而不是 openUrl：前者会把资源管理器定位到该目录，
 * 后者按 URL 语义处理，本地路径在各平台行为不一致。
 */
export async function revealWorkspaceDir(root: string): Promise<void> {
  await revealItemInDir(root);
}

/**
 * 删除一部作品：整部目录移入回收站，清单同步摘除。
 *
 * 走回收站而非直接删目录：一部作品可能是几百章正文，
 * "误点了删除"不该等同于永久丢失。卷与章的删除已经这样处理，
 * 作品是它们的父级，标准必须一致。
 */
export async function deleteWork(
  root: string,
  ws: Workspace,
  workId: string,
  title: string,
  metadata?: {
    preview?: string;
    modifiedAt?: number;
  }
): Promise<Workspace> {
  await moveToTrash(root, {
    kind: "work",
    originId: workId,
    paths: [workDir(workId)],
    title,
    sourceTitle: "",
    preview: metadata?.preview ?? "",
    modifiedAt: metadata?.modifiedAt ?? null,
    /*
     * 记下它在清单里的位置，恢复时才回得去原位。
     *
     * 必须在过滤之前算：过滤后下标就找不到了。同时记住它原来在
     * order 还是 archived——两部含义完全不同，恢复错了分区，
     * 用户归档的作品会重新出现在常规列表里。
     */
    manifestIndex: ws.order.includes(workId)
      ? ws.order.indexOf(workId)
      : ws.archived.indexOf(workId),
    manifestSection: ws.order.includes(workId) ? "order" : "archived",
  });
  const next = workspaceSchema.parse({
    ...ws,
    order: ws.order.filter((id) => id !== workId),
    archived: ws.archived.filter((id) => id !== workId),
  });
  await saveWorkspace(root, next);
  log.info("work moved to trash", { workId });
  return next;
}

/**
 * 读取工作区清单；文件不存在时初始化空清单。
 *
 * 清单存在但解析失败时绝不回退为空清单覆盖：先备份原文件，再抛
 * data_corrupt，由调用方展示错误并等待用户修复或恢复备份。
 */
export async function loadWorkspace(root: string): Promise<Workspace> {
  const fs2 = createFs(root);
  const file = workspaceFile();
  if (!(await fs2.exists(file))) {
    const ws = emptyWorkspace();
    await saveWorkspace(root, ws);
    return ws;
  }
  const raw = await fs2.readText(file);
  try {
    const parsed = workspaceSchema.parse(JSON.parse(raw));
    log.info("workspace loaded", { works: parsed.order.length });
    return parsed;
  } catch (err) {
    return failCorruptFile(root, file, err, raw);
  }
}

/**
 * 只读检查目录是否已经是可用工作区。
 *
 * 打开 / 更换工作区必须先判断再跳转，不能借 `loadWorkspace` 的初始化
 * 分支顺手写清单；创建新工作区才允许产生文件。
 */
export async function inspectWorkspace(
  root: string
): Promise<"ready" | "missing" | "invalid"> {
  const fs2 = createFs(root);
  const file = workspaceFile();
  try {
    if (!(await fs2.exists(file))) return "missing";
    const raw = await fs2.readText(file);
    workspaceSchema.parse(JSON.parse(raw));
    return "ready";
  } catch (err) {
    log.warn("workspace inspection failed", { root, err });
    return "invalid";
  }
}

/** 持久化工作区清单。 */
export async function saveWorkspace(
  root: string,
  ws: Workspace
): Promise<void> {
  const fs2 = createFs(root);
  const validated = workspaceSchema.parse(ws);
  await fs2.writeText(workspaceFile(), JSON.stringify(validated, null, 2));
}

/** 新建作品：创建目录与 work.json，并把 id 追加到清单顺序。 */
export async function createWork(
  root: string,
  ws: Workspace,
  title: string,
  type = "",
  synopsis = "",
  autoParagraph = true
): Promise<{ ws: Workspace; work: Work }> {
  const fs2 = createFs(root);
  const now = Date.now();
  const work: Work = workSchema.parse({
    id: crypto.randomUUID(),
    title,
    type,
    synopsis,
    autoParagraph,
    createdAt: now,
    updatedAt: now,
  });
  await fs2.createDir(workDir(work.id));
  await fs2.writeText(workMetaFile(work.id), JSON.stringify(work, null, 2));

  const next = workspaceSchema.parse({
    ...ws,
    order: [...ws.order, work.id],
  });
  await saveWorkspace(root, next);
  log.info("work created", { id: work.id, title });
  return { ws: next, work };
}

/** 读取作品元数据；解析失败时保留备份并抛 data_corrupt。 */
export async function loadWork(
  root: string,
  workId: string,
  options: { readOnly?: boolean } = {}
): Promise<Work> {
  const fs2 = createFs(root);
  const file = workMetaFile(workId);
  const raw = await fs2.readText(file);
  try {
    return workSchema.parse(JSON.parse(raw));
  } catch (err) {
    return failCorruptFile(root, file, err, raw, {
      backup: !options.readOnly,
    });
  }
}

/** 保存作品元数据。 */
export async function saveWork(root: string, work: Work): Promise<Work> {
  const fs2 = createFs(root);
  const validated = workSchema.parse({ ...work, updatedAt: Date.now() });
  await fs2.writeText(
    workMetaFile(work.id),
    JSON.stringify(validated, null, 2)
  );
  return validated;
}

/**
 * 把作品移入归档（保留数据，仅从常规列表移除）。
 *
 * 归档状态写在两处，因为它们回答的是两个不同的问题：
 * - novels-yes.json 决定"这个库现在显示哪些作品"（列表分区）；
 * - work.json 的 archived 决定"这部作品本身是不是归档态"（卡片渲染）。
 *
 * 以前只改了清单，卡片却读 work.json，于是内存里看着对劲，
 * 一离开作品库界面重新加载，归档标记就没了：继续写作重新亮起，
 * 菜单里也退回"归档"。两处必须一起写。
 */
export async function archiveWork(
  root: string,
  ws: Workspace,
  workId: string
): Promise<Workspace> {
  const next = workspaceSchema.parse({
    ...ws,
    order: ws.order.filter((id) => id !== workId),
    archived: ws.archived.includes(workId)
      ? ws.archived
      : [...ws.archived, workId],
  });
  await saveWorkspace(root, next);
  await setWorkArchived(root, workId, true);
  return next;
}

/** 从归档恢复。 */
export async function unarchiveWork(
  root: string,
  ws: Workspace,
  workId: string
): Promise<Workspace> {
  const next = workspaceSchema.parse({
    ...ws,
    order: ws.order.includes(workId) ? ws.order : [...ws.order, workId],
    archived: ws.archived.filter((id) => id !== workId),
  });
  await saveWorkspace(root, next);
  await setWorkArchived(root, workId, false);
  return next;
}

/** 深度扫描的结果。 */
export interface ScanReport {
  /** 磁盘上存在、能读出 work.json，但清单里没有的作品。 */
  orphans: { id: string; title: string; updatedAt: number }[];
  /** 清单里登记了、但磁盘上目录已不存在（外因删除或换了工作区）。 */
  missing: { id: string }[];
  /** 清单分区与 work.json 的 archived 标记不一致、已被改正的作品。 */
  flagsFixed: string[];
  /** 结构树里有章节点、但磁盘上已无对应章文件（只报告，不擅自删节点）。 */
  danglingChapters: { workId: string; count: number }[];
  /** 磁盘上有章文件、结构树里却没有节点，已按文件时间重新挂回的章。 */
  recoveredChapters: { workId: string; count: number }[];
  /** 结构树损坏、无法读取的作品；只报告，不覆盖。 */
  corruptOutlines: { workId: string; file: string }[];
}

export interface ScanPreviewReport {
  orphans: { id: string; title: string; updatedAt: number }[];
  missing: { id: string }[];
  flagMismatches: {
    id: string;
    manifestArchived: boolean;
    workArchived: boolean;
  }[];
  danglingChapters: { workId: string; count: number }[];
  orphanChapterFiles: { workId: string; count: number }[];
  /** 结构树损坏、无法读取的作品（只读扫描不写盘，不做备份）。 */
  corruptOutlines: { workId: string; file: string }[];
}

/**
 * Read-only workspace audit. Unlike scanAndRepair this never writes a manifest,
 * adopts files or reconciles IDs, so an Agent can inspect a workspace safely.
 */
export async function scanWorkspaceReadOnly(
  root: string
): Promise<ScanPreviewReport> {
  const fs2 = createFs(root);
  const file = workspaceFile();
  const raw = await fs2.readText(file);
  let ws: Workspace;
  try {
    ws = workspaceSchema.parse(JSON.parse(raw));
  } catch (err) {
    throw corruptDataError(file, err);
  }
  const report: ScanPreviewReport = {
    orphans: [],
    missing: [],
    flagMismatches: [],
    danglingChapters: [],
    orphanChapterFiles: [],
    corruptOutlines: [],
  };
  const dirNames = (await fs2.exists(WORKS_DIR))
    ? await fs2.readDir(WORKS_DIR)
    : [];
  const onDisk = new Set<string>();
  for (const name of dirNames) {
    try {
      const work = await loadWork(root, name, { readOnly: true });
      onDisk.add(name);
      if (!ws.order.includes(name) && !ws.archived.includes(name)) {
        report.orphans.push({
          id: name,
          title: work.title,
          updatedAt: work.updatedAt,
        });
      }
    } catch {
      // Non-work directories are ignored.
    }
  }
  for (const id of [...ws.order, ...ws.archived]) {
    if (!onDisk.has(id)) report.missing.push({ id });
    try {
      const work = await loadWork(root, id, { readOnly: true });
      const manifestArchived = ws.archived.includes(id);
      if ((work.archived ?? false) !== manifestArchived) {
        report.flagMismatches.push({
          id,
          manifestArchived,
          workArchived: work.archived ?? false,
        });
      }
    } catch {
      // Missing or unreadable works are already represented by `missing`.
    }
  }
  const ids = [
    ...ws.order,
    ...ws.archived,
    ...report.orphans.map((item) => item.id),
  ];
  for (const workId of ids) {
    try {
      const outline = await loadOutline(root, workId, { readOnly: true });
      let files: string[] = [];
      try {
        files = await fs2.readDir(joinRel("works", workId, "chapters"));
      } catch {
        // A new work may not have a chapters directory yet.
      }
      const diskIds = new Set(
        files
          .filter((file) => file.endsWith(".json"))
          .map((file) => file.slice(0, -".json".length))
      );
      const outlineIds = new Set(
        outline.nodes
          .filter((node) => node.type === "chapter")
          .map((node) => node.id)
      );
      const dangling = [...outlineIds].filter((id) => !diskIds.has(id)).length;
      const orphanFiles = [...diskIds].filter(
        (id) => !outlineIds.has(id)
      ).length;
      if (dangling) report.danglingChapters.push({ workId, count: dangling });
      if (orphanFiles) {
        report.orphanChapterFiles.push({ workId, count: orphanFiles });
      }
    } catch (err) {
      log.warn("read-only scan: work inspection failed", { workId, err });
      if (isAppError(err) && err.code === "data_corrupt") {
        const details =
          err.details && typeof err.details === "object"
            ? (err.details as { file?: unknown })
            : {};
        report.corruptOutlines.push({
          workId,
          file:
            typeof details.file === "string"
              ? details.file
              : joinRel("works", workId, "outline.json"),
        });
      }
    }
  }
  return report;
}

/**
 * 深度扫描：拿磁盘目录与 novels-yes.json 对账，并就地修复。
 *
 * 失联是怎么发生的：早期版本的删除 / 归档只动清单或只动 work.json，
 * 两侧一旦不同步这部作品就"两头不靠"。目录扫描的兜底只救得了显示，
 * 救不了排序与归档分区，作品会一直漂在一个谁也没维护的位置上。
 * （本轮修的两个 bug 正是这类不同步的现症。）
 *
 * 为什么需要扫描而不是自动修复：清单失联时无法判断"这部作品本该在
 * order 还是 archived"，自动猜会把用户的归档作品弹回常规列表。
 * 所以先只报告、把孤儿作品补进 order（常规态，最保守的一侧），
 * 其余矛盾（孤儿作品的归档语义、指向空目录的条目）交给用户判断。
 *
 * 分区与标记的不一致则可以安全自动修：清单是唯一权威，改 work.json
 * 只是让它跟上，而不是反过来推断意图。
 */
export async function scanAndRepair(root: string): Promise<ScanReport> {
  return withKeyedLock(workspaceLockKey(root), () => scanAndRepairUnlocked(root));
}

async function scanAndRepairUnlocked(root: string): Promise<ScanReport> {
  const fs2 = createFs(root);
  const ws = await loadWorkspace(root);
  const report: ScanReport = {
    orphans: [],
    missing: [],
    flagsFixed: [],
    danglingChapters: [],
    recoveredChapters: [],
    corruptOutlines: [],
  };

  const dirNames = (await fs2.exists(WORKS_DIR))
    ? await fs2.readDir(WORKS_DIR)
    : [];
  /* works/ 下只有作品目录；混入文件时 loadWork 会失败，跳过即可。 */
  const onDisk = new Set<string>();
  for (const name of dirNames) {
    try {
      const work = await loadWork(root, name);
      onDisk.add(name);
      if (!ws.order.includes(name) && !ws.archived.includes(name)) {
        report.orphans.push({
          id: name,
          title: work.title,
          updatedAt: work.updatedAt,
        });
      }
    } catch {
      /* 非作品目录或元数据损坏，不认领。 */
    }
  }

  for (const id of [...ws.order, ...ws.archived]) {
    if (!onDisk.has(id)) report.missing.push({ id });
  }

  /* 孤儿补进常规列表末尾；顺序无从考证，追加是最不引入意外的做法。 */
  const order = [...ws.order, ...report.orphans.map((o) => o.id)];

  /*
   * 归档标记对账：清单里在哪一分区，work.json 就该是什么值。
   * 只改 work.json，不动分区——分区是意图，标记是派生值。
   */
  for (const [id, archived] of [
    ...ws.order.map((id) => [id, false] as const),
    ...ws.archived.map((id) => [id, true] as const),
    ...report.orphans.map((o) => [o.id, false] as const),
  ]) {
    try {
      const work = await loadWork(root, id);
      if (work.archived === archived) continue;
      await saveWork(root, { ...work, archived });
      report.flagsFixed.push(id);
    } catch {
      /* 元数据不可读的条目跳过，不为它中断整次扫描。 */
    }
  }

  /* 指向空目录的条目留着：可能是作品拷到别处了，静默摘除等于替用户删除。 */
  const next = workspaceSchema.parse({ ...ws, order });
  await saveWorkspace(root, next);

  /*
   * 清单对完，再逐部作品对结构树与章文件。
   *
   * 清单只管"有哪些作品"，管不到作品内部。卷与章的删除会摘掉结构树
   * 节点却可能留住文件（回收站那条路径走失败时的残留），反过来文件被
   * 外部删了节点还在，用户点进去就是一片空白。这两类同样需要扫描，
   * 但要分给每部作品自己的目录去查。
   */
  await scanWorkOutlines(
    root,
    [...ws.order, ...ws.archived, ...report.orphans.map((o) => o.id)],
    report
  );

  log.info("workspace scan done", {
    orphans: report.orphans.length,
    missing: report.missing.length,
    flagsFixed: report.flagsFixed.length,
    danglingChapters: report.danglingChapters.length,
    recoveredChapters: report.recoveredChapters.length,
  });
  return report;
}

/**
 * 逐部作品对账结构树与章文件。
 *
 * 先跑 reconcileChapterIds —— 它处理早期版本"节点与文件各自生成 id"
 * 的历史遗留，把节点 id 纠正到与文件名一致。之后才做双向清点，
 * 顺序不能反：id 没对齐时"节点在、文件不在"全是假象。
 *
 * 找回章节点时只补节点、不动章文件：正文是完整的，缺的只是一个入口。
 * 挂到根层（游离章）而非硬塞进某卷——它在原属哪一卷无从考证，
 * 放进随便一卷等于替用户编造了结构，放到根层用户自己拖一下就行。
 */
async function scanWorkOutlines(
  root: string,
  workIds: string[],
  report: ScanReport
): Promise<void> {
  for (const workId of workIds) {
    try {
      /* reconcileChapterIds 自带 work lock 并在锁内重读、备份后写盘。 */
      const aligned = await reconcileChapterIds(root, workId);
      const adopted = await withKeyedLock(workLockKey(root, workId), () =>
        adoptChapterFilesUnlocked(root, workId)
      );
      if (adopted) report.recoveredChapters.push({ workId, count: adopted });

      const fs2 = createFs(root);
      let files: string[] = [];
      try {
        files = await fs2.readDir(joinRel("works", workId, "chapters"));
      } catch {
        /* 没有章目录：新作品或全删光了。 */
      }
      const diskIds = new Set(
        files
          .filter((f) => f.endsWith(".json"))
          .map((f) => f.slice(0, -".json".length))
      );
      const dangling = aligned.nodes.filter(
        (n) => n.type === "chapter" && !diskIds.has(n.id)
      );
      if (dangling.length) {
        /*
         * 只报告不删：节点还在可能只是章文件被手工挪走，或 ids 尚未对齐。
         * 删节点等于让这一章从作品里彻底消失，正文还躺在磁盘上没人认领，
         * 比"有个空章节"糟得多。
         */
        report.danglingChapters.push({ workId, count: dangling.length });
      }
    } catch (err) {
      log.warn("scan: outline reconcile failed", { workId, err });
      if (isAppError(err) && err.code === "data_corrupt") {
        const details =
          err.details && typeof err.details === "object"
            ? (err.details as { file?: unknown })
            : {};
        report.corruptOutlines.push({
          workId,
          file:
            typeof details.file === "string"
              ? details.file
              : joinRel("works", workId, "outline.json"),
        });
      }
    }
  }
}

/**
 * 为盘面上无人认领的章文件补建结构树节点（挂为游离章）。
 *
 * 整个读-改-写在 work lock 内完成并重新读取 outline，避免覆盖并发写入；
 * 无法解析的章文件不伪造默认标题，直接跳过。
 */
async function adoptChapterFilesUnlocked(
  root: string,
  workId: string
): Promise<number> {
  const fs2 = createFs(root);
  let files: string[] = [];
  try {
    files = await fs2.readDir(joinRel("works", workId, "chapters"));
  } catch {
    return 0;
  }
  const diskIds = files
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length));
  if (!diskIds.length) return 0;

  const outline = await loadOutline(root, workId);
  const chapterNodeIds = new Set(
    outline.nodes.filter((n) => n.type === "chapter").map((n) => n.id)
  );
  const free = diskIds.filter((id) => !chapterNodeIds.has(id));
  if (!free.length) return 0;

  const dangling = outline.nodes.filter(
    (n) => n.type === "chapter" && !diskIds.includes(n.id)
  );
  if (dangling.length) {
    /*
     * 有尚未对齐的章节点时不补游离章：其中可能正有等待 reconcile 的
     * 历史遗留（时间戳配对失败或歧义），贸然补节点会制造重复入口。
     */
    return 0;
  }

  const parsed: { chapter: ReturnType<typeof chapterSchema.parse> }[] = [];
  for (const id of free) {
    try {
      const raw = await fs2.readText(
        joinRel("works", workId, "chapters", id + ".json")
      );
      const result = chapterSchema.safeParse(JSON.parse(raw));
      if (!result.success) {
        log.warn("scan: chapter file invalid, skipped", { workId, id });
        continue;
      }
      parsed.push({ chapter: result.data });
    } catch (err) {
      log.warn("scan: chapter file unreadable, skipped", { workId, id, err });
    }
  }
  if (!parsed.length) return 0;

  /* 按写作时间排序，恢复后的顺序才和写作顺序一致。 */
  parsed.sort(
    (left, right) =>
      left.chapter.createdAt - right.chapter.createdAt ||
      left.chapter.id.localeCompare(right.chapter.id)
  );

  let next: Outline = outline;
  for (const { chapter } of parsed) {
    const createdAt = chapter.createdAt;
    const node: OutlineNode = outlineNodeSchema.parse({
      id: chapter.id,
      type: "chapter",
      title: chapter.title,
      parentId: null,
      order: nextOrder(next, null),
      status: "draft",
      synopsis: "",
      preface: "",
      plotSummary: "",
      collapsed: false,
      createdAt,
      updatedAt: Math.max(createdAt, chapter.updatedAt),
    });
    next = { nodes: [...next.nodes, node] };
  }
  await saveOutlineUnlocked(root, workId, next);
  log.info("scan: chapter nodes adopted", { workId, count: parsed.length });
  return parsed.length;
}

/**
 * 改写作品自身的归档标记。
 *
 * 元数据可能已被用户手工删掉或损坏，这里刻意吞掉异常：归档的清单部分
 * 已经落盘成功了，为了一条附属标记把整个操作报失败不划算——
 * 冷启动时的目录兜底扫描仍会把这这部作品捡回来。
 */
async function setWorkArchived(
  root: string,
  workId: string,
  archived: boolean
): Promise<void> {
  try {
    const work = await loadWork(root, workId);
    if (work.archived === archived) return;
    await saveWork(root, { ...work, archived });
  } catch (err) {
    log.warn("work archived flag not persisted", { workId, err });
  }
}
