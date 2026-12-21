import { zodToJsonSchema } from "zod-to-json-schema";

import { APP_COMMANDS } from "@/application/registry";
import type { Permission } from "@/application/types";
import {
  MCP_COMPATIBLE_VERSIONS,
  MCP_PROTOCOL_VERSION,
  type McpManifest,
  type McpPromptDefinition,
  type McpResourceDefinition,
  type McpToolDefinition,
} from "./contracts";
import { canUsePermission } from "./permissions";
import { streamSchemaForField, STREAMABLE_FIELDS } from "./stream-input";

const RESOURCE_DEFINITIONS: McpResourceDefinition[] = [
  {
    uri: "novels://workspace",
    name: "workspace",
    title: "Current workspace",
    description:
      "Current workspace summary and readiness without absolute paths.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://workspace/recent",
    name: "recent-workspaces",
    title: "Recent workspaces",
    description: "Recent workspace display names and opaque IDs.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://works",
    name: "works",
    title: "Works",
    description: "Paginated work list for the current workspace.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://works/{workId}",
    name: "work",
    title: "Work",
    description: "Work metadata and counts.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://works/{workId}/outline",
    name: "outline",
    title: "Work outline",
    description: "Flat outline nodes with parent relationships and order.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://works/{workId}/chapters",
    name: "chapters",
    title: "Chapter list",
    description: "Chapter metadata from the chapter index.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://works/{workId}/chapters/{chapterId}",
    name: "chapter",
    title: "Chapter",
    description: "Chapter JSON with cards and revision.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://works/{workId}/chapters/{chapterId}/text",
    name: "chapter-text",
    title: "Chapter text",
    description: "Plain chapter text.",
    mimeType: "text/plain",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://works/{workId}/stats",
    name: "work-stats",
    title: "Work statistics",
    description: "Writing statistics and per-work word counts.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://codex/types",
    name: "codex-types",
    title: "Codex types",
    description: "Codex type configurations and field templates.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://codex/entries/{entryId}",
    name: "codex-entry",
    title: "Codex entry",
    description: "Codex entry with relations and mentions.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://trash",
    name: "trash",
    title: "Trash",
    description: "Workspace trash index.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://drafts",
    name: "drafts",
    title: "Drafts",
    description: "Draft entries belonging only to the current workspace.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://settings",
    name: "settings",
    title: "Application settings",
    description: "Writing preferences and application appearance settings.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
  {
    uri: "novels://schema/{domain}",
    name: "schema",
    title: "Domain schema",
    description: "Tool contract and JSON schema for a domain.",
    mimeType: "application/json",
    permission: "read",
    risk: "R0",
  },
];

const PROMPT_DEFINITIONS: McpPromptDefinition[] = [
  {
    name: "novels_continue_chapter",
    title: "Continue chapter",
    description:
      "Continue a selected chapter using its plot summary, nearby text and style constraints.",
    arguments: [
      {
        name: "work_id",
        description: "Work UUID.",
        required: true,
      },
      {
        name: "chapter_id",
        description: "Chapter UUID.",
        required: true,
      },
      {
        name: "direction",
        description: "Optional direction for the continuation.",
        required: false,
      },
    ],
  },
  {
    name: "novels_review_chapter",
    title: "Review chapter",
    description:
      "Review continuity, pacing, character voice and prose issues without writing changes.",
    arguments: [
      {
        name: "work_id",
        description: "Work UUID.",
        required: true,
      },
      {
        name: "chapter_id",
        description: "Chapter UUID.",
        required: true,
      },
    ],
  },
  {
    name: "novels_outline_plan",
    title: "Plan outline",
    description: "Produce or revise a volume, chapter and scene structure.",
    arguments: [
      {
        name: "work_id",
        description: "Work UUID.",
        required: true,
      },
      {
        name: "goal",
        description: "Planning goal.",
        required: true,
      },
    ],
  },
  {
    name: "novels_volume_plan",
    title: "Plan volume",
    description:
      "Plan one volume with its child chapters, linked materials and preface.",
    arguments: [
      {
        name: "work_id",
        description: "Work UUID.",
        required: true,
      },
      {
        name: "node_id",
        description: "Volume node UUID.",
        required: true,
      },
      {
        name: "direction",
        description: "Optional author direction for this volume.",
        required: false,
      },
    ],
  },
  {
    name: "novels_chapter_outline_plan",
    title: "Plan chapter outline",
    description:
      "Plan one chapter using its linked emotion points, events and Codex entries.",
    arguments: [
      {
        name: "work_id",
        description: "Work UUID.",
        required: true,
      },
      {
        name: "node_id",
        description: "Chapter node UUID.",
        required: true,
      },
      {
        name: "direction",
        description: "Optional author direction for this chapter.",
        required: false,
      },
    ],
  },
  {
    name: "novels_scene_plan",
    title: "Plan scene",
    description:
      "Plan one scene using its parent chapter context and linked materials.",
    arguments: [
      {
        name: "work_id",
        description: "Work UUID.",
        required: true,
      },
      {
        name: "node_id",
        description: "Scene node UUID.",
        required: true,
      },
      {
        name: "direction",
        description: "Optional author direction for this scene.",
        required: false,
      },
    ],
  },
  {
    name: "novels_consistency_audit",
    title: "Audit consistency",
    description:
      "Compare chapters against Codex entries, relations and declared scopes.",
    arguments: [
      {
        name: "work_id",
        description: "Work UUID.",
        required: true,
      },
    ],
  },
  {
    name: "novels_import_normalize",
    title: "Normalize import",
    description:
      "Inspect an import preview and propose chapter and volume cleanup.",
    arguments: [
      {
        name: "preview_id",
        description: "Import preview UUID.",
        required: true,
      },
    ],
  },
];

function schemaFor(schema: unknown): Record<string, unknown> {
  return zodToJsonSchema(schema as never, {
    target: "jsonSchema7",
    $refStrategy: "none",
  }) as Record<string, unknown>;
}

function inputSchemaFor(
  command: (typeof APP_COMMANDS)[number]
): Record<string, unknown> {
  const schema = schemaFor(command.input);
  const properties =
    schema.properties && typeof schema.properties === "object"
      ? (schema.properties as Record<string, unknown>)
      : {};
  const streamField = [...STREAMABLE_FIELDS].find(
    (field) => field in properties
  );
  const streamSchema = streamField ? streamSchemaForField(streamField) : null;
  if (!command.annotations?.readOnlyHint) {
    return {
      ...schema,
      properties: {
        ...properties,
        ...(streamSchema ? { input_stream: streamSchema } : {}),
      },
    };
  }
  return {
    ...schema,
    properties: {
      ...properties,
      ...(streamSchema ? { input_stream: streamSchema } : {}),
      response_format: {
        type: "string",
        enum: ["json", "markdown"],
        default: "json",
        description:
          "Use json for structured processing or markdown for human-readable text.",
      },
    },
  };
}

export function buildToolDefinitions(
  accessLevel: Permission
): McpToolDefinition[] {
  return APP_COMMANDS.filter((command) =>
    canUsePermission(accessLevel, command.permission)
  ).map((command) => ({
    name: command.id,
    title: command.title,
    description: command.description,
    inputSchema: inputSchemaFor(command),
    ...(command.output ? { outputSchema: schemaFor(command.output) } : {}),
    annotations: command.annotations ?? {},
    permission: command.permission,
    risk: command.risk,
  }));
}

export function buildMcpManifest(accessLevel: Permission): McpManifest {
  return Object.freeze({
    protocolVersion: MCP_PROTOCOL_VERSION,
    compatibleVersions: MCP_COMPATIBLE_VERSIONS,
    accessLevel,
    tools: Object.freeze(buildToolDefinitions(accessLevel)),
    resources: Object.freeze(
      RESOURCE_DEFINITIONS.filter((resource) =>
        canUsePermission(accessLevel, resource.permission)
      )
    ),
    prompts: Object.freeze(PROMPT_DEFINITIONS),
  }) as McpManifest;
}
