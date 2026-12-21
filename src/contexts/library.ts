/**
 * LibraryContext：作品列表与当前作品 id。
 *
 * 操作全部委托给 services/workspace，这里只维护 React 侧状态。
 */

import { createContext, useContext } from "react";
import type { Work, Workspace } from "@/shared/schema";
import type { DataFailureInfo } from "@/services/data-integrity";

export interface LibraryLoadError extends DataFailureInfo {
  /** 出错时正在装载的工作区根。 */
  root: string;
}

export interface LibraryContextValue {
  /** 工作区清单（作品顺序 + 归档）。 */
  workspace: Workspace | null;
  /** 已完成装载的工作区根；用于区分旧快照与切换中的状态。 */
  loadedRoot: string | null;
  /** 最近一次装载或刷新失败的详情；成功后清空。 */
  loadError: LibraryLoadError | null;
  /** 当前作品 id。 */
  currentWorkId: string | null;
  /** 所有作品元数据（含归档）。 */
  works: Record<string, Work>;
  setWorkspace: (ws: Workspace) => void;
  setWorks: (works: Record<string, Work>) => void;
  setCurrentWorkId: (id: string | null) => void;
  /** 从磁盘重新装载清单与作品元数据。 */
  refresh: () => Promise<void>;
  /** 设置工作区别名（留空即清除）。 */
  setWorkspaceAlias: (alias: string) => Promise<void>;
  /** 新建作品并设为当前作品。 */
  create: (
    title: string,
    type: string,
    synopsis?: string,
    autoParagraph?: boolean
  ) => Promise<Work | null>;
  /** 更新作品信息与导入偏好。 */
  updateWork: (
    workId: string,
    changes: Partial<
      Pick<Work, "title" | "type" | "synopsis" | "autoParagraph">
    >
  ) => Promise<Work | null>;
  /** 归档作品。 */
  archive: (workId: string) => Promise<void>;
  /** 恢复已归档作品。 */
  unarchive: (workId: string) => Promise<void>;
  /** 删除作品：整部目录移入回收站，清单同步摘除。 */
  remove: (workId: string) => Promise<void>;
}

export const LibraryContext = createContext<LibraryContextValue>({
  workspace: null,
  loadedRoot: null,
  loadError: null,
  currentWorkId: null,
  works: {},
  setWorkspace: () => {},
  setWorks: () => {},
  setCurrentWorkId: () => {},
  refresh: async () => {},
  setWorkspaceAlias: async () => {},
  create: async () => null,
  updateWork: async () => null,
  archive: async () => {},
  unarchive: async () => {},
  remove: async () => {},
});

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error("useLibrary must be used within LibraryProvider");
  return ctx;
}
