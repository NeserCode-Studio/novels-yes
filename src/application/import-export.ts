import { z } from "zod";

import { AppError } from "./errors";
import { requireRoot, requireWorkId } from "./helpers";
import { saveChapterCommand } from "./chapter";
import { defineAppCommand } from "./types";
import {
  importFileName,
  importTitleFromPath,
  parseImportText,
  pickAndReadText,
  saveImportSections,
  type ParsedImport,
} from "@/services/import";
import {
  buildExportText,
  exportToFile,
  type ExportOptions,
} from "@/services/export";
import { createWork, loadWorkspace, saveWork, saveWorkspace } from "@/services/workspace";
import { loadChapter } from "@/services/chapter";
import { moveToTrash, purgeFromTrash } from "@/services/trash";
import { workDir } from "@/services/paths";
import { createLogger } from "@/lib/logger";

const log = createLogger("ImportExport");

const PREVIEW_TTL_MS = 10 * 60 * 1000;

interface StoredImportPreview {
  expiresAt: number;
  path: string;
  fileName: string;
  title: string;
  parsed: ParsedImport;
}

const previews = new Map<string, StoredImportPreview>();

function prunePreviews(): void {
  const now = Date.now();
  for (const [id, preview] of previews) {
    if (preview.expiresAt <= now) previews.delete(id);
  }
}

export function describeImportPreview(previewId: string) {
  prunePreviews();
  const preview = previews.get(previewId);
  if (!preview) return null;
  return {
    preview_id: previewId,
    expires_at: preview.expiresAt,
    title: preview.title,
    file_name: preview.fileName,
    format: preview.parsed.format,
    synopsis: preview.parsed.synopsis,
    card_count: preview.parsed.cards.length,
    section_count: preview.parsed.sections.length,
    volumes: preview.parsed.volumes,
    sections: preview.parsed.sections.map((section) => ({
      title: section.title,
      volume_title: section.volumeTitle,
      card_count: section.cards.length,
      preview: section.cards
        .slice(0, 3)
        .map((card) => card.text.slice(0, 300))
        .join("\n"),
    })),
  };
}

const exportOptionsSchema = z
  .object({
    format: z.enum(["txt", "md"]).default("txt"),
    include_chapter_title: z.boolean().default(true),
    include_volume_title: z.boolean().default(true),
    indent_paragraph: z.boolean().default(true),
    newline: z.enum(["lf", "crlf"]).default("crlf"),
    title_format: z.enum(["plain", "bracket", "hash"]).default("plain"),
  })
  .strict();

const DEFAULT_EXPORT_INPUT = {
  format: "txt",
  include_chapter_title: true,
  include_volume_title: true,
  indent_paragraph: true,
  newline: "crlf",
  title_format: "plain",
} as const;

function exportOptions(
  input: z.infer<typeof exportOptionsSchema>
): ExportOptions {
  return {
    format: input.format,
    includeChapterTitle: input.include_chapter_title,
    includeVolumeTitle: input.include_volume_title,
    indentParagraph: input.indent_paragraph,
    newline: input.newline,
    titleFormat: input.title_format,
  };
}

const importPreview = defineAppCommand({
  id: "novels_import_preview",
  title: "Preview novel import",
  description:
    "Open the application file picker, then parse the user-selected txt or md file without writing workspace data.",
  input: z
    .object({
      strip_section_numbers: z.boolean().default(false),
      auto_paragraph: z.boolean().default(true),
    })
    .strict(),
  permission: "write",
  risk: "R1",
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  async execute(input) {
    prunePreviews();
    const selected = await pickAndReadText({
      title: "选择要导入的小说文件",
      filterName: "Novel text",
    });
    if (!selected) {
      throw new AppError("cancelled", "The user cancelled file selection.");
    }
    const path = selected.path;
    const decoded = selected;
    const parsed = parseImportText(path, decoded.content, {
      stripSectionNumbers: input.strip_section_numbers,
      autoParagraph: input.auto_paragraph,
    });
    const id = crypto.randomUUID();
    const title = importTitleFromPath(path);
    previews.set(id, {
      expiresAt: Date.now() + PREVIEW_TTL_MS,
      path,
      fileName: selected.fileName || importFileName(path),
      title,
      parsed,
    });
    return {
      preview_id: id,
      expires_at: Date.now() + PREVIEW_TTL_MS,
      title,
      format: parsed.format,
      encoding: decoded.encoding,
      had_bom: decoded.hadBom,
      synopsis: parsed.synopsis,
      card_count: parsed.cards.length,
      section_count: parsed.sections.length,
      volumes: parsed.volumes,
      sections: parsed.sections.map((section) => ({
        title: section.title,
        volume_title: section.volumeTitle,
        card_count: section.cards.length,
        preview: section.cards
          .slice(0, 2)
          .map((card) => card.text.slice(0, 240))
          .join("\n"),
      })),
    };
  },
});

const importCommit = defineAppCommand({
  id: "novels_import_commit",
  title: "Commit novel import",
  description:
    "Commit a one-time import preview into a new work or append it to an existing chapter.",
  input: z
    .object({
      preview_id: z.string().uuid(),
      target: z.enum(["work", "chapter"]),
      work_id: z.string().uuid().optional(),
      chapter_id: z.string().uuid().optional(),
      expected_revision: z.number().int().nonnegative().optional(),
      title: z.string().trim().min(1).max(200).optional(),
      synopsis: z.string().max(50_000).optional(),
      auto_paragraph: z.boolean().default(true),
    })
    .strict(),
  permission: "write",
  risk: "R2",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    prunePreviews();
    const preview = previews.get(input.preview_id);
    if (!preview) {
      throw new AppError(
        "not_found",
        "The import preview expired or was already committed."
      );
    }

    if (input.target === "chapter") {
      const workId = requireWorkId(context, input.work_id);
      if (!input.chapter_id || input.expected_revision === undefined) {
        throw new AppError(
          "invalid_argument",
          "chapter target requires chapter_id and expected_revision."
        );
      }
      const chapter = await loadChapter(root, workId, input.chapter_id);
      if (!chapter) {
        throw new AppError("not_found", "The target chapter was not found.");
      }
      const saved = await saveChapterCommand({
        root,
        workId,
        chapter,
        cards: [...chapter.cards, ...preview.parsed.cards],
        expectedRevision: input.expected_revision,
        source: "mcp",
      });
      previews.delete(input.preview_id);
      return saved;
    }

    const workspace = await loadWorkspace(root);
    const title = input.title ?? preview.title;
    const created = await createWork(
      root,
      workspace,
      title,
      "",
      input.synopsis ?? preview.parsed.synopsis,
      input.auto_paragraph
    );
    try {
      await saveWork(root, {
        ...created.work,
        synopsis: input.synopsis ?? preview.parsed.synopsis,
        autoParagraph: input.auto_paragraph,
      });
      const outline = await saveImportSections(
        root,
        created.work.id,
        preview.parsed.sections,
        { front: "Front matter", untitled: "Untitled" },
        {
          volumes: preview.parsed.volumes,
          onProgress: (progress) => {
            context.progress.report({
              progress: progress.done,
              total: progress.total,
              message: progress.title,
            });
          },
        }
      );
      previews.delete(input.preview_id);
      return {
        work_id: created.work.id,
        title,
        sections: preview.parsed.sections.length,
        cards: preview.parsed.cards.length,
        outline,
      };
    } catch (err) {
      await rollbackImportedWork(root, workspace, created.work.id, title);
      throw err;
    }
  },
});

/** 导入失败时移除半成品作品目录并恢复清单；预览保留供用户重试。 */
async function rollbackImportedWork(
  root: string,
  previousWorkspace: Awaited<ReturnType<typeof loadWorkspace>>,
  workId: string,
  title: string
): Promise<void> {
  try {
    const item = await moveToTrash(root, {
      kind: "work",
      originId: workId,
      paths: [workDir(workId)],
      title,
      workId,
    });
    await purgeFromTrash(root, item.itemId);
  } catch (err) {
    log.warn("import rollback could not clear work directory", { workId, err });
  }
  try {
    await saveWorkspace(root, previousWorkspace);
  } catch (err) {
    log.warn("import rollback could not restore workspace manifest", {
      workId,
      err,
    });
  }
}

const exportText = defineAppCommand({
  id: "novels_export_text",
  title: "Export work as text",
  description:
    "Build txt or Markdown export text using validated formatting options. Large results are truncated by the MCP result layer.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      chapter_id: z.string().uuid().optional(),
      options: exportOptionsSchema.default(DEFAULT_EXPORT_INPUT),
    })
    .strict(),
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
    const text = await buildExportText(
      root,
      workId,
      exportOptions(input.options),
      input.chapter_id
    );
    return {
      text,
      chars: text.length,
      work_id: workId,
      chapter_id: input.chapter_id ?? null,
    };
  },
});

const exportFile = defineAppCommand({
  id: "novels_export_file",
  title: "Export work to file",
  description:
    "Open the application save dialog and write the selected work or chapter as txt or Markdown.",
  input: z
    .object({
      work_id: z.string().uuid().optional(),
      chapter_id: z.string().uuid().optional(),
      default_name: z.string().trim().min(1).max(200).default("novel"),
      options: exportOptionsSchema.default(DEFAULT_EXPORT_INPUT),
    })
    .strict(),
  permission: "write",
  risk: "R2",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  async execute(input, context) {
    const root = requireRoot(context);
    const workId = requireWorkId(context, input.work_id);
    const path = await exportToFile(
      root,
      workId,
      input.default_name,
      exportOptions(input.options),
      input.chapter_id
    );
    return path
      ? {
          exported: true,
          file_name:
            path.split(/[\\/]/).pop() ??
            `export.${input.options.format === "md" ? "md" : "txt"}`,
        }
      : { exported: false, cancelled: true };
  },
});

export const IMPORT_EXPORT_COMMANDS = [
  importPreview,
  importCommit,
  exportText,
  exportFile,
] as const;
