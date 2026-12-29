mod secrets;
mod startup;
mod storage;
mod titlebar;
mod update;
mod tts;
mod verify;
#[cfg(windows)]
mod spell;
#[cfg(windows)]
mod webview_menu;

use std::sync::{
    Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Listener, Manager, Monitor, Position, RunEvent, Size, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    window::Color,
};

const TRAY_ID: &str = "main";
const SETTINGS_LABEL: &str = "settings";

struct AppState {
    data: storage::DataDir,
    /// Two saves of settings.json or window.json must not share the temp file at once. Taken on the window's own
    /// thread, so nothing slow may hold it.
    save_lock: Mutex<()>,
    /// One reader or writer of the chat logs at a time. Only taken off the window's thread, because a slow drive can
    /// hold it for a while. Quitting waits for it, 2 seconds at most, so nothing may keep it for longer than a moment.
    history_lock: Mutex<()>,
    /// Closing the window hides it in the tray (chats stay connected) instead of quitting.
    close_to_tray: AtomicBool,
    /// What the page was last told: false while the main window is in the tray or minimized.
    main_seen: AtomicBool,
    /// Last non-maximized outer bounds (so maximize doesn't overwrite them).
    normal_geom: Mutex<Option<storage::WindowGeom>>,
    /// Debounce window-layout writes while the user drags/resizes.
    geom_save_after: Mutex<Option<Instant>>,
    /// Set once the webview has flushed history, so ExitRequested can finish.
    allow_exit: AtomicBool,
    /// One shutdown flush and one 2s watchdog, even if close and exit both fire.
    exit_flush_started: AtomicBool,
    quit_question: QuitQuestion,
}

fn show_main_window(app: &AppHandle) {
    // Settings disables the main window. Focusing main anyway paints a window that ignores clicks.
    if let Some(settings) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = settings.unminimize();
        let _ = settings.show();
        let _ = settings.set_focus();
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        // Shown first: Windows doesn't take a new place for a maximized window while it's hidden.
        let _ = window.show();
        bring_on_screen(&window);
        let _ = window.set_focus();
        report_main_seen(&window);
    }
}

/// Whether the main window can be seen now, or None when that didn't change. In the tray it's hidden; minimized,
/// Windows still calls it visible.
fn seen_change(last: &AtomicBool, visible: bool, minimized: bool) -> Option<bool> {
    let seen = visible && !minimized;
    (last.swap(seen, Ordering::Relaxed) != seen).then_some(seen)
}

/// Tells the page when the main window goes out of sight (tray, minimized) and when it's back. The page can't notice
/// by itself: WebView2 keeps calling it visible. A window behind another one still counts as seen.
fn report_main_seen(window: &WebviewWindow) {
    let (Ok(visible), Ok(minimized)) = (window.is_visible(), window.is_minimized()) else {
        return;
    };
    if let Some(seen) = seen_change(&window.state::<AppState>().main_seen, visible, minimized) {
        let _ = window.emit("window-seen", seen);
    }
}

/// Runs blocking work (network, big files) on another thread. A command that isn't `async` runs on the window's own
/// thread, and the window and tray freeze until it returns.
pub(crate) async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|err| err.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    data_dir: String,
    portable: bool,
    token_store: String,
    platform: &'static str,
    /// True only when the process was started with ZOOCHATTR_VERIFY=1.
    verify: bool,
}

#[tauri::command]
fn app_info(app: tauri::AppHandle, state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        data_dir: storage::display_path(&state.data.path),
        portable: state.data.portable,
        token_store: secrets::store_name(),
        platform: std::env::consts::OS,
        verify: verify::enabled(),
    }
}

#[tauri::command]
fn settings_load(state: State<'_, AppState>) -> Result<Option<serde_json::Value>, storage::SettingsLoadError> {
    // A load can move the file aside, so it must never overlap a save.
    let _guard = state.save_lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    storage::load_settings(&state.data)
}

#[tauri::command]
fn settings_save(state: State<'_, AppState>, settings: serde_json::Value) -> Result<(), String> {
    let _guard = state.save_lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    storage::save_settings(&state.data, &settings)
}

async fn with_history<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&storage::DataDir) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    off_thread(move || {
        let state = app.state::<AppState>();
        let _guard = state.history_lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        work(&state.data)
    })
    .await?
}

#[tauri::command]
async fn chat_history_load(app: AppHandle, channel: String) -> Result<Option<serde_json::Value>, String> {
    with_history(app, move |data| storage::load_chat_history(data, &channel)).await
}

#[tauri::command]
async fn chat_history_save(app: AppHandle, channel: String, messages: serde_json::Value) -> Result<(), String> {
    with_history(app, move |data| storage::save_chat_history(data, &channel, &messages)).await
}

#[tauri::command]
async fn chat_history_append(app: AppHandle, channel: String, messages: serde_json::Value) -> Result<u64, String> {
    with_history(app, move |data| storage::append_chat_history(data, &channel, &messages)).await
}

#[tauri::command]
async fn chat_history_clear(app: AppHandle, channel: Option<String>) -> Result<(), String> {
    with_history(app, move |data| storage::clear_chat_history(data, channel.as_deref())).await
}

/// Drops saved lines older than 48 hours from every log, while the app runs.
#[tauri::command]
async fn chat_history_trim(app: AppHandle) -> Result<(), String> {
    off_thread(move || {
        let state = app.state::<AppState>();
        storage::trim_chat_history(&state.data, &state.history_lock)
    })
    .await?
}

#[tauri::command]
fn session_load() -> Result<Option<String>, String> {
    secrets::load()
}

#[tauri::command]
fn session_save(payload: String) -> Result<(), String> {
    secrets::save(&payload)
}

#[tauri::command]
fn session_clear() -> Result<(), String> {
    secrets::clear()
}

/// Main window only: the history server's read token. Settings can save it but never read it back.
#[tauri::command]
fn history_token_load() -> Result<Option<String>, String> {
    secrets::load_history_token()
}

/// An empty token forgets the saved one.
#[tauri::command]
fn history_token_save(token: String) -> Result<(), String> {
    secrets::save_history_token(&token)
}

/// Whether a read token is saved, without handing it to the page.
#[tauri::command]
fn history_token_saved() -> Result<bool, String> {
    secrets::load_history_token().map(|token| token.is_some())
}

/// Login name only — for the Settings popout. Never returns tokens.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthDisplay {
    login: String,
    user_id: String,
    remembered: bool,
}

#[tauri::command]
fn auth_display() -> Result<Option<AuthDisplay>, String> {
    let Some(raw) = secrets::load()? else {
        return Ok(None);
    };
    let value: serde_json::Value =
        serde_json::from_str(&raw).map_err(|err| format!("Couldn't read saved login: {err}"))?;
    let login = value
        .get("login")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let user_id = value
        .get("userId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if login.is_empty() {
        return Ok(None);
    }
    Ok(Some(AuthDisplay {
        login,
        user_id,
        remembered: true,
    }))
}

#[tauri::command]
fn set_close_to_tray(state: State<'_, AppState>, enabled: bool) {
    state.close_to_tray.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
fn set_tray_status(app: AppHandle, mentions: u32) {
    let tooltip = match mentions {
        0 => "ZooChattr".to_string(),
        1 => "ZooChattr · 1 mention".to_string(),
        n => format!("ZooChattr · {n} mentions"),
    };
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    // Tear down Settings first so a dead/disabled popout can't keep the process alive.
    force_close_settings(&app);
    app.exit(0);
}

#[tauri::command]
fn finish_exit(app: AppHandle, state: State<'_, AppState>) {
    state.allow_exit.store(true, Ordering::Relaxed);
    app.exit(0);
}

fn request_history_flush(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    if state.allow_exit.load(Ordering::Relaxed) {
        return false;
    }
    if state.exit_flush_started.swap(true, Ordering::Relaxed) {
        return true;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit("flush-history", ());
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2));
        let state = app.state::<AppState>();
        state.allow_exit.store(true, Ordering::Relaxed);
        app.exit(0);
    });
    true
}

#[tauri::command]
fn get_launch_at_login() -> Result<bool, String> {
    startup::get_launch_at_login()
}

#[tauri::command]
fn set_launch_at_login(enabled: bool) -> Result<(), String> {
    // Verify mode must not create or delete the owner's Startup\ZooChattr.lnk.
    if !verify::startup_shortcut_mutable() {
        return Ok(());
    }
    startup::set_launch_at_login(enabled)
}

#[tauri::command]
async fn check_for_update() -> Result<Option<update::UpdateInfo>, String> {
    if !verify::updates_allowed() {
        return Ok(None);
    }
    off_thread(update::check_for_update).await?
}

/// Downloads the portable zip, swaps only the exe (ZooChattr-data stays), then restarts.
/// Only a ZooChattr-portable zip from this repo's GitHub releases whose SHA-256 matches its published fingerprint.
#[tauri::command]
async fn apply_update(app: AppHandle, download_url: String) -> Result<(), String> {
    if update::trusted_release_zip(&download_url).is_none() {
        return Err(update::SAFETY_CHECK_FAILED.to_string());
    }
    off_thread(move || update::apply_update(&download_url)).await??;
    // Helper script waits for this process to exit, then launches the new exe.
    app.exit(0);
    Ok(())
}

/// Which of `words` Windows' own spell checker spells that way (Check only; see spell.rs).
#[cfg(windows)]
#[tauri::command]
async fn spell_check(
    spell: State<'_, spell::WindowsSpell>,
    language: String,
    words: Vec<String>,
) -> Result<Vec<bool>, String> {
    let spell = spell.inner().clone();
    off_thread(move || spell.check(&language, words)).await?
}

/// Windows' suggestions for one misspelled word, best first (Suggest only; see spell.rs).
#[cfg(windows)]
#[tauri::command]
async fn spell_suggest(
    spell: State<'_, spell::WindowsSpell>,
    language: String,
    word: String,
) -> Result<Vec<String>, String> {
    let spell = spell.inner().clone();
    off_thread(move || spell.suggest(&language, word)).await?
}

/// Other systems have no Windows spell checker; the page falls back to its own dictionary.
#[cfg(not(windows))]
#[tauri::command]
fn spell_check(language: String, words: Vec<String>) -> Result<Vec<bool>, String> {
    let _ = (language, words);
    Err("Windows spell checking is only on Windows".into())
}

#[cfg(not(windows))]
#[tauri::command]
fn spell_suggest(language: String, word: String) -> Result<Vec<String>, String> {
    let _ = (language, word);
    Err("Windows spell checking is only on Windows".into())
}

/// How long the page has to show the question. A busy page takes a moment; a frozen one never does.
const QUIT_ANSWER_LIMIT: Duration = Duration::from_secs(4);

/// The tray's Quit asks in the page. A page that hangs can't ask, and Quit would do nothing.
#[derive(Default)]
struct QuitQuestion {
    asked: AtomicU64,
    answered: AtomicU64,
}

impl QuitQuestion {
    fn ask(&self) -> u64 {
        self.asked.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// The page shows the question.
    fn shown(&self) {
        self.answered.store(self.asked.load(Ordering::Relaxed), Ordering::Relaxed);
    }

    fn is_shown(&self, question: u64) -> bool {
        self.answered.load(Ordering::Relaxed) >= question
    }
}

fn request_quit_confirm(app: &AppHandle) {
    // Settings disables main; a dead white Settings webview would swallow Quit forever.
    force_close_settings(app);
    show_main_window(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_enabled(true);
        let _ = window.emit("quit-requested", ());
    }
    let question = app.state::<AppState>().quit_question.ask();
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_ANSWER_LIMIT);
        // You chose Quit, and the page can't ask if you're sure. Exiting still gives it 2 seconds to save the chat.
        if !app.state::<AppState>().quit_question.is_shown(question) {
            app.exit(0);
        }
    });
}

fn release_main_after_settings(app: &AppHandle) {
    // Skip while a Settings window still exists (destroy-and-recreate race).
    if app.get_webview_window(SETTINGS_LABEL).is_some() {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_enabled(true);
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
        report_main_seen(&main);
    }
}

/// Destroy Settings (even if its webview is dead) and re-enable main when it's gone.
fn force_close_settings(app: &AppHandle) {
    if let Some(settings) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = settings.destroy();
    }
    release_main_after_settings(app);
}

/// Opens Settings as its own window and disables the main window until it closes.
/// Always creates a fresh webview — re-showing a stuck overnight page stays blank.
fn open_settings_window(app: &AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(SETTINGS_LABEL) {
        // Don't release main here — a replacement window is about to take over.
        let _ = existing.destroy();
    }

    let main = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window isn't open.".to_string())?;

    let state = app.state::<AppState>();
    // Plain index.html + hash: query strings have blanked WebView2 asset loads on Windows.
    // The UI also detects the `settings` window label.
    let mut builder = WebviewWindowBuilder::new(
        app,
        SETTINGS_LABEL,
        WebviewUrl::App("index.html#settings".into()),
    )
        .title("ZooChattr Settings")
        .inner_size(520.0, 740.0)
        .min_inner_size(400.0, 480.0)
        .resizable(true)
        .maximizable(false)
        // No forced theme: Tauri passes Windows' light/dark to the page, which the Auto theme follows.
        .theme(None)
        .background_color(Color(0x09, 0x0d, 0x0a, 0xff))
        .center();
    if state.data.portable {
        builder = builder.data_directory(state.data.path.join("webview-settings"));
    }
    // No .parent(): owned child webviews have shown up blank/frozen on Windows.

    let _ = main.set_enabled(false);
    let settings = match builder.build() {
        Ok(window) => window,
        Err(err) => {
            let _ = main.set_enabled(true);
            return Err(format!("Couldn't open Settings: {err}"));
        }
    };
    #[cfg(windows)]
    webview_menu::tame_webview_menu(&settings);

    let app_handle = app.clone();
    settings.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Destroyed | WindowEvent::CloseRequested { .. }
        ) {
            release_main_after_settings(&app_handle);
        }
    });

    Ok(())
}

/// Tray "Settings…": Settings is a panel inside the main window now, so bring the main window back
/// (it may be hidden in the tray) and ask it to open the panel.
fn request_settings_panel(app: &AppHandle) {
    show_main_window(app);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("open-settings", ());
    }
}

/// Tray "Check for updates…" — toast-only path on the main webview. Does not open
/// Settings, show/focus/disable the main window, or start a download.
fn request_update_check(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("tray-update-check", ());
    }
}

/// Async so Windows doesn't deadlock creating a WebviewWindow from a sync command.
#[tauri::command]
async fn open_settings_window_cmd(app: AppHandle) -> Result<(), String> {
    open_settings_window(&app)
}

fn apply_saved_geom(window: &WebviewWindow, geom: &storage::WindowGeom) {
    // The place first: on a monitor with other scaling the window changes its size when it arrives there.
    let _ = window.set_position(Position::Physical(tauri::PhysicalPosition { x: geom.x, y: geom.y }));
    // The saved size includes the frame, but set_size leaves it out: the window grew by the frame at every start.
    let (frame_width, frame_height) = match (window.outer_size(), window.inner_size()) {
        (Ok(outer), Ok(inner)) => (outer.width.saturating_sub(inner.width), outer.height.saturating_sub(inner.height)),
        _ => (0, 0),
    };
    let _ = window.set_size(Size::Physical(tauri::PhysicalSize {
        width: geom.width.max(360).saturating_sub(frame_width),
        height: geom.height.max(420).saturating_sub(frame_height),
    }));
    if geom.maximized {
        let _ = window.maximize();
    }
}

/// Where a window goes when its monitor is no longer there; see `WindowGeom::brought_on_screen`. `None`: it can stay.
fn brought_on_screen(app: &AppHandle, geom: &storage::WindowGeom) -> Option<storage::WindowGeom> {
    let screen = |monitor: &Monitor| {
        let area = monitor.work_area();
        storage::Screen {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
            scale: monitor.scale_factor(),
        }
    };
    let screens: Vec<_> = app.available_monitors().ok()?.iter().map(screen).collect();
    geom.brought_on_screen(&screens, screen(&app.primary_monitor().ok()??))
}

/// A monitor can go away while the window sits in the tray, and then the window would come back out of sight.
fn bring_on_screen(window: &WebviewWindow) {
    let app = window.app_handle();
    let (Ok(at), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return;
    };
    let now = storage::WindowGeom { x: at.x, y: at.y, width: size.width, height: size.height, maximized: false };
    if brought_on_screen(app, &now).is_none() {
        return;
    }
    // For a maximized window this is the place it goes back to, which can be on a monitor that is still there.
    if let Some(geom) = capture_window_geom(window, &app.state::<AppState>()) {
        apply_saved_geom(window, &brought_on_screen(app, &geom).unwrap_or(geom));
    }
}

/// What to save for a window that is now at `now`. `normal` is its last place while it was neither maximized nor minimized.
/// It's locked only in here, where the window can't be asked anything: its thread answers, and that thread waits for
/// this lock when the window closes.
fn geom_to_save(
    now: storage::WindowGeom,
    minimized: bool,
    normal: &Mutex<Option<storage::WindowGeom>>,
) -> Option<storage::WindowGeom> {
    // Minimized, Windows reports a tiny size far away, and never says that it was maximized.
    if minimized {
        return None;
    }
    let mut normal = normal.lock().unwrap_or_else(|p| p.into_inner());
    if now.maximized {
        let place = normal.clone().unwrap_or_else(|| now.clone());
        return Some(storage::WindowGeom { maximized: true, ..place });
    }
    *normal = Some(now.clone());
    Some(now)
}

fn capture_window_geom(window: &WebviewWindow, state: &AppState) -> Option<storage::WindowGeom> {
    let (at, size) = (window.outer_position().ok()?, window.outer_size().ok()?);
    let now = storage::WindowGeom {
        x: at.x,
        y: at.y,
        width: size.width,
        height: size.height,
        maximized: window.is_maximized().ok()?,
    };
    geom_to_save(now, window.is_minimized().ok()?, &state.normal_geom)
}

fn persist_window_geom(window: &WebviewWindow, state: &AppState) {
    let Some(geom) = capture_window_geom(window, state) else {
        return;
    };
    let _guard = state.save_lock.lock().unwrap_or_else(|p| p.into_inner());
    let _ = storage::save_window_geom(&state.data, &geom);
}

fn schedule_window_geom_save(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    {
        let state = app.state::<AppState>();
        *state.geom_save_after.lock().unwrap_or_else(|p| p.into_inner()) =
            Some(Instant::now() + Duration::from_millis(400));
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(450));
        let state = app.state::<AppState>();
        let due = {
            let guard = state.geom_save_after.lock().unwrap_or_else(|p| p.into_inner());
            match *guard {
                Some(at) if Instant::now() >= at => true,
                _ => false,
            }
        };
        if !due {
            return;
        }
        if let Some(window) = app.get_webview_window(&label) {
            persist_window_geom(&window, &state);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    // A second launch just brings the running copy (maybe hidden in the tray) forward. This plugin must
    // be registered first. On Linux it needs a `unix:` session D-Bus address and panics on anything else.
    let unix_bus = std::env::var("DBUS_SESSION_BUS_ADDRESS").is_ok_and(|address| address.starts_with("unix:"));
    // Verify mode must not take the production single-instance key. On Windows that key is the
    // bundle id (`com.geckoofshadow.zoochattr-sim`); this plugin cannot rename it, so the plugin
    // stays off and a verify process never focuses the owner's window. On Linux the plugin can
    // use a different D-Bus name, so a second verify launch focuses the verify window only.
    if verify::enabled() {
        #[cfg(target_os = "linux")]
        if unix_bus {
            builder = builder.plugin(
                tauri_plugin_single_instance::Builder::new()
                    .dbus_id(verify::VERIFY_DBUS_ID)
                    .callback(|app, _args, _cwd| show_main_window(app))
                    .build(),
            );
        }
    } else {
        let single_instance = cfg!(not(target_os = "linux")) || unix_bus;
        if single_instance {
            builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)));
        }
    }
    builder
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            update::forget_old_exe_later();
            let data = storage::resolve_data_dir(app.handle());
            let saved_geom =
                storage::load_window_geom(&data).map(|geom| brought_on_screen(app.handle(), &geom).unwrap_or(geom));
            let webview_dir = data.portable.then(|| data.path.join("webview"));
            if verify::enabled() {
                let _ = std::fs::write(data.path.join("verify-guard.txt"), verify::guard_note());
            }
            app.manage(AppState {
                data,
                save_lock: Mutex::new(()),
                history_lock: Mutex::new(()),
                close_to_tray: AtomicBool::new(true),
                main_seen: AtomicBool::new(true),
                normal_geom: Mutex::new(saved_geom.clone().map(|mut g| {
                    g.maximized = false;
                    g
                })),
                geom_save_after: Mutex::new(None),
                allow_exit: AtomicBool::new(false),
                exit_flush_started: AtomicBool::new(false),
                quit_question: QuitQuestion::default(),
            });
            let handle = app.handle().clone();
            app.listen_any("quit-asked", move |_| handle.state::<AppState>().quit_question.shown());
            #[cfg(windows)]
            app.manage(spell::WindowsSpell::start());

            let window_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .cloned()
                .ok_or("tauri.conf.json is missing the main window")?;
            let mut builder = WebviewWindowBuilder::from_config(app.handle(), &window_config)?;
            if let Some(dir) = webview_dir {
                // Keeps the webview cache inside the portable folder instead of %LOCALAPPDATA%.
                builder = builder.data_directory(dir);
            }
            let window = builder.build()?;
            if verify::enabled() {
                let _ = window.set_title(verify::WINDOW_TITLE);
            }
            #[cfg(windows)]
            webview_menu::tame_webview_menu(&window);
            if let Some(geom) = &saved_geom {
                apply_saved_geom(&window, geom);
            }
            // A shortcut can start it minimized.
            report_main_seen(&window);

            let show = MenuItem::with_id(app, "show", "Show ZooChattr", true, None::<&str>)?;
            let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
            let update = MenuItem::with_id(app, "update", "Check for updates…", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Quit ZooChattr", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &settings, &update, &sep, &quit])?;
            let mut tray = TrayIconBuilder::with_id(TRAY_ID)
                .tooltip("ZooChattr")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "settings" => request_settings_panel(app),
                    "update" => request_update_check(app),
                    "quit" => request_quit_confirm(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == SETTINGS_LABEL {
                if matches!(event, WindowEvent::Destroyed) {
                    release_main_after_settings(window.app_handle());
                }
                return;
            }
            if window.label() != "main" {
                return;
            }
            let Some(webview) = window.app_handle().get_webview_window(window.label()) else {
                return;
            };
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let state = window.app_handle().state::<AppState>();
                    persist_window_geom(&webview, &state);
                    if state.close_to_tray.load(Ordering::Relaxed) {
                        api.prevent_close();
                        let _ = webview.hide();
                    } else {
                        api.prevent_close();
                        request_history_flush(window.app_handle());
                    }
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    if matches!(event, WindowEvent::Resized(_)) {
                        titlebar::resized(&webview);
                    }
                    schedule_window_geom_save(&webview);
                }
                WindowEvent::Destroyed => {
                    let state = window.app_handle().state::<AppState>();
                    persist_window_geom(&webview, &state);
                }
                _ => {}
            }
            // Hidden just above, or minimized or restored: Windows reports those two only as a new size.
            report_main_seen(&webview);
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            settings_load,
            settings_save,
            chat_history_load,
            chat_history_save,
            chat_history_append,
            chat_history_clear,
            chat_history_trim,
            session_load,
            session_save,
            session_clear,
            history_token_load,
            history_token_save,
            history_token_saved,
            auth_display,
            set_close_to_tray,
            set_tray_status,
            quit_app,
            finish_exit,
            get_launch_at_login,
            set_launch_at_login,
            check_for_update,
            apply_update,
            open_settings_window_cmd,
            spell_check,
            spell_suggest,
            titlebar::maximize_button,
            tts::tts_key_saved,
            tts::tts_key_check,
            tts::tts_key_clear,
            tts::tts_speak
        ])
        .build(tauri::generate_context!())
        .expect("error while running ZooChattr")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                let state = app.state::<AppState>();
                if state.allow_exit.load(Ordering::Relaxed) {
                    return;
                }
                api.prevent_exit();
                request_history_flush(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quit_goes_ahead_only_when_the_page_did_not_ask() {
        let quit = QuitQuestion::default();
        let first = quit.ask();
        assert!(!quit.is_shown(first));
        quit.shown();
        assert!(quit.is_shown(first));
        // Quit chosen again while the question is open: the page has to answer that one too.
        let second = quit.ask();
        assert!(quit.is_shown(first));
        assert!(!quit.is_shown(second));
        quit.shown();
        assert!(quit.is_shown(second));
    }

    #[test]
    fn a_minimized_window_keeps_its_saved_place() {
        let place = |x, width, maximized| storage::WindowGeom { x, y: 60, width, height: 700, maximized };
        let normal = Mutex::new(None);
        assert_eq!(geom_to_save(place(50, 900, false), false, &normal), Some(place(50, 900, false)));
        // Maximized it goes back to the same place.
        assert_eq!(geom_to_save(place(-8, 1936, true), false, &normal), Some(place(50, 900, true)));
        // Minimized, Windows calls it neither maximized nor in its place. Nothing is saved, so the lines above stay.
        assert_eq!(geom_to_save(place(-32000, 160, false), true, &normal), None);
        assert_eq!(*normal.lock().unwrap(), Some(place(50, 900, false)));
        assert_eq!(geom_to_save(place(-8, 1936, true), false, &normal), Some(place(50, 900, true)));
    }

    #[test]
    fn the_page_is_told_only_when_the_window_goes_away_or_comes_back() {
        let last = AtomicBool::new(true);
        // Moved, resized or behind another window: still seen.
        assert_eq!(seen_change(&last, true, false), None);
        // Closed to the tray, then opened from it.
        assert_eq!(seen_change(&last, false, false), Some(false));
        assert_eq!(seen_change(&last, false, false), None);
        assert_eq!(seen_change(&last, true, false), Some(true));
        // Minimized (Windows still calls it visible), closed to the tray from the taskbar, then opened again.
        assert_eq!(seen_change(&last, true, true), Some(false));
        assert_eq!(seen_change(&last, false, true), None);
        assert_eq!(seen_change(&last, true, false), Some(true));
        assert_eq!(seen_change(&last, true, false), None);
    }
}
