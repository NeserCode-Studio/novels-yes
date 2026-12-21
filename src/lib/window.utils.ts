import {
  getAllWindows,
  getCurrentWindow,
  Window,
} from "@tauri-apps/api/window";
import { flushPendingWork } from "@/application/editor-session";
import { createLogger } from "@/lib/logger";

const log = createLogger("Window");

/** 统一的窗口查询，失败时记日志并返回空数组 */
async function safeGetAllWindows(): Promise<Window[]> {
  try {
    return await getAllWindows();
  } catch (reason) {
    log.error("getAllWindows failed", reason);
    return [];
  }
}

/**
 * 绑定到指定 label 的窗口实例。
 *
 * 构造时发起预取，但那是异步的 —— 在 promise resolve 之前调用 renderFocus
 * 时 $bound 仍是 undefined，因此 resolveTarget() 会主动重查一次，
 * 避免错误地 fallback 到当前窗口。
 */
export class WindowUtils {
  private readonly $current: Window;
  private readonly $label: string;
  /** 构造期预取的结果；未 resolve 时为 undefined */
  private $bound: Window | undefined;
  /** 预取的 promise，保证并发调用只发一次查询 */
  private $pending: Promise<void> | undefined;

  constructor(label: string) {
    this.$current = getCurrentWindow();
    this.$label = label;
    void this.prefetch();
  }

  /** 幂等预取：并发调用共享同一个 in-flight promise */
  private prefetch(): Promise<void> {
    if (!this.$pending) {
      this.$pending = WindowUtils.getWindowByLabel(this.$label).then((window) => {
        this.$bound = window;
        log.debug("bound window", this.$label, window ? "found" : "not found");
      });
    }
    return this.$pending;
  }

  /**
   * 解析目标窗口。
   *
   * 构造期预取是异步的，若在 resolve 之前调用 renderFocus，$bound 仍是
   * undefined —— 此处等待同一个 promise，绝不重复发起查询，也绝不静默
   * fallback 到可能错误的窗口。
   */
  private async resolveTarget(): Promise<Window> {
    if (this.$bound) return this.$bound;
    await this.prefetch();
    if (this.$bound) return this.$bound;

    log.warn("bound window not found, fallback to current", this.$label);
    return this.$current;
  }

  /** 取消最小化 → 显示 → 聚焦 */
  async renderFocus(): Promise<void> {
    const target = await this.resolveTarget();
    await WindowUtils.restoreAndFocus(target);
  }

  /**
   * 取消最小化 → 显示 → 聚焦。
   *
   * 注意：最小化的窗口 is_visible() 仍返回 true，直接 show() 不会让它回到屏幕，
   * 必须先 unminimize()。
   */
  static async restoreAndFocus(window: Window): Promise<void> {
    const minimized = await window.isMinimized().catch(() => false);
    if (minimized) {
      log.debug("unminimize before show", window.label);
      await window.unminimize();
    }
    await window.show();
    await window.setFocus();
    log.debug("restored & focused", window.label);
  }

  static async getWindowByLabel(label: string): Promise<Window | undefined> {
    const windows = await safeGetAllWindows();
    return windows.find((w) => w.label === label);
  }

  /** 按 label 恢复并置前窗口；窗口不存在时静默返回 */
  static async showAndFocus(label: string): Promise<void> {
    const window = await WindowUtils.getWindowByLabel(label);
    if (!window) {
      log.warn("showAndFocus: window not found", label);
      return;
    }
    await WindowUtils.restoreAndFocus(window);
  }

  static async windowsQuit(): Promise<void> {
    const windows = await safeGetAllWindows();
    log.info("windowsQuit", `${windows.length} window(s)`);
    const main = windows.find((window) => window.label === "main");
    if (main) {
      /*
       * 只发起主窗口关闭：保存冲刷与其余窗口的关闭由主窗口的关闭守卫统一处理，
       * 冲刷失败时托盘等窗口仍保留，用户可继续处理未保存内容。
       */
      await main.close().catch((err) => {
        log.warn("main window close failed", err);
      });
      return;
    }
    await Promise.all(
      windows.map((window) =>
        window.close().catch((err) => {
          log.warn("window close failed", window.label, err);
        })
      )
    );
  }
}

export interface CloseFlushGuardOptions {
  onFlushFailed?: (error: unknown) => void;
}

let closeGuardInstall: Promise<() => void> | null = null;

/**
 * 拦截主窗口关闭请求：先把编辑器与页面草稿冲刷落盘，再放行关闭。
 *
 * Tauri 在存在 JS 监听时会把 CloseRequested 交给前端处理；阻止默认关闭后
 * 由这里决定何时真正关窗。冲刷失败则取消本次关闭，避免用户以为退出成功
 * 却丢掉防抖窗口里的正文。
 *
 * 守卫在应用生命周期内只安装一次：重复安装会让一次关闭触发多轮拦截，
 * StrictMode 的双执行也会放大这个问题。
 */
export function installCloseFlushGuard(
  options: CloseFlushGuardOptions = {}
): Promise<() => void> {
  if (closeGuardInstall) return closeGuardInstall;
  closeGuardInstall = (async () => {
    const current = getCurrentWindow();
    let flushing = false;

    const unlisten = await current.onCloseRequested(async (event) => {
      event.preventDefault();
      if (flushing) return;
      flushing = true;
      let failed = false;
      try {
        await flushPendingWork();
      } catch (err) {
        failed = true;
        log.error("flush before close failed", err);
        options.onFlushFailed?.(err);
      } finally {
        flushing = false;
      }
      if (failed) return;
      try {
        const windows = await safeGetAllWindows();
        await Promise.all(
          windows
            .filter((window) => window.label !== current.label)
            .map((window) =>
              window.close().catch((err) => {
                log.warn("close other window failed", window.label, err);
              })
            )
        );
      } catch (err) {
        log.warn("close other windows failed", err);
      }
      await current.destroy().catch((err) => {
        log.error("window destroy failed", err);
      });
    });

    return () => {
      void unlisten();
    };
  })();
  return closeGuardInstall;
}
