import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  SmilePlus,
} from "lucide-react";

import { useI18n, useToast } from "@/composables";
import { useCodex } from "@/contexts/codex";
import { useOutline } from "@/contexts/outline";
import { useThemeContext } from "@/contexts/theme";
import { orderedChapterNodes } from "@/lib/outline-sequence";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EmotionPointDialog } from "@/components/novel/codex/timeline/EmotionPointDialog";
import type {
  TimelineChapter,
  TimelineEventView,
} from "@/components/novel/codex/timeline/shared";
import { TypeGlyph } from "@/components/novel/codex/TypeGlyph";
import type { Entry, TypeConfig } from "@/services/codex";
import {
  addEntryChapterLinks,
  addEventChapterLinks,
  buildEventRecords,
  entryInWorkScope,
  loadEmotionTypeConfig,
  loadWorkTimeline,
  removeEmotionPoint,
  removeEntryChapterLink,
  removeEventChapterLink,
  upsertEmotionPoint,
  type EmotionPoint,
  type EmotionTypeConfig,
  type WorkTimeline,
} from "@/services/timeline";

const EMOTION_SECTION = "__emotion__";

interface ChapterLinkDialogProps {
  open: boolean;
  root: string | null;
  workId: string | null;
  chapterId: string | null;
  onOpenChange: (open: boolean) => void;
  onChanged?: (timeline: WorkTimeline) => void;
}

export function ChapterLinkDialog({
  open,
  root,
  workId,
  chapterId,
  onOpenChange,
  onChanged,
}: ChapterLinkDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const { theme } = useThemeContext();
  const { entries, typeConfigs } = useCodex();
  const { chapters: outlineChapters, volumes } = useOutline();
  const [timeline, setTimeline] = useState<WorkTimeline | null>(null);
  const [config, setConfig] = useState<EmotionTypeConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [activeSection, setActiveSection] = useState(EMOTION_SECTION);
  const [query, setQuery] = useState("");
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [pointDialogOpen, setPointDialogOpen] = useState(false);
  const [editingPointId, setEditingPointId] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !root || !workId || !chapterId) return;

    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    Promise.all([loadWorkTimeline(root, workId), loadEmotionTypeConfig(root)])
      .then(([nextTimeline, nextConfig]) => {
        if (cancelled) return;
        setTimeline(nextTimeline);
        setConfig(nextConfig);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [chapterId, open, reloadVersion, root, workId]);

  useEffect(() => {
    if (!open) return;
    setActiveSection(EMOTION_SECTION);
    setQuery("");
    setPointDialogOpen(false);
    setEditingPointId(null);
    setPendingIds(new Set());
  }, [chapterId, open]);

  const chapters = useMemo<TimelineChapter[]>(() => {
    const volumeById = new Map(
      volumes.map((volume) => [volume.id, volume] as const)
    );
    return orderedChapterNodes(outlineChapters, volumes).map(
      (chapter, visualIndex) => ({
        ...chapter,
        visualIndex,
        volumeTitle: chapter.parentId
          ? (volumeById.get(chapter.parentId)?.title ?? null)
          : null,
      })
    );
  }, [outlineChapters, volumes]);

  const chapter = chapters.find((item) => item.id === chapterId) ?? null;
  const builtinTypes = useMemo(
    () =>
      typeConfigs
        .filter((type) => type.builtin)
        .sort((left, right) => left.order - right.order),
    [typeConfigs]
  );
  const scopedEntries = useMemo(
    () =>
      workId ? entries.filter((entry) => entryInWorkScope(entry, workId)) : [],
    [entries, workId]
  );
  const eventEntries = useMemo(
    () => scopedEntries.filter((entry) => entry.typeId === "event"),
    [scopedEntries]
  );
  const eventViews = useMemo<TimelineEventView[]>(() => {
    if (!timeline || !workId) return [];
    const chapterOrder = new Map(
      chapters.map((item, index) => [item.id, index] as const)
    );
    const records = buildEventRecords(
      eventEntries,
      timeline.eventChapterLinks,
      chapterOrder
    );
    const entryById = new Map(
      eventEntries.map((entry) => [entry.id, entry] as const)
    );
    return records.flatMap((record) => {
      const entry = entryById.get(record.entryId);
      return entry ? [{ entry, record }] : [];
    });
  }, [chapters, eventEntries, timeline, workId]);

  const linkedEntryIds = useMemo(() => {
    const ids = new Set<string>();
    if (!timeline || !chapterId) return ids;
    for (const link of timeline.entryChapterLinks) {
      if (link.chapterId === chapterId) ids.add(link.entryId);
    }
    return ids;
  }, [chapterId, timeline]);
  const linkedEventIds = useMemo(() => {
    const ids = new Set<string>();
    if (!timeline || !chapterId) return ids;
    for (const link of timeline.eventChapterLinks) {
      if (link.chapterId === chapterId) ids.add(link.eventId);
    }
    return ids;
  }, [chapterId, timeline]);

  const points = useMemo(() => {
    if (!timeline || !chapterId) return [];
    return timeline.emotionPoints
      .filter((point) => point.chapterId === chapterId)
      .sort((left, right) => left.createdAt - right.createdAt);
  }, [chapterId, timeline]);
  const emotionTypeById = useMemo(
    () =>
      new Map((config?.types ?? []).map((type) => [type.id, type] as const)),
    [config]
  );
  const editingPoint =
    timeline?.emotionPoints.find((point) => point.id === editingPointId) ??
    null;

  const activeType =
    activeSection === EMOTION_SECTION
      ? null
      : (builtinTypes.find((type) => type.id === activeSection) ?? null);
  const visibleEntries = useMemo(() => {
    if (!activeType) return [];
    const needle = query.trim().toLocaleLowerCase();
    return scopedEntries.filter((entry) => {
      if (entry.typeId !== activeType.id) return false;
      if (!needle) return true;
      return [entry.name, ...entry.aliases, ...entry.tags, entry.summary]
        .join(" ")
        .toLocaleLowerCase()
        .includes(needle);
    });
  }, [activeType, query, scopedEntries]);

  function typeLabel(type: TypeConfig): string {
    return type.label.trim() || (type.labelKey ? t(type.labelKey) : type.id);
  }

  function isLinked(entry: Entry): boolean {
    return entry.typeId === "event"
      ? linkedEventIds.has(entry.id)
      : linkedEntryIds.has(entry.id);
  }

  function linkedCountForType(type: TypeConfig): number {
    if (type.id === "event") return linkedEventIds.size;
    return scopedEntries.filter(
      (entry) => entry.typeId === type.id && linkedEntryIds.has(entry.id)
    ).length;
  }

  function setPending(id: string, pending: boolean) {
    setPendingIds((current) => {
      const next = new Set(current);
      if (pending) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function toggleEntry(entry: Entry) {
    if (!root || !workId || !chapterId || pendingIds.has(entry.id)) return;
    setPending(entry.id, true);
    try {
      const linked = isLinked(entry);
      const next =
        entry.typeId === "event"
          ? linked
            ? await removeEventChapterLink(root, workId, entry.id, chapterId)
            : await addEventChapterLinks(root, workId, entry.id, [chapterId])
          : linked
            ? await removeEntryChapterLink(root, workId, entry.id, chapterId)
            : await addEntryChapterLinks(root, workId, entry.id, [chapterId]);
      setTimeline(next);
      onChanged?.(next);
      toast.success("Editor.links.updated");
    } catch {
      toast.error("Editor.links.updateFailed");
    } finally {
      setPending(entry.id, false);
    }
  }

  async function savePoint(point: EmotionPoint): Promise<boolean> {
    if (!root || !workId) return false;
    try {
      const next = await upsertEmotionPoint(root, workId, point);
      setTimeline(next);
      onChanged?.(next);
      toast.success("Codex.timeline.saved");
      return true;
    } catch {
      toast.error("Codex.timeline.saveFailed");
      return false;
    }
  }

  async function deletePoint(pointId: string): Promise<boolean> {
    if (!root || !workId) return false;
    try {
      const next = await removeEmotionPoint(root, workId, pointId);
      setTimeline(next);
      onChanged?.(next);
      toast.success("Codex.timeline.deleted");
      return true;
    } catch {
      toast.error("Codex.timeline.deleteFailed");
      return false;
    }
  }

  function openNewPoint() {
    setEditingPointId(null);
    setPointDialogOpen(true);
  }

  function editPoint(pointId: string) {
    setEditingPointId(pointId);
    setPointDialogOpen(true);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex h-[min(88vh,760px)] w-[min(64rem,calc(100vw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
          <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12">
            <DialogTitle className="flex items-center gap-2 text-base">
              <Link2 className="size-4" />
              {t("Editor.links.title")}
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              {chapter?.title
                ? t("Editor.links.descriptionForChapter").replace(
                    "{title}",
                    chapter.title
                  )
                : t("Editor.links.description")}
            </DialogDescription>
          </DialogHeader>

          {loading ? (
            <div className="flex min-h-0 flex-1 items-center justify-center gap-2">
              <Loader2 className="text-muted-foreground size-4 animate-spin" />
              <span className="text-muted-foreground text-xs">
                {t("Editor.links.loading")}
              </span>
            </div>
          ) : loadFailed || !timeline ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <p className="text-sm font-medium">
                {t("Editor.links.loadFailed")}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setReloadVersion((current) => current + 1)}
              >
                <RefreshCw className="size-3.5" />
                {t("Codex.timeline.retry")}
              </Button>
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[13rem_minmax(0,1fr)] md:grid-rows-1">
              <aside className="scrollbar-app max-h-44 overflow-y-auto border-b p-2 md:max-h-none md:border-r md:border-b-0">
                <button
                  type="button"
                  className={[
                    "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors",
                    activeSection === EMOTION_SECTION
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-accent/45 text-muted-foreground",
                  ].join(" ")}
                  aria-pressed={activeSection === EMOTION_SECTION}
                  onClick={() => {
                    setActiveSection(EMOTION_SECTION);
                    setQuery("");
                  }}
                >
                  <SmilePlus className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    {t("Editor.links.emotions")}
                  </span>
                  <span className="text-[10px] tabular-nums">
                    {points.length}
                  </span>
                </button>

                <div className="text-muted-foreground/70 mt-3 mb-1 px-2 text-[10px]">
                  {t("Codex.type.builtinSection")}
                </div>
                <div className="flex flex-col gap-0.5">
                  {builtinTypes.map((type) => {
                    const selected = activeSection === type.id;
                    return (
                      <button
                        key={type.id}
                        type="button"
                        className={[
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                          selected
                            ? "bg-accent text-accent-foreground"
                            : "hover:bg-accent/45 text-muted-foreground",
                        ].join(" ")}
                        aria-pressed={selected}
                        onClick={() => {
                          setActiveSection(type.id);
                          setQuery("");
                        }}
                      >
                        <TypeGlyph icon={type.icon} className="size-3.5" />
                        <span className="min-w-0 flex-1 truncate">
                          {typeLabel(type)}
                        </span>
                        <span className="text-[10px] tabular-nums">
                          {linkedCountForType(type)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </aside>

              <section className="flex min-h-0 min-w-0 flex-col">
                {activeSection === EMOTION_SECTION ? (
                  <>
                    <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-medium">
                          <SmilePlus className="size-4" />
                          {t("Editor.links.emotions")}
                        </div>
                        <p className="text-muted-foreground mt-0.5 text-[11px]">
                          {t("Editor.links.emotionCount").replace(
                            "{count}",
                            String(points.length)
                          )}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!config?.types.length}
                        onClick={openNewPoint}
                      >
                        <Plus className="size-3.5" />
                        {t("Editor.links.addEmotion")}
                      </Button>
                    </div>

                    <div className="scrollbar-app min-h-0 flex-1 overflow-y-auto p-3">
                      {points.length ? (
                        <div className="flex flex-col gap-2">
                          {points.map((point) => {
                            const type = emotionTypeById.get(point.typeId);
                            return (
                              <button
                                key={point.id}
                                type="button"
                                className="border-border/70 hover:bg-accent/40 flex min-w-0 items-start gap-2 rounded-md border px-3 py-2.5 text-left transition-colors"
                                onClick={() => editPoint(point.id)}
                              >
                                <span
                                  className="mt-1 size-2.5 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor:
                                      type?.color[theme] ??
                                      "var(--muted-foreground)",
                                  }}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-2">
                                    <span className="min-w-0 flex-1 truncate text-xs font-medium">
                                      {type?.name ??
                                        t("Codex.timeline.unknownType")}
                                    </span>
                                    <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">
                                      {point.intensity
                                        ? `${point.intensity}/5`
                                        : t("Codex.timeline.unrated")}
                                    </span>
                                  </span>
                                  {point.note ? (
                                    <span className="text-muted-foreground mt-1 line-clamp-2 block text-[11px] leading-relaxed break-words">
                                      {point.note}
                                    </span>
                                  ) : null}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="border-border/70 flex min-h-48 flex-col items-center justify-center rounded-md border border-dashed px-6 text-center">
                          <SmilePlus className="text-muted-foreground size-5" />
                          <p className="text-muted-foreground mt-2 text-xs">
                            {t("Editor.links.noEmotions")}
                          </p>
                        </div>
                      )}
                    </div>
                  </>
                ) : activeType ? (
                  <>
                    <div className="shrink-0 border-b px-4 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <TypeGlyph
                            icon={activeType.icon}
                            className="size-4 shrink-0"
                          />
                          <span className="truncate text-sm font-medium">
                            {typeLabel(activeType)}
                          </span>
                        </div>
                        <span className="text-muted-foreground shrink-0 text-[11px]">
                          {t("Editor.links.linkedCount").replace(
                            "{count}",
                            String(linkedCountForType(activeType))
                          )}
                        </span>
                      </div>
                      <div className="relative mt-3">
                        <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2" />
                        <Input
                          value={query}
                          className="h-8 pl-8 text-xs"
                          placeholder={t("Editor.links.search")}
                          onChange={(event) => setQuery(event.target.value)}
                        />
                      </div>
                    </div>

                    <div className="scrollbar-app min-h-0 flex-1 overflow-y-auto p-3">
                      {visibleEntries.length ? (
                        <div className="flex flex-col gap-1.5">
                          {visibleEntries.map((entry) => {
                            const linked = isLinked(entry);
                            const pending = pendingIds.has(entry.id);
                            return (
                              <button
                                key={entry.id}
                                type="button"
                                role="checkbox"
                                aria-checked={linked}
                                disabled={pending}
                                className={[
                                  "flex min-w-0 items-start gap-2.5 rounded-md border px-3 py-2.5 text-left transition-colors",
                                  linked
                                    ? "border-primary/30 bg-accent/45"
                                    : "border-border/70 hover:bg-accent/35",
                                ].join(" ")}
                                onClick={() => void toggleEntry(entry)}
                              >
                                <span
                                  className={[
                                    "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border",
                                    linked
                                      ? "border-primary bg-primary text-primary-foreground"
                                      : "border-input",
                                  ].join(" ")}
                                >
                                  {pending ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : linked ? (
                                    <Check className="size-3" />
                                  ) : null}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block text-xs font-medium break-words">
                                    {entry.name}
                                  </span>
                                  {entry.summary ? (
                                    <span className="text-muted-foreground mt-1 line-clamp-2 block text-[11px] leading-relaxed break-words">
                                      {entry.summary}
                                    </span>
                                  ) : null}
                                  {entry.aliases.length ? (
                                    <span className="text-muted-foreground/70 mt-1 block truncate text-[10px]">
                                      {entry.aliases.join(" / ")}
                                    </span>
                                  ) : null}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="border-border/70 flex min-h-48 flex-col items-center justify-center rounded-md border border-dashed px-6 text-center">
                          <TypeGlyph
                            icon={activeType.icon}
                            className="text-muted-foreground size-5"
                          />
                          <p className="text-muted-foreground mt-2 text-xs">
                            {query.trim()
                              ? t("Editor.links.noMatch")
                              : t("Editor.links.noEntries")}
                          </p>
                        </div>
                      )}
                    </div>
                  </>
                ) : null}
              </section>
            </div>
          )}

          <DialogFooter className="shrink-0 border-t px-4 py-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t("Editor.links.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EmotionPointDialog
        open={pointDialogOpen}
        onOpenChange={(nextOpen) => {
          setPointDialogOpen(nextOpen);
          if (!nextOpen) setEditingPointId(null);
        }}
        chapters={chapter ? [chapter] : []}
        events={eventViews}
        types={config?.types ?? []}
        initialPoint={editingPoint}
        initialChapterId={chapterId}
        onSave={savePoint}
        onDelete={deletePoint}
      />
    </>
  );
}
