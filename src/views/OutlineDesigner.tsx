import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpen, FileText, ListTree, Plus } from "lucide-react";

import OutlineDesignerTree from "@/components/novel/outline/OutlineDesignerTree";
import OutlineNodeEditor, {
  type OutlineNodeDraft,
  type OutlineSaveState,
} from "@/components/novel/outline/OutlineNodeEditor";
import { ChapterLinkDialog } from "@/components/novel/editor/ChapterLinkDialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useI18n, useToast } from "@/composables";
import { registerAppFlush } from "@/application/editor-session";
import { useLibrary } from "@/contexts/library";
import { useOutline } from "@/contexts/outline";
import { useWorkspace } from "@/contexts/workspace";
import DataErrorPanel from "@/components/framework/DataErrorPanel";
import { createLogger } from "@/lib/logger";
import { useAppNavigation } from "@/lib/navigation";
import { addNode, loadOutline, moveNode } from "@/services/outline";
import {
  createChapterOutline,
  deleteOutlineBranch,
  saveOutlineNodeFields,
} from "@/services/outline-actions";
import { siblingsFor } from "@/lib/outline-move";
import { errorMessage } from "@/application/errors";
import type { OutlineNode } from "@/shared/schema";

const log = createLogger("OutlineDesigner");
const AUTO_SAVE_DELAY = 700;
const NO_VOLUME = "__none__";
const MAX_AUTO_SAVE_RETRIES = 1;

type NodeDialog =
  { kind: "volume" } | { kind: "chapter"; parentId: string | null } | null;

function sortNodes(nodes: OutlineNode[]): OutlineNode[] {
  return [...nodes].sort(
    (left, right) => left.order - right.order || left.id.localeCompare(right.id)
  );
}

function draftOf(node: OutlineNode): OutlineNodeDraft {
  return {
    title: node.title,
    status: node.status,
    synopsis: node.synopsis,
    plotSummary: node.plotSummary,
    preface: node.preface,
  };
}

function sameDraft(left: OutlineNodeDraft, right: OutlineNodeDraft): boolean {
  return (
    left.title === right.title &&
    left.status === right.status &&
    left.synopsis === right.synopsis &&
    left.plotSummary === right.plotSummary &&
    left.preface === right.preface
  );
}

export default function OutlineDesigner() {
  const { t } = useI18n();
  const toast = useToast();
  const { root, isOpen } = useWorkspace();
  const { currentWorkId, works, loadedRoot } = useLibrary();
  const {
    outline,
    loadError: outlineLoadError,
    reload: reloadOutline,
    setOutline,
    openChapter,
  } = useOutline();
  const { go, back } = useAppNavigation();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<OutlineNodeDraft | null>(null);
  const [saveState, setSaveState] = useState<OutlineSaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<NodeDialog>(null);
  const [nodeName, setNodeName] = useState("");
  const [chapterParent, setChapterParent] = useState<string>(NO_VOLUME);
  const [busy, setBusy] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [linkChapterId, setLinkChapterId] = useState<string | null>(null);

  const selectedIdRef = useRef(selectedId);
  const draftRef = useRef(draft);
  const saveStateRef = useRef(saveState);
  const savingRef = useRef(false);
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const autoRetriesRef = useRef(0);
  selectedIdRef.current = selectedId;
  draftRef.current = draft;
  saveStateRef.current = saveState;

  const nodes = useMemo(
    () => outline.nodes.filter((node) => node.type !== "scene"),
    [outline.nodes]
  );
  const volumes = useMemo(
    () => sortNodes(nodes.filter((node) => node.type === "volume")),
    [nodes]
  );
  const chapters = useMemo(
    () => sortNodes(nodes.filter((node) => node.type === "chapter")),
    [nodes]
  );
  const selectedNode = nodes.find((node) => node.id === selectedId) ?? null;
  const linkChapter =
    chapters.find((chapter) => chapter.id === linkChapterId) ?? null;
  const pendingDeleteNode =
    nodes.find((node) => node.id === pendingDeleteId) ?? null;
  const work = currentWorkId ? works[currentWorkId] : null;

  const topLevel = useMemo(
    () =>
      sortNodes([
        ...volumes,
        ...chapters.filter((chapter) => chapter.parentId === null),
      ]),
    [chapters, volumes]
  );

  const siblingsOf = useCallback(
    (node: OutlineNode): OutlineNode[] => siblingsFor(node, nodes),
    [nodes]
  );

  const parentTitle = useMemo(() => {
    if (!selectedNode?.parentId) return "";
    return nodes.find((node) => node.id === selectedNode.parentId)?.title ?? "";
  }, [nodes, selectedNode?.parentId]);

  useEffect(() => {
    if (!isOpen || !root) {
      go("home", { replace: true, transition: "back" });
      return;
    }
    if (loadedRoot !== root) return;
    if (!currentWorkId || !work || work.archived) {
      go("library", { replace: true, transition: "back" });
    }
  }, [currentWorkId, go, isOpen, loadedRoot, root, work]);

  useEffect(() => {
    const next = nodes.find((node) => node.id === selectedId);
    if (next) {
      if (
        saveState === "dirty" ||
        saveState === "saving" ||
        saveState === "error"
      ) {
        return;
      }
      setDraft(draftOf(next));
      return;
    }
    const first = topLevel[0] ?? null;
    setSelectedId(first?.id ?? null);
    setDraft(first ? draftOf(first) : null);
    saveStateRef.current = "saved";
    setSaveState("saved");
  }, [nodes, saveState, selectedId, topLevel]);

  const updateSaveState = useCallback((state: OutlineSaveState) => {
    saveStateRef.current = state;
    setSaveState(state);
  }, []);

  const saveSelected = useCallback(
    (options: { manual?: boolean } = {}): Promise<boolean> => {
      if (savePromiseRef.current) return savePromiseRef.current;
      if (!root || !currentWorkId || !selectedNode || !draft) {
        return Promise.resolve(true);
      }

      const snapshot = { ...draft };
      if (!snapshot.title.trim()) {
        /* 空标题不进入错误态：保留 dirty，让用户补完标题后自动保存继续。 */
        if (options.manual) toast.error("Outline.toast.titleRequired");
        return Promise.resolve(false);
      }

      savingRef.current = true;
      updateSaveState("saving");
      const promise = (async () => {
        try {
          const next = await saveOutlineNodeFields(
            root,
            currentWorkId,
            selectedNode,
            {
              title: snapshot.title,
              status: snapshot.status,
              synopsis: snapshot.synopsis,
              plotSummary: snapshot.plotSummary,
              preface: snapshot.preface,
            }
          );
          setOutline(next);
          autoRetriesRef.current = 0;
          setSaveError(null);
          const current = draftRef.current;
          const stillSelected = selectedIdRef.current === selectedNode.id;
          updateSaveState(
            stillSelected && current && !sameDraft(current, snapshot)
              ? "dirty"
              : "saved"
          );
          return true;
        } catch (err) {
          log.error("outline save failed", err);
          setSaveError(errorMessage(err));
          updateSaveState("error");
          toast.error("Outline.toast.saveFailed");
          return false;
        } finally {
          savingRef.current = false;
        }
      })();
      savePromiseRef.current = promise;
      void promise.finally(() => {
        if (savePromiseRef.current === promise) savePromiseRef.current = null;
      });
      return promise;
    },
    [
      currentWorkId,
      draft,
      root,
      selectedNode,
      setOutline,
      toast,
      updateSaveState,
    ]
  );

  const flushDraft = useCallback(async (): Promise<boolean> => {
    if (
      saveStateRef.current === "dirty" &&
      draftRef.current &&
      !draftRef.current.title.trim()
    ) {
      toast.error("Outline.toast.titleRequired");
      return false;
    }
    for (;;) {
      if (
        saveStateRef.current !== "dirty" &&
        saveStateRef.current !== "saving" &&
        saveStateRef.current !== "error"
      ) {
        return true;
      }
      const saved = await saveSelected();
      if (!saved) return false;
      if (saveStateRef.current === "dirty") continue;
      if (saveStateRef.current !== "saving") return true;
    }
  }, [saveSelected, toast]);

  const flushRef = useRef(flushDraft);
  flushRef.current = flushDraft;
  useEffect(() => {
    return () => {
      void flushRef.current();
    };
  }, []);
  /* 退出应用时与编辑器一起冲刷；保存失败要阻止关闭，而不是悄悄丢改动。 */
  useEffect(() => {
    return registerAppFlush(async () => {
      const saved = await flushRef.current();
      if (!saved) {
        throw new Error("Outline draft could not be saved before quitting.");
      }
    });
  }, []);

  useEffect(() => {
    if (saveState === "dirty" && draft) {
      if (!draft.title.trim()) return;
      const timer = window.setTimeout(() => {
        void saveSelected();
      }, AUTO_SAVE_DELAY);
      return () => window.clearTimeout(timer);
    }
    if (
      saveState === "error" &&
      autoRetriesRef.current < MAX_AUTO_SAVE_RETRIES
    ) {
      const timer = window.setTimeout(() => {
        autoRetriesRef.current += 1;
        void saveSelected();
      }, AUTO_SAVE_DELAY * 2);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [draft, saveSelected, saveState]);

  function updateDraft(patch: Partial<OutlineNodeDraft>) {
    autoRetriesRef.current = 0;
    setSaveError(null);
    setDraft((previous) => (previous ? { ...previous, ...patch } : previous));
    updateSaveState("dirty");
  }

  function discardDraft() {
    if (!selectedNode) return;
    autoRetriesRef.current = 0;
    setSaveError(null);
    setDraft(draftOf(selectedNode));
    updateSaveState("saved");
    toast.info("Outline.toast.discarded");
  }

  async function reloadSelected() {
    if (!root || !currentWorkId) return;
    try {
      const next = await loadOutline(root, currentWorkId);
      setOutline(next);
      const available = sortNodes(
        next.nodes.filter((node) => node.type !== "scene")
      );
      const nextSelected =
        available.find((node) => node.id === selectedId) ??
        available[0] ??
        null;
      autoRetriesRef.current = 0;
      setSaveError(null);
      setSelectedId(nextSelected?.id ?? null);
      setDraft(nextSelected ? draftOf(nextSelected) : null);
      updateSaveState("saved");
      toast.success("Outline.toast.reloaded");
    } catch (err) {
      log.error("outline reload failed", err);
      toast.error("Outline.toast.reloadFailed");
    }
  }

  async function handleBack() {
    const saved = await flushDraft();
    if (!saved) return;
    back();
  }

  async function selectNode(nodeId: string) {
    if (nodeId === selectedId) return;
    const saved = await flushDraft();
    if (!saved) return;
    const next = nodes.find((node) => node.id === nodeId);
    if (!next) return;
    autoRetriesRef.current = 0;
    setSaveError(null);
    setSelectedId(nodeId);
    setDraft(draftOf(next));
    updateSaveState("saved");
  }

  function openNodeDialog(next: NodeDialog) {
    setDialog(next);
    setNodeName("");
    setChapterParent(
      next?.kind === "chapter" && next.parentId ? next.parentId : NO_VOLUME
    );
  }

  async function createNode() {
    if (!root || !currentWorkId || !dialog || busy) return;
    const title = nodeName.trim();
    if (!title) return;

    const saved = await flushDraft();
    if (!saved) return;

    setBusy(true);
    try {
      if (dialog.kind === "volume") {
        const id = crypto.randomUUID();
        const next = await addNode(root, currentWorkId, {
          id,
          type: "volume",
          title,
          parentId: null,
        });
        setOutline(next);
        autoRetriesRef.current = 0;
        setSaveError(null);
        setSelectedId(id);
        setDraft(
          draftOf(next.nodes.find((node) => node.id === id) as OutlineNode)
        );
        updateSaveState("saved");
        toast.success("Outline.toast.volumeCreated");
      } else {
        const parentId = chapterParent === NO_VOLUME ? null : chapterParent;
        const result = await createChapterOutline(
          root,
          currentWorkId,
          title,
          parentId
        );
        setOutline(result.outline);
        autoRetriesRef.current = 0;
        setSaveError(null);
        setSelectedId(result.chapterId);
        setDraft(
          draftOf(
            result.outline.nodes.find(
              (node) => node.id === result.chapterId
            ) as OutlineNode
          )
        );
        updateSaveState("saved");
        toast.success("Outline.toast.chapterCreated");
      }
      setDialog(null);
    } catch (err) {
      log.error("outline node create failed", err);
      toast.error("Library.toast.failed");
    } finally {
      setBusy(false);
    }
  }

  async function moveOutlineNode(
    nodeId: string,
    parentId: string | null,
    targetIndex: number
  ): Promise<boolean> {
    if (!root || !currentWorkId) return false;
    const saved = await flushDraft();
    if (!saved) return false;
    try {
      const next = await moveNode(
        root,
        currentWorkId,
        nodeId,
        parentId,
        targetIndex
      );
      setOutline(next);
      updateSaveState("saved");
      return true;
    } catch (err) {
      log.error("outline node move failed", err);
      toast.error("Library.toast.failed");
      return false;
    }
  }

  async function handleMove(
    nodeId: string,
    parentId: string | null,
    targetIndex: number
  ): Promise<void> {
    await moveOutlineNode(nodeId, parentId, targetIndex);
  }

  const toggleVolumeCollapsed = useCallback(
    async (nodeId: string, collapsed: boolean) => {
      if (!root || !currentWorkId) return;
      try {
        setOutline(
          await saveOutlineNodeFields(root, currentWorkId, nodeId, {
            collapsed,
          })
        );
      } catch (err) {
        log.error("outline volume collapse failed", err);
        toast.error("Outline.toast.saveFailed", {
          description: errorMessage(err),
        });
      }
    },
    [root, currentWorkId, setOutline, toast]
  );

  async function moveSelected(direction: -1 | 1) {
    if (!selectedNode) return;
    const siblings = siblingsOf(selectedNode);
    const index = siblings.findIndex((node) => node.id === selectedNode.id);
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= siblings.length) return;
    const moved = await moveOutlineNode(
      selectedNode.id,
      selectedNode.parentId,
      targetIndex
    );
    if (moved) toast.success("Outline.toast.moved");
  }

  async function deleteSelected() {
    if (!root || !currentWorkId || !pendingDeleteNode || busy) return;
    const saved = await flushDraft();
    if (!saved) return;
    setBusy(true);
    try {
      const next = await deleteOutlineBranch(
        root,
        currentWorkId,
        pendingDeleteNode.id
      );
      setOutline(next);
      const remaining = next.nodes.filter(
        (node) => node.type === "volume" || node.type === "chapter"
      );
      const nextSelected =
        sortNodes(remaining).find((node) => node.id !== pendingDeleteNode.id) ??
        null;
      setSelectedId(nextSelected?.id ?? null);
      setDraft(nextSelected ? draftOf(nextSelected) : null);
      updateSaveState("saved");
      setPendingDeleteId(null);
      toast.success("Outline.toast.deleted");
    } catch (err) {
      log.error("outline node delete failed", err);
      toast.error("Outline.toast.deleteFailed");
    } finally {
      setBusy(false);
    }
  }

  async function openSelectedInEditor() {
    if (!currentWorkId || selectedNode?.type !== "chapter") return;
    const saved = await flushDraft();
    if (!saved) return;
    openChapter(currentWorkId, selectedNode.id);
    go("editor");
  }

  if (
    outlineLoadError &&
    outlineLoadError.root === root &&
    outlineLoadError.workId === currentWorkId
  ) {
    return (
      <div className="view-outline bg-background flex h-full min-h-0 flex-col">
        <DataErrorPanel
          titleKey="DataError.outlineTitle"
          descriptionKey="DataError.outlineDescription"
          file={outlineLoadError.file}
          backup={outlineLoadError.backup}
          onRetry={() => void reloadOutline().catch(() => undefined)}
          onBack={() => void handleBack()}
          backLabelKey="Outline.back"
        />
      </div>
    );
  }

  if (!work) return null;

  const siblings = selectedNode ? siblingsOf(selectedNode) : [];
  const selectedIndex = selectedNode
    ? siblings.findIndex((node) => node.id === selectedNode.id)
    : -1;
  const canMoveUp = selectedIndex > 0;
  const canMoveDown = selectedIndex >= 0 && selectedIndex < siblings.length - 1;
  const chapterCount = pendingDeleteNode
    ? pendingDeleteNode.type === "volume"
      ? chapters.filter((chapter) => chapter.parentId === pendingDeleteNode.id)
          .length
      : 1
    : 0;

  return (
    <div className="view-outline bg-background flex h-full min-h-0 flex-col">
      <header className="border-border/70 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Button
            size="icon"
            variant="ghost"
            className="size-8 shrink-0"
            aria-label={t("Outline.back")}
            title={t("Outline.back")}
            onClick={() => void handleBack()}
          >
            <ArrowLeft className="icon-md" />
          </Button>
          <div className="min-w-0">
            <div className="row-label">
              <ListTree className="icon-sm" />
              {t("Outline.eyebrow")}
            </div>
            <h1 className="mt-1 truncate text-lg font-semibold">
              {work.title}
            </h1>
          </div>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm">
              <Plus className="icon-md" />
              {t("Outline.action.add")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => openNodeDialog({ kind: "volume" })}
            >
              <BookOpen className="icon-sm" />
              {t("Outline.action.addVolume")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                openNodeDialog({
                  kind: "chapter",
                  parentId:
                    selectedNode?.type === "volume"
                      ? selectedNode.id
                      : (selectedNode?.parentId ?? null),
                })
              }
            >
              <FileText className="icon-sm" />
              {t("Outline.action.addChapter")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <main className="grid min-h-0 flex-1 grid-rows-[minmax(17rem,0.85fr)_minmax(0,1.15fr)] lg:grid-cols-[19rem_minmax(0,1fr)] lg:grid-rows-1">
        <aside className="border-border/70 flex min-h-0 flex-col border-b p-3 lg:border-r lg:border-b-0">
          <OutlineDesignerTree
            nodes={nodes}
            selectedId={selectedId}
            onSelect={(nodeId) => void selectNode(nodeId)}
            onMove={handleMove}
            onCreateVolume={() => openNodeDialog({ kind: "volume" })}
            onAddChapter={(parentId) =>
              openNodeDialog({ kind: "chapter", parentId })
            }
            onDelete={setPendingDeleteId}
            onToggleCollapse={(nodeId, collapsed) =>
              void toggleVolumeCollapsed(nodeId, collapsed)
            }
          />
        </aside>

        <section className="min-h-0">
          <OutlineNodeEditor
            node={selectedNode}
            draft={draft}
            parentTitle={parentTitle}
            saveState={saveState}
            errorDetail={saveError}
            canMoveUp={canMoveUp}
            canMoveDown={canMoveDown}
            onChange={updateDraft}
            onSave={() => void saveSelected({ manual: true })}
            onDiscard={discardDraft}
            onReload={() => void reloadSelected()}
            onDelete={() => {
              if (selectedNode) setPendingDeleteId(selectedNode.id);
            }}
            onMoveUp={() => void moveSelected(-1)}
            onMoveDown={() => void moveSelected(1)}
            onOpenEditor={() => void openSelectedInEditor()}
            onOpenLinks={() => {
              if (selectedNode?.type === "chapter") {
                setLinkChapterId(selectedNode.id);
              }
            }}
          />
        </section>
      </main>

      <ChapterLinkDialog
        open={linkChapter !== null}
        root={root}
        workId={currentWorkId}
        chapterId={linkChapter?.id ?? null}
        onOpenChange={(openState) => {
          if (!openState) setLinkChapterId(null);
        }}
      />

      <Dialog
        open={dialog !== null}
        onOpenChange={(openState) => {
          if (!openState && !busy) setDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {dialog?.kind === "volume"
                ? t("Outline.dialog.volumeTitle")
                : t("Outline.dialog.chapterTitle")}
            </DialogTitle>
            <DialogDescription>{t("Outline.empty.hint")}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="outline-new-name">
                {t("Outline.dialog.nameLabel")}
              </Label>
              <Input
                id="outline-new-name"
                autoFocus
                value={nodeName}
                placeholder={t("Outline.dialog.namePlaceholder")}
                onChange={(event) => setNodeName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    void createNode();
                  }
                }}
              />
            </div>

            {dialog?.kind === "chapter" ? (
              <div className="flex flex-col gap-2">
                <Label>{t("Outline.dialog.parentLabel")}</Label>
                <Select value={chapterParent} onValueChange={setChapterParent}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_VOLUME}>
                      {t("Outline.dialog.noVolume")}
                    </SelectItem>
                    {volumes.map((volume) => (
                      <SelectItem key={volume.id} value={volume.id}>
                        {volume.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setDialog(null)}
            >
              {t("Outline.dialog.cancel")}
            </Button>
            <Button
              disabled={busy || !nodeName.trim()}
              onClick={() => void createNode()}
            >
              <Plus className="icon-sm" />
              {t("Outline.dialog.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDeleteNode !== null}
        onOpenChange={(openState) => {
          if (!openState && !busy) setPendingDeleteId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDeleteNode?.type === "volume"
                ? t("Outline.delete.volumeTitle")
                : t("Outline.delete.chapterTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDeleteNode?.type === "volume"
                ? t("Outline.delete.volumeDesc").replace(
                    "{count}",
                    String(chapterCount)
                  )
                : t("Outline.delete.chapterDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t("Outline.dialog.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              className="bg-destructive hover:bg-destructive/90 text-white"
              onClick={(event) => {
                event.preventDefault();
                void deleteSelected();
              }}
            >
              {t("Outline.action.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
