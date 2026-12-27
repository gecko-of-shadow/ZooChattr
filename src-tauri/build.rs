fn main() {
    // Gate every #[tauri::command] behind allow-*/deny-* so capabilities can
    // fence Settings away from session_load and apply_update.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "app_info",
                "settings_load",
                "settings_save",
                "chat_history_load",
                "chat_history_save",
                "chat_history_append",
                "chat_history_clear",
                "chat_history_trim",
                "session_load",
                "session_save",
                "session_clear",
                "history_token_load",
                "history_token_save",
                "history_token_saved",
                "auth_display",
                "set_close_to_tray",
                "set_tray_status",
                "quit_app",
                "finish_exit",
                "get_launch_at_login",
                "set_launch_at_login",
                "check_for_update",
                "apply_update",
                "open_settings_window_cmd",
                "spell_check",
                "spell_suggest",
                "maximize_button",
                "tts_key_saved",
                "tts_key_check",
                "tts_key_clear",
                "tts_speak",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}
