use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

mod commands;
mod db;
pub mod local_ai;
pub mod usb;

const SETTINGS_MENU_ID: &str = "settings";
const SETTINGS_WINDOW_LABEL: &str = "settings";

/// Show the Settings window, creating it the first time. It loads the same
/// frontend bundle, which renders the settings view for this window label.
fn open_settings_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        let _ = window.set_focus();
        return;
    }
    let result = WebviewWindowBuilder::new(
        app,
        SETTINGS_WINDOW_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .title("Settings")
    .inner_size(760.0, 560.0)
    .resizable(false)
    .build();
    if let Err(e) = result {
        eprintln!("Failed to open Settings window: {e}");
    }
}

/// Open the system print panel for the calling window. Its PDF menu is how
/// a meeting is exported as PDF.
#[tauri::command]
fn print_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            print_window,
            commands::compute_md5,
            commands::save_recording,
            commands::get_app_data_dir,
            commands::convert_hda_to_mp3,
            commands::usb_connect_and_scan,
            commands::usb_get_file,
            commands::usb_get_status,
            commands::usb_set_time,
            commands::usb_set_switch,
            commands::usb_set_recording_quality,
            commands::usb_bluetooth_scan,
            commands::usb_bluetooth_stop_scan,
            commands::usb_bluetooth_connect,
            commands::usb_bluetooth_disconnect,
            commands::usb_bluetooth_clear_paired,
            commands::usb_factory_reset,
            commands::usb_download_and_save,
            commands::usb_delete_file,
            commands::check_usb_device,
            local_ai::transcribe_local,
            local_ai::detect_speakers_local,
            local_ai::summarize_with_claude_cli,
        ])
        .setup(|app| {
            // Ensure app data directory exists
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to get app data dir");
            std::fs::create_dir_all(&app_data_dir).ok();
            std::fs::create_dir_all(app_data_dir.join("recordings")).ok();
            std::fs::create_dir_all(app_data_dir.join("transcripts")).ok();

            // App menu: add "Settings…" (Command-comma), which opens its own window
            let handle = app.handle();
            let settings_item =
                MenuItem::with_id(handle, SETTINGS_MENU_ID, "Settings…", true, Some("CmdOrCtrl+,"))?;
            let menu = Menu::default(handle)?;
            if let Some(app_menu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
                app_menu.insert(&PredefinedMenuItem::separator(handle)?, 1)?;
                app_menu.insert(&settings_item, 2)?;
            }
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| {
                if event.id() == SETTINGS_MENU_ID {
                    open_settings_window(app);
                }
            });

            // Start USB device presence watcher
            commands::start_usb_watcher(app.handle().clone());

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
