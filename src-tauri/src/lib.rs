//! Codex Switcher - Multi-account manager for Codex CLI

pub mod api;
#[cfg(desktop)]
pub mod app_menu;
pub mod auth;
pub mod auto_warmup;
pub mod build_info;
pub mod capacity_export;
pub mod commands;
#[cfg(desktop)]
pub mod tray;
pub mod types;
mod usage_diagnostics;
pub mod web;
mod web_access;

use commands::{
    ack_close_behavior_prompt, add_account_from_file, cancel_codex_session_recovery, cancel_login,
    check_codex_processes, check_provider_sign_in, complete_close_behavior, complete_login,
    delete_account, export_accounts_full_encrypted_file, export_accounts_slim_text,
    get_account_reset_credits, get_account_usage_stats, get_active_account_info, get_api_credits,
    get_claude_prometheus, get_claude_seat_subscriptions, get_claude_seats, get_claude_usage,
    get_client_status, get_dock_display_mode, get_gemini_quota, get_masked_account_ids,
    get_provider_access, get_provider_status, get_smart_router_status, get_usage,
    get_use_next_plan, hide_tray_window, import_accounts_full_encrypted_file,
    import_accounts_slim_text, kill_codex_processes, launch_provider, list_accounts,
    open_codex_recovery_conversation, open_login_url, open_main_window,
    prepare_codex_session_recovery, quit_app, refresh_account_metadata, refresh_all_accounts_usage,
    rename_account, report_usage, report_use_next, resume_codex_session_recovery,
    save_provider_dates, set_auto_warmup_config, set_dock_display_mode, set_masked_account_ids,
    set_monitoring_setting, smart_router_route_set, smart_router_set_setting, start_login,
    switch_account, warmup_account, warmup_all_accounts,
};
use tauri::Emitter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            #[cfg(desktop)]
            {
                app_menu::setup(app.handle())?;
                tray::setup(app.handle())?;
                auto_warmup::spawn_scheduler(app.handle().clone());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    #[cfg(target_os = "macos")]
                    if commands::should_prompt_for_close_behavior() {
                        let payload = commands::window::next_close_behavior_prompt_payload();
                        let app_handle = tauri::Manager::app_handle(window);
                        commands::window::schedule_close_behavior_prompt_fallback(
                            app_handle.clone(),
                            payload.request_id,
                        );
                        let _ =
                            window.emit(commands::window::CLOSE_BEHAVIOR_REQUESTED_EVENT, payload);
                        return;
                    }
                    commands::hide_main_window(&tauri::Manager::app_handle(window));
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_display_settings,
            commands::set_tray_display_mode,
            commands::open_codex_app,
            commands::get_codex_reopen_info,
            commands::reopen_closed_codex_desktop,
            build_info::get_build_info,
            // Account management
            list_accounts,
            get_active_account_info,
            add_account_from_file,
            switch_account,
            delete_account,
            rename_account,
            export_accounts_slim_text,
            import_accounts_slim_text,
            export_accounts_full_encrypted_file,
            import_accounts_full_encrypted_file,
            // Masked accounts
            get_masked_account_ids,
            set_masked_account_ids,
            // OAuth
            start_login,
            complete_login,
            cancel_login,
            open_login_url,
            // Usage
            get_usage,
            get_claude_usage,
            get_claude_seats,
            get_claude_seat_subscriptions,
            commands::set_claude_seat_archived,
            commands::update_provider_plan,
            get_claude_prometheus,
            get_provider_access,
            get_provider_status,
            get_gemini_quota,
            set_monitoring_setting,
            get_api_credits,
            get_smart_router_status,
            smart_router_route_set,
            smart_router_set_setting,
            get_client_status,
            get_use_next_plan,
            check_provider_sign_in,
            save_provider_dates,
            launch_provider,
            get_account_usage_stats,
            get_account_reset_credits,
            refresh_account_metadata,
            refresh_all_accounts_usage,
            warmup_account,
            warmup_all_accounts,
            set_auto_warmup_config,
            // Process detection
            check_codex_processes,
            kill_codex_processes,
            prepare_codex_session_recovery,
            cancel_codex_session_recovery,
            resume_codex_session_recovery,
            open_codex_recovery_conversation,
            // Tray window
            hide_tray_window,
            open_main_window,
            quit_app,
            report_usage,
            report_use_next,
            get_dock_display_mode,
            set_dock_display_mode,
            complete_close_behavior,
            ack_close_behavior_prompt,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                commands::restore_main_window(_app);
            }
        });
}
