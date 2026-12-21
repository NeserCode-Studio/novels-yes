import { z } from "zod";

import { AppError } from "./errors";
import { requireRoot, requireWorkId } from "./helpers";
import { OUTLINE_NODE_COMMANDS } from "./outline-nodes";
import { defineAppCommand } from "./types";
import {
  addNode,
  loadOutline,
  moveNode,
  reconcileChapterIds,
  updateNode,
} from "@/services/outline";
import {
  createChapterOutline,
  deleteOutlineBranch,
  saveOutlineNodeFields,
} from "@/services/outline-actions";
import { OUTLINE_NODE_TOOL_PROFILES } from "@/shared/outline-tools";

const nodeStatus = z.enum(["draft", "revising", "final"]);

const outlineGet = defineAppCommand({
  id: "novels_outline_get",
  title: "Get outline",
  description:
    "Return the complete flat outline with stable parent and order fields.",
  input: z.object({ work_id: z.string().uuid().optional() }).strict(),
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
    const outline = await loadOutline(root, workId);
    return {
      work_id: workId,
      nodes: [...outline.nodes].sort(
        (a, b) =>
          (a.parentId ?? "").localeCompare(b.parentId ?? "") ||
          a.order - b.order
      ),
    };
  },
});

const volumeCreate = defineAppCommand({
  id: "novels_volume_create",
  title: "Create volume",
  description: "Create a top-level volume with an optional preface.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      title: z.string().trim().min(1).max(200),
      preface: z.string().max(100_000).default(""),
    })
    .strict(),
  permission: "write",
  risk: "R1",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    const outline = await addNode(root, workId, {
      type: "volume",
      title: input.title,
      parentId: null,
      preface: input.preface,
    });
    return { outline };
  },
});

const chapterCreate = defineAppCommand({
  id: "novels_chapter_create",
  title: "Create chapter",
  description:
    "Create a chapter file and its outline node with the same ID. parent_id must reference a volume or be null.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      title: z.string().trim().min(1).max(200),
      parent_id: z.string().uuid().nullable().default(null),
      status: nodeStatus.default("draft"),
      synopsis: z.string().max(10_000).default(""),
    })
    .strict(),
  permission: "write",
  risk: "R1",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    const result = await createChapterOutline(
      root,
      workId,
      input.title,
      input.parent_id,
      input.synopsis,
      { status: input.status }
    );
    return { chapter: result.chapter, outline: result.outline };
  },
});

const sceneCreate = defineAppCommand({
  id: "novels_scene_create",
  title: "Create scene",
  description:
    "Create a scene node under an existing chapter or scene. Scenes are structural notes, not chapter files.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      title: z.string().trim().min(1).max(200),
      parent_id: z.string().uuid(),
      synopsis: z.string().max(10_000).default(""),
    })
    .strict(),
  permission: "write",
  risk: "R1",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    return {
      outline: await addNode(root, workId, {
        type: "scene",
        title: input.title,
        parentId: input.parent_id,
        synopsis: input.synopsis,
      }),
    };
  },
});

const nodeUpdate = defineAppCommand({
  id: "novels_node_update",
  title: "Update outline node",
  description:
    "Compatibility update for an outline node. Prefer the volume, chapter outline or scene update tool; fields are checked against the node type and expected_updated_at rejects stale writes.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      node_id: z.string().uuid(),
      expected_updated_at: z.number().int().nonnegative().optional(),
      title: z.string().trim().min(1).max(200).optional(),
      status: nodeStatus.optional(),
      synopsis: z.string().max(10_000).optional(),
      plot_summary: z.string().max(100_000).optional(),
      preface: z.string().max(100_000).optional(),
      collapsed: z.boolean().optional(),
    })
    .strict()
    .refine(
      (value) =>
        value.title !== undefined ||
        value.status !== undefined ||
        value.synopsis !== undefined ||
        value.plot_summary !== undefined ||
        value.preface !== undefined ||
        value.collapsed !== undefined,
      "At least one update field is required."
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
    const node = outline.nodes.find((item) => item.id === input.node_id);
    if (!node) {
      throw new AppError("not_found", "The outline node was not found.");
    }
    const updateFields = [
      "title",
      "status",
      "synopsis",
      "plot_summary",
      "preface",
      "collapsed",
    ].filter((field) => input[field as keyof typeof input] !== undefined);
    const allowedFields = new Set(
      OUTLINE_NODE_TOOL_PROFILES[node.type].writableFields
    );
    const invalidFields = updateFields.filter(
      (field) => !allowedFields.has(field)
    );
    if (invalidFields.length) {
      throw new AppError(
        "invalid_argument",
        "One or more fields are not valid for this outline node type.",
        { node_type: node.type, fields: invalidFields }
      );
    }
    const patch = {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
      ...(input.plot_summary !== undefined
        ? { plotSummary: input.plot_summary }
        : {}),
      ...(input.preface !== undefined ? { preface: input.preface } : {}),
      ...(input.collapsed !== undefined ? { collapsed: input.collapsed } : {}),
    };
    const next =
      node.type === "chapter"
        ? await saveOutlineNodeFields(root, workId, node.id, patch, {
            expectedUpdatedAt: input.expected_updated_at,
            expectedType: "chapter",
          })
        : await updateNode(root, workId, node.id, patch, {
            expectedUpdatedAt: input.expected_updated_at,
          });
    return {
      outline: next,
      node: next.nodes.find((item) => item.id === node.id) ?? null,
    };
  },
});

const nodeMove = defineAppCommand({
  id: "novels_node_move",
  title: "Move outline node",
  description:
    "Move a node to a parent and zero-based index, renumbering affected siblings.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      node_id: z.string().uuid(),
      target_parent_id: z.string().uuid().nullable(),
      target_index: z.number().int().nonnegative(),
    })
    .strict(),
  permission: "write",
  risk: "R1",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    return {
      outline: await moveNode(
        root,
        workId,
        input.node_id,
        input.target_parent_id,
        input.target_index
      ),
    };
  },
});

const nodeDelete = defineAppCommand({
  id: "novels_node_delete",
  title: "Delete outline node",
  description:
    "Move a chapter or volume subtree to trash and remove its outline nodes. Scene deletion is not supported.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      node_id: z.string().uuid(),
    })
    .strict(),
  permission: "write",
  risk: "R2",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    return {
      outline: await deleteOutlineBranch(root, workId, input.node_id),
    };
  },
});

const outlineReconcile = defineAppCommand({
  id: "novels_outline_reconcile",
  title: "Reconcile outline",
  description:
    "Repair historical chapter ID mismatches between the outline and chapter files. Backs up outline.json before applying unique timestamp matches.",
  input: z.object({ work_id: z.string().uuid().optional() }).strict(),
  permission: "write",
  risk: "R2",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    return {
      outline: await reconcileChapterIds(root, workId),
    };
  },
});

export const OUTLINE_COMMANDS = [
  outlineGet,
  volumeCreate,
  chapterCreate,
  sceneCreate,
  ...OUTLINE_NODE_COMMANDS,
  nodeUpdate,
  nodeMove,
  nodeDelete,
  outlineReconcile,
] as const;
