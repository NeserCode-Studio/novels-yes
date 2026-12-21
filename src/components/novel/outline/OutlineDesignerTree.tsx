import { useMemo, useState, type ReactNode } from "react";
import {
  BookOpen,
  ChevronRight,
  FileText,
  GripVertical,
  Plus,
  Trash2,
} from "lucide-react";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { useI18n } from "@/composables";
import type { OutlineNode } from "@/shared/schema";
import { markdownSummary } from "@/lib/markdown-preview";

const NODE_PREFIX = "outline-node:";
const DROP_PREFIX = "outline-drop:";

function nodeIdOf(id: string): string {
  return id.slice(NODE_PREFIX.length);
}

function dropId(parentId: string | null): string {
  return `${DROP_PREFIX}${parentId ?? "root"}`;
}

function parseDropId(id: string): string | null | undefined {
  if (!id.startsWith(DROP_PREFIX)) return undefined;
  const value = id.slice(DROP_PREFIX.length);
  return value === "root" ? null : value;
}

function sortNodes(nodes: OutlineNode[]): OutlineNode[] {
  return [...nodes].sort(
    (left, right) => left.order - right.order || left.id.localeCompare(right.id)
  );
}

interface SortableRowProps {
  node: OutlineNode;
  selected: boolean;
  collapsed?: boolean;
  childCount?: number;
  onSelect: () => void;
  onToggle?: () => void;
  onAddChapter?: () => void;
  onDelete?: () => void;
}

function SortableRow({
  node,
  selected,
  collapsed,
  childCount,
  onSelect,
  onToggle,
  onAddChapter,
  onDelete,
}: SortableRowProps) {
  const { t } = useI18n();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: NODE_PREFIX + node.id,
    data: { nodeId: node.id, type: node.type },
  });

  const isVolume = node.type === "volume";
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={[
        "group relative flex min-w-0 items-center gap-1 rounded-md border py-1.5 pr-1.5 pl-2 transition-colors",
        selected
          ? "bg-accent border-border text-accent-foreground"
          : "hover:bg-accent/45 border-transparent",
        isDragging ? "opacity-35" : "",
      ].join(" ")}
      {...attributes}
    >
      <button
        type="button"
        className="text-muted-foreground/45 hover:text-muted-foreground flex size-5 shrink-0 cursor-grab items-center justify-center active:cursor-grabbing"
        aria-label={t("Editor.node.dragHint")}
        title={t("Editor.node.dragHint")}
        {...listeners}
        onClick={(event) => event.stopPropagation()}
      >
        <GripVertical className="size-3" />
      </button>

      {isVolume ? (
        <button
          type="button"
          className="text-muted-foreground flex size-5 shrink-0 items-center justify-center rounded hover:bg-black/5 dark:hover:bg-white/5"
          aria-label={
            collapsed
              ? t("Outline.action.expand")
              : t("Outline.action.collapse")
          }
          title={
            collapsed
              ? t("Outline.action.expand")
              : t("Outline.action.collapse")
          }
          onClick={(event) => {
            event.stopPropagation();
            onToggle?.();
          }}
        >
          <ChevronRight
            className={[
              "size-3.5 transition-transform",
              collapsed ? "" : "rotate-90",
            ].join(" ")}
          />
        </button>
      ) : (
        <span className="w-5 shrink-0" />
      )}

      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        onClick={onSelect}
      >
        {isVolume ? (
          <BookOpen className="text-muted-foreground size-3.5 shrink-0" />
        ) : (
          <FileText className="text-muted-foreground size-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {node.title || t("Outline.node.untitled")}
          </span>
          {node.synopsis.trim() ? (
            <span className="text-muted-foreground mt-0.5 block truncate text-[11px]">
              {markdownSummary(node.synopsis)}
            </span>
          ) : null}
        </span>
      </button>

      {isVolume ? (
        <span className="text-muted-foreground/60 shrink-0 text-[10px] tabular-nums">
          {childCount ?? 0}
        </span>
      ) : node.status !== "draft" ? (
        <span
          className={[
            "size-1.5 shrink-0 rounded-full",
            node.status === "final" ? "bg-emerald-500" : "bg-amber-500",
          ].join(" ")}
          title={t(`Outline.node.status.${node.status}`)}
        />
      ) : null}

      {isVolume ? (
        <button
          type="button"
          className="text-muted-foreground hover:bg-accent hover:text-accent-foreground flex size-6 shrink-0 items-center justify-center rounded opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100"
          aria-label={t("Outline.action.addChapter")}
          title={t("Outline.action.addChapter")}
          onClick={(event) => {
            event.stopPropagation();
            onAddChapter?.();
          }}
        >
          <Plus className="size-3.5" />
        </button>
      ) : null}

      <button
        type="button"
        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive flex size-6 shrink-0 items-center justify-center rounded opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100"
        aria-label={t("Outline.action.delete")}
        title={t("Outline.action.delete")}
        onClick={(event) => {
          event.stopPropagation();
          onDelete?.();
        }}
      >
        <Trash2 className="size-3.5" />
      </button>
    </div>
  );
}

function DropContainer({
  parentId,
  children,
  className,
}: {
  parentId: string | null;
  children: ReactNode;
  className?: string;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: dropId(parentId),
    data: { parentId },
  });
  return (
    <div
      ref={setNodeRef}
      className={[
        "rounded-md transition-colors",
        isOver ? "bg-accent/45 ring-border ring-1" : "",
        className ?? "",
      ].join(" ")}
    >
      {children}
    </div>
  );
}

export interface OutlineDesignerTreeProps {
  nodes: OutlineNode[];
  selectedId: string | null;
  onSelect: (nodeId: string) => void;
  onMove: (
    nodeId: string,
    parentId: string | null,
    targetIndex: number
  ) => void | Promise<void>;
  onCreateVolume: () => void;
  onAddChapter: (parentId: string | null) => void;
  onDelete: (nodeId: string) => void;
}

export default function OutlineDesignerTree({
  nodes,
  selectedId,
  onSelect,
  onMove,
  onCreateVolume,
  onAddChapter,
  onDelete,
}: OutlineDesignerTreeProps) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  );

  const byId = useMemo(
    () => new Map(nodes.map((node) => [node.id, node])),
    [nodes]
  );
  const volumes = useMemo(
    () => sortNodes(nodes.filter((node) => node.type === "volume")),
    [nodes]
  );
  const chapters = useMemo(
    () => sortNodes(nodes.filter((node) => node.type === "chapter")),
    [nodes]
  );
  const chaptersByParent = useMemo(() => {
    const map = new Map<string | null, OutlineNode[]>();
    for (const chapter of chapters) {
      const list = map.get(chapter.parentId) ?? [];
      list.push(chapter);
      map.set(chapter.parentId, list);
    }
    return map;
  }, [chapters]);
  const topLevel = useMemo(
    () => sortNodes([...volumes, ...(chaptersByParent.get(null) ?? [])]),
    [chaptersByParent, volumes]
  );
  const activeNode = activeId ? (byId.get(activeId) ?? null) : null;

  function handleDragStart(event: DragStartEvent) {
    setActiveId(nodeIdOf(String(event.active.id)));
  }

  function handleDragEnd(event: DragEndEvent) {
    const active = nodeIdOf(String(event.active.id));
    setActiveId(null);
    if (!event.over) return;
    const source = byId.get(active);
    if (!source) return;

    const overId = String(event.over.id);
    const overNodeId = overId.startsWith(NODE_PREFIX) ? nodeIdOf(overId) : null;
    if (overNodeId === active) return;
    const dropParent = parseDropId(overId);

    if (source.type === "volume" && dropParent === undefined) {
      const target = overNodeId ? byId.get(overNodeId) : null;
      if (!target || (target.type !== "volume" && target.parentId !== null)) {
        return;
      }
      const without = topLevel.filter((node) => node.id !== source.id);
      const targetIndex = without.findIndex((node) => node.id === target.id);
      if (targetIndex < 0) return;
      commitMove(source.id, null, targetIndex);
      return;
    }

    if (source.type !== "chapter") return;

    let targetParent: string | null = source.parentId;
    let targetIndex: number | null = null;

    if (dropParent !== undefined) {
      targetParent = dropParent;
      targetIndex =
        targetParent === null
          ? topLevel.filter((node) => node.id !== source.id).length
          : (chaptersByParent.get(targetParent) ?? []).filter(
              (node) => node.id !== source.id
            ).length;
    } else {
      const target = overNodeId ? byId.get(overNodeId) : null;
      if (!target) return;
      if (target.type === "volume") {
        targetParent = target.id;
        targetIndex = (chaptersByParent.get(target.id) ?? []).filter(
          (node) => node.id !== source.id
        ).length;
      } else if (target.type === "chapter") {
        targetParent = target.parentId;
        const siblings =
          targetParent === null
            ? topLevel.filter((node) => node.id !== source.id)
            : (chaptersByParent.get(targetParent) ?? []).filter(
                (node) => node.id !== source.id
              );
        const before = siblings.findIndex((node) => node.id === target.id);
        targetIndex = before < 0 ? siblings.length : before;
      }
    }

    if (targetIndex === null) return;
    commitMove(source.id, targetParent, targetIndex);
  }

  function commitMove(
    nodeId: string,
    parentId: string | null,
    targetIndex: number
  ) {
    void Promise.resolve(onMove(nodeId, parentId, targetIndex)).catch(() => {
      /* 调用方负责提示；这里只阻止拖拽回调产生未处理的 rejection。 */
    });
  }

  const collisionDetection = (args: Parameters<typeof pointerWithin>[0]) => {
    const pointer = pointerWithin(args);
    return pointer.length ? pointer : closestCenter(args);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="row-label">{t("Outline.tree.title")}</h2>
        <span className="text-muted-foreground/60 text-[10px] tabular-nums">
          {t("Outline.tree.volumeCount").replace(
            "{count}",
            String(volumes.length)
          )}{" "}
          ·{" "}
          {t("Outline.tree.chapterCount").replace(
            "{count}",
            String(chapters.length)
          )}
        </span>
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveId(null)}
      >
        <div className="scrollbar-app min-h-0 flex-1 overflow-y-auto pr-1">
          {topLevel.length ? (
            <SortableContext
              items={topLevel.map((node) => NODE_PREFIX + node.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className="flex flex-col gap-1">
                {topLevel.map((node) => {
                  if (node.type === "chapter") {
                    return (
                      <SortableRow
                        key={node.id}
                        node={node}
                        selected={selectedId === node.id}
                        onSelect={() => onSelect(node.id)}
                        onDelete={() => onDelete(node.id)}
                      />
                    );
                  }

                  const children = chaptersByParent.get(node.id) ?? [];
                  const isCollapsed = collapsed[node.id] ?? false;
                  return (
                    <div key={node.id} className="min-w-0">
                      <SortableRow
                        node={node}
                        selected={selectedId === node.id}
                        collapsed={isCollapsed}
                        childCount={children.length}
                        onSelect={() => onSelect(node.id)}
                        onToggle={() =>
                          setCollapsed((previous) => ({
                            ...previous,
                            [node.id]: !previous[node.id],
                          }))
                        }
                        onAddChapter={() => onAddChapter(node.id)}
                        onDelete={() => onDelete(node.id)}
                      />
                      {!isCollapsed ? (
                        <DropContainer
                          parentId={node.id}
                          className="mt-1 ml-4 border-l pl-2"
                        >
                          {children.length ? (
                            <SortableContext
                              items={children.map(
                                (chapter) => NODE_PREFIX + chapter.id
                              )}
                              strategy={verticalListSortingStrategy}
                            >
                              <div className="flex flex-col gap-1">
                                {children.map((chapter) => (
                                  <SortableRow
                                    key={chapter.id}
                                    node={chapter}
                                    selected={selectedId === chapter.id}
                                    onSelect={() => onSelect(chapter.id)}
                                    onDelete={() => onDelete(chapter.id)}
                                  />
                                ))}
                              </div>
                            </SortableContext>
                          ) : (
                            <button
                              type="button"
                              className="text-muted-foreground/60 hover:bg-accent/45 hover:text-foreground flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-xs"
                              onClick={() => onAddChapter(node.id)}
                            >
                              <Plus className="size-3.5" />
                              {t("Outline.action.addChapter")}
                            </button>
                          )}
                        </DropContainer>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </SortableContext>
          ) : (
            <div className="border-border/70 flex flex-col items-center gap-3 rounded-md border border-dashed px-3 py-7 text-center">
              <p className="text-muted-foreground text-xs">
                {t("Outline.tree.empty")}
              </p>
              <button
                type="button"
                className="bg-primary text-primary-foreground flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium"
                onClick={onCreateVolume}
              >
                <Plus className="size-3.5" />
                {t("Outline.empty.createVolume")}
              </button>
            </div>
          )}

          <DropContainer
            parentId={null}
            className={
              activeNode ? "border-border/60 mt-2 border border-dashed p-1" : ""
            }
          >
            {activeNode?.type === "chapter" ? (
              <p className="text-muted-foreground/60 py-1 text-center text-[10px]">
                {t("Outline.dialog.noVolume")}
              </p>
            ) : null}
          </DropContainer>
        </div>

        <DragOverlay dropAnimation={null}>
          {activeNode ? (
            <div className="bg-popover flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm shadow-lg">
              {activeNode.type === "volume" ? (
                <BookOpen className="text-muted-foreground size-3.5" />
              ) : (
                <FileText className="text-muted-foreground size-3.5" />
              )}
              <span className="max-w-64 truncate">{activeNode.title}</span>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
