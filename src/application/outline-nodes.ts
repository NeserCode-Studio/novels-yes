import { z } from "zod";

import { AppError } from "./errors";
import { requireRoot, requireWorkId } from "./helpers";
import { defineAppCommand } from "./types";
import {
  loadEntries,
  loadTypes,
  type Entry,
  type TypeConfig,
} from "@/services/codex";
import { loadOutline, updateNode } from "@/services/outline";
import { saveOutlineNodeFields } from "@/services/outline-actions";
import {
  loadEmotionTypeConfig,
  loadWorkTimeline,
  type EmotionPoint,
} from "@/services/timeline";
import { loadWork } from "@/services/workspace";
import type { Outline, OutlineNode } from "@/shared/schema";
import { OUTLINE_NODE_TOOL_PROFILES } from "@/shared/outline-tools";

type NodeType = OutlineNode["type"];

const nodeInput = z
  .object({
    work_id: z.string().uuid().optional(),
    node_id: z.string().uuid(),
  })
  .strict();

const nodeStatus = z.enum(["draft", "revising", "final"]);
const expectedUpdatedAt = z.number().int().nonnegative().optional();

function requireNode(
  outline: Outline,
  nodeId: string,
  type: NodeType
): OutlineNode {
  const node = outline.nodes.find((item) => item.id === nodeId);
  if (!node) {
    throw new AppError("not_found", "The outline node was not found.");
  }
  if (node.type !== type) {
    throw new AppError(
      "invalid_argument",
      `node_id must reference a ${type} node.`,
      { actual_type: node.type }
    );
  }
  return node;
}

function assertRevision(
  node: OutlineNode,
  expectedUpdatedAtValue: number | undefined
): void {
  if (
    expectedUpdatedAtValue !== undefined &&
    node.updatedAt !== expectedUpdatedAtValue
  ) {
    throw new AppError(
      "revision_conflict",
      "The outline node changed. Reload it before writing.",
      { current_updated_at: node.updatedAt }
    );
  }
}

function ancestorsOf(outline: Outline, node: OutlineNode): OutlineNode[] {
  const byId = new Map(outline.nodes.map((item) => [item.id, item]));
  const result: OutlineNode[] = [];
  let parentId = node.parentId;
  const seen = new Set<string>();
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    result.unshift(parent);
    parentId = parent.parentId;
  }
  return result;
}

function childrenOf(outline: Outline, nodeId: string): OutlineNode[] {
  return outline.nodes
    .filter((item) => item.parentId === nodeId)
    .sort((left, right) => left.order - right.order);
}

function siblingsOf(outline: Outline, node: OutlineNode): OutlineNode[] {
  return outline.nodes
    .filter(
      (item) =>
        item.parentId === node.parentId &&
        item.type === node.type &&
        item.id !== node.id
    )
    .sort((left, right) => left.order - right.order);
}

function materialChapterOf(
  outline: Outline,
  node: OutlineNode
): OutlineNode | null {
  if (node.type === "chapter") return node;
  if (node.type === "volume") return null;

  const byId = new Map(outline.nodes.map((item) => [item.id, item]));
  let parentId = node.parentId;
  const seen = new Set<string>();
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) return null;
    if (parent.type === "chapter") return parent;
    parentId = parent.parentId;
  }
  return null;
}

function entrySnapshot(
  entry: Entry,
  types: Map<string, TypeConfig>
): Record<string, unknown> {
  const type = types.get(entry.typeId);
  return {
    id: entry.id,
    type_id: entry.typeId,
    type_label: type?.label ?? entry.typeId,
    name: entry.name,
    aliases: entry.aliases,
    tags: entry.tags,
    summary: entry.summary,
    body: entry.body,
    fields: entry.fields,
    scope: entry.scope,
  };
}

function emotionPointSnapshot(
  point: EmotionPoint,
  typeNames: Map<string, string>
): Record<string, unknown> {
  return {
    ...point,
    type_name: typeNames.get(point.typeId) ?? point.typeId,
  };
}

async function linkedMaterials(
  root: string,
  workId: string,
  chapter: OutlineNode | null
): Promise<Record<string, unknown>> {
  if (!chapter) {
    return {
      source_chapter: null,
      emotion_points: [],
      event_entries: [],
      linked_entries: [],
    };
  }

  const [timeline, emotionTypes, types] = await Promise.all([
    loadWorkTimeline(root, workId),
    loadEmotionTypeConfig(root),
    loadTypes(root),
  ]);
  const typeNames = new Map(
    emotionTypes.types.map((type) => [type.id, type.name])
  );
  const typeById = new Map(types.map((type) => [type.id, type]));
  const eventIds = new Set(
    timeline.eventChapterLinks
      .filter((link) => link.chapterId === chapter.id)
      .map((link) => link.eventId)
  );
  for (const point of timeline.emotionPoints) {
    if (point.chapterId === chapter.id && point.eventId) {
      eventIds.add(point.eventId);
    }
  }
  const linkedEntryIds = [
    ...new Set(
      timeline.entryChapterLinks
        .filter((link) => link.chapterId === chapter.id)
        .map((link) => link.entryId)
    ),
  ];
  const uniqueEntryIds = [...new Set([...eventIds, ...linkedEntryIds])];
  const entryById = new Map<string, Entry>();
  if (uniqueEntryIds.length) {
    const wanted = new Set(uniqueEntryIds);
    for (const entry of await loadEntries(root)) {
      if (wanted.has(entry.id)) entryById.set(entry.id, entry);
    }
  }
  const eventEntries = [...eventIds]
    .map((id) => entryById.get(id))
    .filter((entry): entry is Entry => Boolean(entry));
  const linkedEntries = linkedEntryIds
    .map((id) => entryById.get(id))
    .filter((entry): entry is Entry => Boolean(entry));

  return {
    source_chapter: {
      id: chapter.id,
      title: chapter.title,
      synopsis: chapter.synopsis,
      plot_summary: chapter.plotSummary,
    },
    emotion_points: timeline.emotionPoints
      .filter((point) => point.chapterId === chapter.id)
      .map((point) => emotionPointSnapshot(point, typeNames)),
    event_entries: eventEntries
      .filter((entry): entry is Entry => Boolean(entry))
      .map((entry) => entrySnapshot(entry, typeById)),
    linked_entries: linkedEntries
      .filter((entry): entry is Entry => Boolean(entry))
      .map((entry) => entrySnapshot(entry, typeById)),
  };
}

async function buildNodeContext(
  root: string,
  workId: string,
  nodeId: string,
  type: NodeType
): Promise<Record<string, unknown>> {
  const [outline, work] = await Promise.all([
    loadOutline(root, workId),
    loadWork(root, workId),
  ]);
  const node = requireNode(outline, nodeId, type);
  const profile = OUTLINE_NODE_TOOL_PROFILES[type];
  const chapter = materialChapterOf(outline, node);

  return {
    work: {
      id: work.id,
      title: work.title,
      type: work.type,
      synopsis: work.synopsis,
    },
    node_type: type,
    node,
    ancestors: ancestorsOf(outline, node),
    parent: outline.nodes.find((item) => item.id === node.parentId) ?? null,
    children: childrenOf(outline, node.id),
    siblings: siblingsOf(outline, node),
    linked_materials: await linkedMaterials(root, workId, chapter),
    mcp: {
      prompt: profile.promptName,
      read_tool: profile.readTool,
      update_tool: profile.updateTool,
      create_tool: profile.createTool,
      writable_fields: profile.writableFields,
    },
  };
}

function nodeReadCommand(
  type: NodeType,
  id: string,
  title: string,
  description: string
) {
  return defineAppCommand({
    id,
    title,
    description,
    input: nodeInput,
    permission: "read",
    risk: "R0",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async execute(input, context) {
      const root = requireRoot(context);
      const workId = requireWorkId(context, input.work_id);
      return buildNodeContext(root, workId, input.node_id, type);
    },
  });
}

const volumeGet = nodeReadCommand(
  "volume",
  "novels_volume_get",
  "Get volume context",
  "Return a volume, its ancestor path, child chapters and MCP tool profile."
);

const chapterOutlineGet = nodeReadCommand(
  "chapter",
  "novels_chapter_outline_get",
  "Get chapter outline context",
  "Return a chapter outline node with linked emotion points, events and Codex entries."
);

const sceneGet = nodeReadCommand(
  "scene",
  "novels_scene_get",
  "Get scene context",
  "Return a scene, its chapter context and linked emotion points, events and Codex entries."
);

const volumeUpdate = defineAppCommand({
  id: "novels_volume_update",
  title: "Update volume",
  description:
    "Update only volume fields after confirming that node_id references a volume.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      node_id: z.string().uuid(),
      expected_updated_at: expectedUpdatedAt,
      title: z.string().trim().min(1).max(200).optional(),
      preface: z.string().max(100_000).optional(),
      plot_summary: z.string().max(100_000).optional(),
      collapsed: z.boolean().optional(),
    })
    .strict()
    .refine(
      (value) =>
        value.title !== undefined ||
        value.preface !== undefined ||
        value.plot_summary !== undefined ||
        value.collapsed !== undefined,
      "At least one volume field is required."
    ),
  permission: "write",
  risk: "R1",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    const outline = await loadOutline(root, workId);
    const node = requireNode(outline, input.node_id, "volume");
    assertRevision(node, input.expected_updated_at);
    const next = await updateNode(
      root,
      workId,
      node.id,
      {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.preface !== undefined ? { preface: input.preface } : {}),
        ...(input.plot_summary !== undefined
          ? { plotSummary: input.plot_summary }
          : {}),
        ...(input.collapsed !== undefined
          ? { collapsed: input.collapsed }
          : {}),
      },
      { expectedUpdatedAt: input.expected_updated_at }
    );
    return {
      node_type: "volume" as const,
      node: next.nodes.find((item) => item.id === node.id) ?? null,
      outline: next,
    };
  },
});

const chapterOutlineUpdate = defineAppCommand({
  id: "novels_chapter_outline_update",
  title: "Update chapter outline",
  description:
    "Update only chapter outline fields and keep the chapter file title synchronized.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      node_id: z.string().uuid(),
      expected_updated_at: expectedUpdatedAt,
      title: z.string().trim().min(1).max(200).optional(),
      status: nodeStatus.optional(),
      synopsis: z.string().max(10_000).optional(),
      plot_summary: z.string().max(100_000).optional(),
    })
    .strict()
    .refine(
      (value) =>
        value.title !== undefined ||
        value.status !== undefined ||
        value.synopsis !== undefined ||
        value.plot_summary !== undefined,
      "At least one chapter outline field is required."
    ),
  permission: "write",
  risk: "R1",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    const outline = await loadOutline(root, workId);
    const node = requireNode(outline, input.node_id, "chapter");
    assertRevision(node, input.expected_updated_at);
    const next = await saveOutlineNodeFields(
      root,
      workId,
      node.id,
      {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
        ...(input.plot_summary !== undefined
          ? { plotSummary: input.plot_summary }
          : {}),
      },
      {
        expectedUpdatedAt: input.expected_updated_at,
        expectedType: "chapter",
      }
    );
    return {
      node_type: "chapter" as const,
      node: next.nodes.find((item) => item.id === node.id) ?? null,
      outline: next,
    };
  },
});

const sceneUpdate = defineAppCommand({
  id: "novels_scene_update",
  title: "Update scene",
  description:
    "Update only scene fields after confirming that node_id references a scene.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      node_id: z.string().uuid(),
      expected_updated_at: expectedUpdatedAt,
      title: z.string().trim().min(1).max(200).optional(),
      synopsis: z.string().max(10_000).optional(),
      plot_summary: z.string().max(100_000).optional(),
      collapsed: z.boolean().optional(),
    })
    .strict()
    .refine(
      (value) =>
        value.title !== undefined ||
        value.synopsis !== undefined ||
        value.plot_summary !== undefined ||
        value.collapsed !== undefined,
      "At least one scene field is required."
    ),
  permission: "write",
  risk: "R1",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    const outline = await loadOutline(root, workId);
    const node = requireNode(outline, input.node_id, "scene");
    assertRevision(node, input.expected_updated_at);
    const next = await updateNode(
      root,
      workId,
      node.id,
      {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
        ...(input.plot_summary !== undefined
          ? { plotSummary: input.plot_summary }
          : {}),
        ...(input.collapsed !== undefined
          ? { collapsed: input.collapsed }
          : {}),
      },
      { expectedUpdatedAt: input.expected_updated_at }
    );
    return {
      node_type: "scene" as const,
      node: next.nodes.find((item) => item.id === node.id) ?? null,
      outline: next,
    };
  },
});

export const OUTLINE_NODE_COMMANDS = [
  volumeGet,
  chapterOutlineGet,
  sceneGet,
  volumeUpdate,
  chapterOutlineUpdate,
  sceneUpdate,
] as const;
