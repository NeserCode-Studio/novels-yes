import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ExternalLink,
  FileText,
  Link2,
  Save,
  Trash2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/composables";
import type { OutlineNode } from "@/shared/schema";

export interface OutlineNodeDraft {
  title: string;
  status: OutlineNode["status"];
  synopsis: string;
  plotSummary: string;
  preface: string;
}

export type OutlineSaveState = "saved" | "dirty" | "saving" | "error";

export interface OutlineNodeEditorProps {
  node: OutlineNode | null;
  draft: OutlineNodeDraft | null;
  parentTitle: string;
  saveState: OutlineSaveState;
  errorDetail?: string | null;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onChange: (patch: Partial<OutlineNodeDraft>) => void;
  onSave: () => void;
  onDiscard?: () => void;
  onReload?: () => void;
  onDelete: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onOpenEditor: () => void;
  onOpenLinks: () => void;
}

const STATUSES: OutlineNode["status"][] = ["draft", "revising", "final"];

export default function OutlineNodeEditor({
  node,
  draft,
  parentTitle,
  saveState,
  errorDetail,
  canMoveUp,
  canMoveDown,
  onChange,
  onSave,
  onDiscard,
  onReload,
  onDelete,
  onMoveUp,
  onMoveDown,
  onOpenEditor,
  onOpenLinks,
}: OutlineNodeEditorProps) {
  const { t } = useI18n();

  if (!node || !draft) {
    return (
      <div className="flex h-full min-h-72 items-center justify-center px-6 text-center">
        <div>
          <div className="border-border/70 bg-muted/20 mx-auto flex size-11 items-center justify-center rounded-md border">
            <FileText className="text-muted-foreground size-5" />
          </div>
          <h2 className="mt-4 text-sm font-medium">
            {t("Outline.node.empty")}
          </h2>
          <p className="text-muted-foreground mt-1 max-w-xs text-xs leading-relaxed">
            {t("Outline.node.emptyHint")}
          </p>
        </div>
      </div>
    );
  }

  const isVolume = node.type === "volume";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-border/70 flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
        <div className="min-w-0">
          <div className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
            {isVolume ? (
              <BookOpen className="size-3.5" />
            ) : (
              <FileText className="size-3.5" />
            )}
            <span>{t(`Outline.node.${node.type}`)}</span>
            {parentTitle ? (
              <>
                <span aria-hidden>/</span>
                <span className="truncate">{parentTitle}</span>
              </>
            ) : null}
          </div>
          <h2 className="mt-1 truncate text-lg font-semibold">
            {draft.title.trim() || t("Outline.node.untitled")}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span
            className={[
              "text-[11px]",
              saveState === "error"
                ? "text-destructive"
                : "text-muted-foreground",
            ].join(" ")}
          >
            {t(`Outline.status.${saveState}`)}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={saveState === "saving" || !draft.title.trim()}
            onClick={onSave}
          >
            <Save className="icon-sm" />
            {t("Outline.action.save")}
          </Button>
        </div>
      </header>

      {saveState === "error" ? (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center justify-between gap-2 border-b px-5 py-2 text-xs"
        >
          <div className="min-w-0">
            <span className="text-destructive font-medium">
              {t("Outline.error.banner")}
            </span>
            {errorDetail ? (
              <span className="text-muted-foreground ml-2 break-all">
                {errorDetail}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onDiscard ? (
              <Button size="sm" variant="ghost" onClick={onDiscard}>
                {t("Outline.action.discard")}
              </Button>
            ) : null}
            {onReload ? (
              <Button size="sm" variant="outline" onClick={onReload}>
                {t("Outline.action.reload")}
              </Button>
            ) : null}
            <Button size="sm" variant="outline" onClick={onSave}>
              {t("Outline.action.retry")}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="scrollbar-app min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6">
          <div className="flex flex-col gap-2">
            <Label htmlFor="outline-node-title">
              {t("Outline.node.title")}
            </Label>
            <Input
              id="outline-node-title"
              value={draft.title}
              placeholder={t("Outline.node.titlePlaceholder")}
              onChange={(event) => onChange({ title: event.target.value })}
            />
          </div>

          {isVolume ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="outline-node-preface">
                {t("Outline.node.preface")}
              </Label>
              <Textarea
                id="outline-node-preface"
                value={draft.preface}
                rows={10}
                placeholder={t("Outline.node.prefacePlaceholder")}
                onChange={(event) => onChange({ preface: event.target.value })}
              />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <Label>{t("Outline.node.status")}</Label>
                <div className="flex flex-wrap gap-1.5">
                  {STATUSES.map((status) => (
                    <Button
                      key={status}
                      type="button"
                      size="sm"
                      variant={draft.status === status ? "secondary" : "ghost"}
                      className={[
                        "h-8",
                        draft.status === status
                          ? "border-border border"
                          : "border border-transparent",
                      ].join(" ")}
                      aria-pressed={draft.status === status}
                      onClick={() => onChange({ status })}
                    >
                      <span
                        className={[
                          "size-1.5 rounded-full",
                          status === "final"
                            ? "bg-emerald-500"
                            : status === "revising"
                              ? "bg-amber-500"
                              : "bg-muted-foreground/55",
                        ].join(" ")}
                      />
                      {t(`Outline.node.status.${status}`)}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="outline-node-synopsis">
                  {t("Outline.node.synopsis")}
                </Label>
                <Textarea
                  id="outline-node-synopsis"
                  value={draft.synopsis}
                  rows={3}
                  placeholder={t("Outline.node.synopsisPlaceholder")}
                  onChange={(event) =>
                    onChange({ synopsis: event.target.value })
                  }
                />
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {t("Outline.node.synopsisHint")}
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="outline-node-plot-summary">
                  {t("Outline.node.plotSummary")}
                </Label>
                <Textarea
                  id="outline-node-plot-summary"
                  value={draft.plotSummary}
                  rows={9}
                  placeholder={t("Outline.node.plotSummaryPlaceholder")}
                  onChange={(event) =>
                    onChange({ plotSummary: event.target.value })
                  }
                />
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {t("Outline.node.plotSummaryHint")}
                </p>
              </div>

              <div className="border-border/70 flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Link2 className="size-4 shrink-0" />
                    {t("Editor.links.title")}
                  </div>
                  <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                    {t("Outline.node.linksHint")}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  onClick={onOpenLinks}
                >
                  <Link2 className="icon-sm" />
                  {t("Editor.links.manage")}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>

      <footer className="border-border/70 flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3">
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={onDelete}
        >
          <Trash2 className="icon-sm" />
          {t("Outline.action.delete")}
        </Button>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            disabled={!canMoveUp}
            aria-label={t("Outline.action.moveUp")}
            title={t("Outline.action.moveUp")}
            onClick={onMoveUp}
          >
            <ArrowUp className="icon-sm" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            disabled={!canMoveDown}
            aria-label={t("Outline.action.moveDown")}
            title={t("Outline.action.moveDown")}
            onClick={onMoveDown}
          >
            <ArrowDown className="icon-sm" />
          </Button>
          {!isVolume ? (
            <Button size="sm" variant="outline" onClick={onOpenEditor}>
              <ExternalLink className="icon-sm" />
              {t("Outline.action.openEditor")}
            </Button>
          ) : null}
        </div>
      </footer>
    </div>
  );
}
