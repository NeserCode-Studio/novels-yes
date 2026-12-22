mod export_bridge;
mod font_bridge;
mod fs_bridge;
mod mcp;
mod zhuque_ai;

use tauri::{
    image::Image,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, Position, Size,
};

#[tauri::command]
fn open_devtools(app: tauri::AppHandle) -> Result<(), String> {
    app.get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?
        .open_devtools();
    Ok(())
}

/// 左键点击托盘图标：显隐主窗口。
///
/// 注意：最小化的窗口 `is_visible()` 仍返回 true，只看可见性会导致
/// 「最小化 → 点托盘 → 仍然最小化」的死循环。必须同时判断最小化状态：
/// - 可见且未最小化 → 隐藏（相当于收起到托盘）
/// - 不可见 或 已最小化 → 取消最小化 + 显示 + 聚焦
fn toggle_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    let is_visible = window.is_visible().unwrap_or(false);
    let is_minimized = window.is_minimized().unwrap_or(false);

    if is_visible && !is_minimized {
        let _ = window.hide();
    } else {
        // 先恢复再显示，否则窗口会停留在任务栏最小化态
        if is_minimized {
            let _ = window.unminimize();
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    if cfg!(target_os = "windows") {
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root("./app-data".into()),
        );
    }

    tauri::Builder::default()
        .setup(|app| {
            app.manage(mcp::McpManager::default());
            let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))
                .expect("Failed to load tray icon");

            TrayIconBuilder::new()
                .icon(icon)
                .tooltip("novels-yes")
                .on_tray_icon_event(|tray, event| {
                    let (rx, ry, rw, is_right) = match event {
                        TrayIconEvent::Click {
                            button,
                            button_state: MouseButtonState::Up,
                            rect,
                            ..
                        } => {
                            let (rx, ry) = match &rect.position {
                                Position::Physical(p) => (p.x as f64, p.y as f64),
                                Position::Logical(p) => (p.x, p.y),
                            };
                            let rw = match &rect.size {
                                Size::Physical(s) => s.width as f64,
                                Size::Logical(s) => s.width,
                            };
                            (rx, ry, rw, matches!(button, MouseButton::Right))
                        }
                        _ => return,
                    };

                    if is_right {
                        if let Some(window) = tray.app_handle().get_webview_window("main") {
                            let _ = window.emit(
                                "tray-popup",
                                serde_json::json!({
                                    "x": (rx + rw / 2.0) as i32,
                                    "y": ry as i32,
                                }),
                            );
                        }
                    } else {
                        toggle_main_window(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        /*
         * 只保留实际用到的插件：
         * - opener：关于页与 AI 设置里的外部链接，以及「在文件管理器中显示工作区」；
         * - dialog：导出保存 / 导入打开对话框（由 export_bridge 的 Rust 命令调用）；
         * - http：zhuque_ai 使用它的 reqwest 客户端发请求，不在 WebView 侧暴露。
         * shell 与 fs 已无任何使用方（导出 / 导入桥不再走 WebView 直写 / 直读）。
         */
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            open_devtools,
            font_bridge::system_fonts_list,
            fs_bridge::fs_read_text,
            fs_bridge::fs_write_text,
            fs_bridge::fs_read_dir,
            fs_bridge::fs_create_dir,
            fs_bridge::fs_remove,
            fs_bridge::fs_rename,
            fs_bridge::fs_exists,
            fs_bridge::fs_stat,
            fs_bridge::workspace_delete,
            fs_bridge::workspace_migrate,
            export_bridge::export_save_file,
            export_bridge::import_pick_file,
            mcp::runtime::mcp_start,
            mcp::runtime::mcp_stop,
            mcp::runtime::mcp_status,
            mcp::runtime::mcp_configure,
            mcp::runtime::mcp_bridge_respond,
            mcp::runtime::mcp_bridge_progress,
            mcp::runtime::mcp_bridge_cancel,
            mcp::runtime::mcp_notify_resources_changed,
            zhuque_ai::zhuque_ai_config_get,
            zhuque_ai::zhuque_ai_config_set,
            zhuque_ai::zhuque_ai_config_clear,
            zhuque_ai::zhuque_ai_detect,
        ])
        .run(context)
        .expect("error while running tauri application");
}
