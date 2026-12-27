use std::{
    collections::{HashMap, VecDeque},
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};

use tauri::{AppHandle, Manager};

const PORTABLE_DIR: &str = "ZooChattr-data";
const SETTINGS_FILE: &str = "settings.json";

pub struct DataDir {
    pub path: PathBuf,
    /// True when data lives next to the executable (portable mode).
    pub portable: bool,
}

/// Portable first: `<exe folder>/ZooChattr-data`. Falls back to the per-user app data folder
/// when the exe sits somewhere read-only (e.g. Program Files).
pub fn resolve_data_dir(app: &AppHandle) -> DataDir {
    if let Some(dir) = std::env::var_os("ZOOCHATTR_DATA_DIR") {
        let path = PathBuf::from(dir);
        if ensure_writable(&path) {
            return DataDir { path, portable: true };
        }
    }

    let beside_exe = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(PORTABLE_DIR)));
    if let Some(path) = beside_exe {
        if ensure_writable(&path) {
            return DataDir { path, portable: true };
        }
    }

    let path = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("ZooChattr"));
    let _ = fs::create_dir_all(&path);
    DataDir {
        path,
        portable: false,
    }
}

fn ensure_writable(path: &Path) -> bool {
    if fs::create_dir_all(path).is_err() {
        return false;
    }
    let probe = path.join(".write-test");
    let ok = fs::write(&probe, b"ok").is_ok();
    let _ = fs::remove_file(&probe);
    ok
}

/// Paths as shown to the user. The home folder is abbreviated so screenshots and streams
/// don't reveal the Windows account name.
pub fn display_path(path: &Path) -> String {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    if let Some(rest) = home.and_then(|home| path.strip_prefix(PathBuf::from(home)).ok()) {
        let prefix = if cfg!(windows) { "%USERPROFILE%" } else { "~" };
        if rest.as_os_str().is_empty() {
            return prefix.to_string();
        }
        return format!("{prefix}{}{}", std::path::MAIN_SEPARATOR, rest.display());
    }
    path.display().to_string()
}

/// Why settings couldn't be loaded. The front end reads both fields.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsLoadError {
    pub message: String,
    /// Where the damaged file went. `None` means settings.json is still in place, unread,
    /// so nothing may be saved over it.
    pub kept_copy: Option<String>,
}

/// Moves a damaged settings file to a name no earlier copy uses. A rename on Windows
/// would replace whatever is already at the destination.
fn set_aside_settings(folder: &Path, file: &Path) -> std::io::Result<PathBuf> {
    let stamp = now_ms() / 1000;
    let mut copy = folder.join(format!("settings.corrupt-{stamp}.json"));
    let mut attempt = 1;
    while copy.exists() {
        copy = folder.join(format!("settings.corrupt-{stamp}-{attempt}.json"));
        attempt += 1;
    }
    fs::rename(file, &copy)?;
    Ok(copy)
}

/// `Ok(None)` is only a real first run: no file at all. Anything else that can't be used as
/// settings is an error, so the app can't mistake a damaged file for a fresh start.
/// The app has always written a `channels` list, so a file without one isn't ours to overwrite.
pub fn load_settings(data: &DataDir) -> Result<Option<serde_json::Value>, SettingsLoadError> {
    let file = data.path.join(SETTINGS_FILE);
    let unread = |detail: String| SettingsLoadError {
        message: format!("Couldn't read {}: {detail}", display_path(&file)),
        kept_copy: None,
    };
    let bytes = match fs::read(&file) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(unread(err.to_string())),
    };

    let problem = match serde_json::from_slice::<serde_json::Value>(&bytes) {
        Ok(value) if value.get("channels").is_some_and(serde_json::Value::is_array) => return Ok(Some(value)),
        Ok(_) => "it doesn't hold settings".to_string(),
        Err(err) => err.to_string(),
    };
    let copy = set_aside_settings(&data.path, &file)
        .map_err(|err| unread(format!("{problem}, and it couldn't be moved aside: {err}")))?;
    Err(SettingsLoadError {
        kept_copy: Some(display_path(&copy)),
        ..unread(problem)
    })
}

pub fn save_settings(data: &DataDir, value: &serde_json::Value) -> Result<(), String> {
    let file = data.path.join(SETTINGS_FILE);
    let tmp = data.path.join(format!("{SETTINGS_FILE}.tmp"));
    let text = serde_json::to_string_pretty(value).map_err(|err| err.to_string())?;
    // On disk before the rename, so a power cut can't leave an empty settings.json.
    let write_tmp = || -> std::io::Result<()> {
        let mut out = fs::File::create(&tmp)?;
        out.write_all(text.as_bytes())?;
        out.sync_all()
    };
    write_tmp().map_err(|err| format!("Couldn't write {}: {err}", display_path(&tmp)))?;
    fs::rename(&tmp, &file).map_err(|err| format!("Couldn't save {}: {err}", display_path(&file)))
}

const CHAT_DIR: &str = "chat";

fn chat_dir(data: &DataDir) -> PathBuf {
    data.path.join(CHAT_DIR)
}

/// Channel login → safe file name (Twitch logins are already [a-z0-9_]).
fn chat_file(data: &DataDir, channel: &str) -> Result<PathBuf, String> {
    let safe: String = channel
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
        .collect();
    if safe.is_empty() || safe.len() > 64 {
        return Err("That channel name can't be saved.".into());
    }
    Ok(chat_dir(data).join(format!("{safe}.json")))
}

fn chat_log_file(data: &DataDir, channel: &str) -> Result<PathBuf, String> {
    Ok(chat_file(data, channel)?.with_extension("jsonl"))
}

const HISTORY_TTL_MS: u64 = 48 * 60 * 60 * 1000;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// Most lines of one channel handed to the page. It shows the newest 25,000 (HISTORY_HARD_CAP in
/// src/lib/chat/history.ts); the rest is room for lines saved twice, because a deleted message is written again.
const LOAD_MAX_LINES: usize = 40_000;
/// How much of a log's end is read to find those lines. A line is about 350 bytes.
const LOAD_MAX_BYTES: u64 = 32 * 1024 * 1024;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Whether a line saved at `ts` is past its 48 hours. One without a usable time stays.
fn expired(ts: Option<u64>, now: u64) -> bool {
    ts.is_some_and(|ts| ts < now.saturating_sub(HISTORY_TTL_MS))
}

/// The only field read when trimming, so a big log goes through quickly.
#[derive(serde::Deserialize)]
struct SavedAt {
    ts: Option<serde_json::Value>,
}

/// `Err` when the line isn't a saved message at all, `Ok(None)` when it has no usable time.
fn line_ts_ms(line: &[u8]) -> serde_json::Result<Option<u64>> {
    let saved: SavedAt = serde_json::from_slice(line)?;
    Ok(saved.ts.and_then(|ts| ts.as_u64()))
}

fn row_ts_ms(row: &serde_json::Value) -> Option<u64> {
    row.get("ts").and_then(serde_json::Value::as_u64)
}

fn remember_line(items: &mut Vec<serde_json::Value>, index: &mut HashMap<String, usize>, value: serde_json::Value) {
    let Some(id) = value.get("id").and_then(|id| id.as_str()).map(str::to_string) else {
        items.push(value);
        return;
    };
    if let Some(&at) = index.get(&id) {
        items[at] = value;
        return;
    }
    index.insert(id, items.len());
    items.push(value);
}

/// Move a file we must not treat as a chat log. The bytes stay on disk.
fn park_legacy_file(legacy: &Path) {
    let stamp = now_ms() / 1000;
    let dest = legacy.with_file_name(format!(
        "{}.corrupt-{stamp}.json",
        legacy.file_stem().and_then(|s| s.to_str()).unwrap_or("chat")
    ));
    let _ = fs::rename(legacy, dest);
}

fn remove_if_there(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

/// Where a trim writes the shorter copy of `log`.
fn trim_copy_file(log: &Path) -> PathBuf {
    log.with_extension("jsonl.trim")
}

/// Writes a file next to `path` and puts it in its place once it's on disk, so `path` is never half-written.
fn replace_file(path: &Path, write: impl FnOnce(&mut BufWriter<fs::File>) -> io::Result<()>) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    // A trim under way has read the old file. Without its copy it can't put the old lines back.
    remove_if_there(&trim_copy_file(path))?;
    let tmp = path.with_extension("jsonl.tmp");
    let write_tmp = || {
        let mut out = BufWriter::new(fs::File::create(&tmp)?);
        write(&mut out)?;
        out.into_inner()?.sync_all()
    };
    let done = write_tmp().and_then(|()| fs::rename(&tmp, path));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done
}

fn write_rows(out: &mut impl Write, rows: &[serde_json::Value]) -> io::Result<()> {
    for row in rows {
        serde_json::to_writer(&mut *out, row)?;
        out.write_all(b"\n")?;
    }
    Ok(())
}

/// Calls `each` with every line that isn't empty, without its line break. Lines are bytes, not text, so one
/// half-written character spoils only its own line.
fn for_each_line(reader: impl BufRead, mut each: impl FnMut(&[u8]) -> io::Result<()>) -> io::Result<()> {
    let mut reader = reader;
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        if line.last() == Some(&b'\n') {
            line.pop();
        }
        if !line.is_empty() {
            each(&line)?;
        }
    }
}

fn hold(lock: &Mutex<()>) -> MutexGuard<'_, ()> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Whether the log starts with a line that may stay. Lines are saved in time order, near enough, so then there's
/// nothing to drop yet. A first line that is damaged, or dated in the future by a wrong clock, says nothing.
fn starts_current(log: &Path, now: u64) -> io::Result<bool> {
    let mut first = Vec::new();
    BufReader::new(fs::File::open(log)?).read_until(b'\n', &mut first)?;
    Ok(matches!(line_ts_ms(&first), Ok(Some(ts)) if !expired(Some(ts), now) && ts <= now.saturating_add(DAY_MS)))
}

/// A trim halfway: `copy` holds what may stay of the first `size` bytes of `saved`.
struct Trim {
    log: PathBuf,
    saved: fs::File,
    size: u64,
    copy: fs::File,
}

/// The long part of a trim, without the lock, so new lines are saved meanwhile. Goes line by line: the size of the log
/// costs time but no memory. `None` when there's nothing to drop.
fn start_trim(log: &Path, now: u64, lock: &Mutex<()>) -> io::Result<Option<Trim>> {
    let (saved, size, copy) = {
        let _guard = hold(lock);
        if starts_current(log, now)? {
            return Ok(None);
        }
        let saved = fs::File::open(log)?;
        let size = saved.metadata()?.len();
        (saved, size, fs::File::create(trim_copy_file(log))?)
    };
    let mut out = BufWriter::new(&copy);
    for_each_line(BufReader::new((&saved).take(size)), |line| {
        if line_ts_ms(line).is_ok_and(|ts| !expired(ts, now)) {
            out.write_all(line)?;
            out.write_all(b"\n")?;
        }
        Ok(())
    })?;
    out.flush()?;
    drop(out);
    // Now, not only at the end: there the lock is held.
    copy.sync_all()?;
    Ok(Some(Trim { log: log.to_path_buf(), saved, size, copy }))
}

/// Adds the lines saved since the trim started and puts the copy in the log's place. Fails, and changes nothing, when
/// the chat was cleared meanwhile: that removes the copy too.
fn finish_trim(trim: Trim, lock: &Mutex<()>) -> io::Result<()> {
    let Trim { log, mut saved, size, mut copy } = trim;
    let _guard = hold(lock);
    saved.seek(SeekFrom::Start(size))?;
    io::copy(&mut saved, &mut copy)?;
    copy.sync_all()?;
    let empty = copy.metadata()?.len() == 0;
    // Not every drive lets an open file be replaced.
    drop((saved, copy));
    fs::rename(trim_copy_file(&log), &log)?;
    if empty { fs::remove_file(&log) } else { Ok(()) }
}

/// Drops the lines older than 48 hours, and damaged ones. A log with nothing left is deleted.
fn trim_log(log: &Path, now: u64, lock: &Mutex<()>) -> io::Result<()> {
    let done = start_trim(log, now, lock).and_then(|trim| trim.map_or(Ok(()), |trim| finish_trim(trim, lock)));
    if done.is_err() {
        let _ = fs::remove_file(trim_copy_file(log));
    }
    done
}

/// The newest `max` lines, oldest first, read from the last `max_bytes` of the log.
fn newest_lines(log: &Path, max: usize, max_bytes: u64) -> io::Result<VecDeque<Vec<u8>>> {
    let mut file = fs::File::open(log)?;
    let start = file.metadata()?.len().saturating_sub(max_bytes);
    // One byte early: when a line starts exactly at `start`, only the line break before it is skipped.
    file.seek(SeekFrom::Start(start.saturating_sub(1)))?;
    let mut reader = BufReader::new(file);
    if start > 0 {
        reader.read_until(b'\n', &mut Vec::new())?;
    }
    let mut lines = VecDeque::new();
    for_each_line(reader, |line| {
        if lines.len() == max {
            lines.pop_front();
        }
        lines.push_back(line.to_vec());
        Ok(())
    })?;
    Ok(lines)
}

/// Old versions kept one JSON array per channel. Its lines go in front of the log's, once.
fn migrate_legacy(legacy: &Path, log: &Path, now: u64) -> io::Result<()> {
    let bytes = match fs::read(legacy) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    let Ok(serde_json::Value::Array(mut rows)) = serde_json::from_slice(&bytes) else {
        // A JSON value that is not a message list is not history. Keep the file.
        park_legacy_file(legacy);
        return Ok(());
    };
    rows.retain(|row| !expired(row_ts_ms(row), now));
    replace_file(log, |out| {
        write_rows(out, &rows)?;
        match fs::File::open(log) {
            Ok(mut saved) => io::copy(&mut saved, out).map(|_| ()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        }
    })?;
    fs::remove_file(legacy)
}

/// Load one channel: its newest lines, as many as the page can show, without those older than 48 hours. Dropping those
/// from the file is left to the next trim, so a big log doesn't hold up the start.
pub fn load_chat_history(data: &DataDir, channel: &str) -> Result<Option<serde_json::Value>, String> {
    let log = chat_log_file(data, channel)?;
    let now = now_ms();
    migrate_legacy(&chat_file(data, channel)?, &log, now).map_err(|err| format!("Couldn't read chat history: {err}"))?;
    let lines = match newest_lines(&log, LOAD_MAX_LINES, LOAD_MAX_BYTES) {
        Ok(lines) => lines,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Couldn't read chat history: {err}")),
    };
    let mut items = Vec::new();
    let mut index = HashMap::new();
    for line in &lines {
        if let Ok(value) = serde_json::from_slice(line)
            && !expired(row_ts_ms(&value), now)
        {
            remember_line(&mut items, &mut index, value);
        }
    }
    Ok((!items.is_empty()).then_some(serde_json::Value::Array(items)))
}

/// Trims every saved log, also those of channels you left. `lock` is only held for moments, so saving, clearing and
/// quitting don't wait for it. A log that can't be trimmed (another program has it open) waits for the next time.
pub fn trim_chat_history(data: &DataDir, lock: &Mutex<()>) -> Result<(), String> {
    /// Two trims at once would write the same copy.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _one = hold(&ONE_AT_A_TIME);
    let entries = match fs::read_dir(chat_dir(data)) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(format!("Couldn't open the chat history folder: {err}")),
    };
    let paths: Vec<PathBuf> = entries.filter_map(Result::ok).map(|entry| entry.path()).collect();
    for path in paths {
        // A channel name has no dot. A file set aside is called name.corrupt-123.json, and stays.
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
        let _ = match name.split_once('.') {
            Some((_, "jsonl")) => trim_log(&path, now_ms(), lock),
            Some((_, "json")) => {
                let log = path.with_extension("jsonl");
                let moved = {
                    let _guard = hold(lock);
                    migrate_legacy(&path, &log, now_ms())
                };
                moved.and_then(|()| trim_log(&log, now_ms(), lock))
            }
            // Left by a crash partway. Nothing is being written now: that takes the lock.
            Some((_, "jsonl.tmp" | "jsonl.trim")) => {
                let _guard = hold(lock);
                fs::remove_file(&path)
            }
            _ => Ok(()),
        };
    }
    Ok(())
}

/// Replace the log. The running app does not call this on a timer.
pub fn save_chat_history(data: &DataDir, channel: &str, messages: &serde_json::Value) -> Result<(), String> {
    let list = messages
        .as_array()
        .ok_or_else(|| "Chat history must be a list.".to_string())?;
    let log = chat_log_file(data, channel)?;
    replace_file(&log, |out| write_rows(out, list)).map_err(|err| format!("Couldn't save chat history: {err}"))?;
    let legacy = chat_file(data, channel)?;
    if legacy.exists() {
        fs::remove_file(&legacy).map_err(|err| format!("Couldn't save chat history: {err}"))?;
    }
    Ok(())
}

/// Whether the last write was cut off partway through a line.
fn ends_mid_line(log: &mut fs::File) -> io::Result<bool> {
    if log.metadata()?.len() == 0 {
        return Ok(false);
    }
    let mut last = [0];
    log.seek(SeekFrom::End(-1))?;
    log.read_exact(&mut last)?;
    Ok(last != *b"\n")
}

/// Append lines to the JSONL log in one write. Does not rewrite the file.
pub fn append_chat_history(data: &DataDir, channel: &str, messages: &serde_json::Value) -> Result<u64, String> {
    let list = messages
        .as_array()
        .ok_or_else(|| "Chat history must be a list.".to_string())?;
    let log = chat_log_file(data, channel)?;
    if list.is_empty() {
        return Ok(log.metadata().map(|meta| meta.len()).unwrap_or(0));
    }
    if let Some(dir) = log.parent() {
        fs::create_dir_all(dir).map_err(|err| format!("Couldn't make the chat history folder: {err}"))?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(&log)
        .map_err(|err| format!("Couldn't write chat history: {err}"))?;
    let mut chunk = String::new();
    // Glued to half a line, the first new one would be lost with it.
    if ends_mid_line(&mut file).map_err(|err| format!("Couldn't write chat history: {err}"))? {
        chunk.push('\n');
    }
    for item in list {
        let line = serde_json::to_string(item).map_err(|err| err.to_string())?;
        chunk.push_str(&line);
        chunk.push('\n');
    }
    file.write_all(chunk.as_bytes())
        .map_err(|err| format!("Couldn't write chat history: {err}"))?;
    // Durability before quit exits. This is the small new chunk, not the whole log.
    file.sync_all()
        .map_err(|err| format!("Couldn't write chat history: {err}"))?;
    Ok(log.metadata().map(|meta| meta.len()).unwrap_or(0))
}

fn remove_history_file(path: &Path) -> Result<(), String> {
    remove_if_there(path).map_err(|err| format!("Couldn't clear chat history: {err}"))
}

pub fn clear_chat_history(data: &DataDir, channel: Option<&str>) -> Result<(), String> {
    if let Some(name) = channel {
        let log = chat_log_file(data, name)?;
        for file in [chat_file(data, name)?, trim_copy_file(&log), log] {
            remove_history_file(&file)?;
        }
        Ok(())
    } else {
        let dir = chat_dir(data);
        match fs::remove_dir_all(&dir) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(format!("Couldn't clear chat history: {err}")),
        }
    }
}

const WINDOW_FILE: &str = "window.json";

/// Last known main-window placement (physical pixels).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowGeom {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl WindowGeom {
    /// Reject tiny or far off-screen placements so a dead monitor can't hide the window.
    /// A few monitors to the left or above the primary are normal (negative x/y).
    /// Requiring the window to overlap the primary's origin dropped those.
    pub fn looks_usable(&self) -> bool {
        self.width >= 200
            && self.height >= 200
            && self.width <= 10_000
            && self.height <= 10_000
            && self.x > -16_000
            && self.y > -16_000
            && self.x < 16_000
            && self.y < 16_000
    }

    /// The same window in the middle of the primary monitor, no larger than that monitor's work area, when too little
    /// of its top edge is on any monitor to grab it (its monitor was unplugged). `None`: leave the window alone.
    pub fn brought_on_screen(&self, screens: &[Screen], primary: Screen) -> Option<WindowGeom> {
        let known = !screens.is_empty() && primary.width > 0 && primary.height > 0;
        if !known || screens.iter().any(|screen| screen.can_grab(self)) {
            return None;
        }
        let width = self.width.min(primary.width);
        let height = self.height.min(primary.height);
        Some(WindowGeom {
            x: primary.x + ((primary.width - width) / 2) as i32,
            y: primary.y + ((primary.height - height) / 2) as i32,
            width,
            height,
            maximized: self.maximized,
        })
    }
}

/// A monitor's work area (the screen without the taskbar) in physical pixels, and its scaling (1.5 = 150 %).
#[derive(Debug, Clone, Copy)]
pub struct Screen {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

/// Where the mouse can take the window, in pixels at 100 % scaling: away from its left end and its three buttons, below
/// the edge that resizes, and in the few pixels at the top where the title bar comes up for the pointer (.zc-window-strip
/// in index.css).
/// `GRAB` is how much of that has to show, across and down.
const DRAG_LEFT: f64 = 28.0;
const BUTTONS: f64 = 146.0;
const DRAG_TOP: f64 = 5.0;
const DRAG_BOTTOM: f64 = 13.0;
const GRAB_ACROSS: f64 = 8.0;
const GRAB_DOWN: f64 = 4.0;

impl Screen {
    fn can_grab(&self, window: &WindowGeom) -> bool {
        let shows = |from: f64, to: f64, start: i32, size: u32, grab: f64| {
            let start = f64::from(start);
            to.min(start + f64::from(size)) - from.max(start) >= grab * self.scale
        };
        let (left, top) = (f64::from(window.x), f64::from(window.y));
        let right = left + f64::from(window.width);
        shows(left + DRAG_LEFT * self.scale, right - BUTTONS * self.scale, self.x, self.width, GRAB_ACROSS)
            && shows(top + DRAG_TOP * self.scale, top + DRAG_BOTTOM * self.scale, self.y, self.height, GRAB_DOWN)
    }
}

pub fn load_window_geom(data: &DataDir) -> Option<WindowGeom> {
    let text = fs::read_to_string(data.path.join(WINDOW_FILE)).ok()?;
    let geom: WindowGeom = serde_json::from_str(&text).ok()?;
    geom.looks_usable().then_some(geom)
}

pub fn save_window_geom(data: &DataDir, geom: &WindowGeom) -> Result<(), String> {
    let file = data.path.join(WINDOW_FILE);
    let tmp = data.path.join(format!("{WINDOW_FILE}.tmp"));
    let text = serde_json::to_string_pretty(geom).map_err(|err| err.to_string())?;
    fs::write(&tmp, text).map_err(|err| format!("Couldn't write window layout: {err}"))?;
    fs::rename(&tmp, &file).map_err(|err| format!("Couldn't save window layout: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_data_dir(name: &str) -> DataDir {
        let path = std::env::temp_dir().join(format!("zoochattr-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        DataDir {
            path,
            portable: true,
        }
    }

    #[test]
    fn settings_round_trip() {
        let data = temp_data_dir("roundtrip");
        assert!(load_settings(&data).unwrap().is_none());
        let value = serde_json::json!({ "channels": ["xqc", "shroud"], "mode": "merged" });
        save_settings(&data, &value).unwrap();
        assert_eq!(load_settings(&data).unwrap(), Some(value));
    }

    #[test]
    fn display_path_hides_the_home_folder() {
        let home = PathBuf::from(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap());
        let shown = display_path(&home.join("Downloads").join("ZooChattr-data"));
        assert!(!shown.contains(&*home.to_string_lossy()), "{shown}");
        assert!(shown.ends_with("ZooChattr-data"), "{shown}");
        assert_eq!(display_path(Path::new("/opt/elsewhere")), Path::new("/opt/elsewhere").display().to_string());
    }

    /// Every `settings.corrupt-*` file in the folder, oldest name first.
    fn kept_copies(data: &DataDir) -> Vec<PathBuf> {
        let mut copies: Vec<PathBuf> = fs::read_dir(&data.path)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| path.file_name().unwrap().to_string_lossy().starts_with("settings.corrupt-"))
            .collect();
        copies.sort();
        copies
    }

    /// A damaged file must be moved aside with every byte intact, the failure reported,
    /// and a save afterwards must leave that copy alone.
    fn assert_set_aside(name: &str, bytes: &[u8]) {
        let data = temp_data_dir(name);
        let file = data.path.join(SETTINGS_FILE);
        fs::write(&file, bytes).unwrap();

        let err = load_settings(&data).expect_err("a damaged file must not look like a first run");
        assert!(err.kept_copy.is_some(), "{name}: the failure should name the copy");
        assert!(!file.exists(), "{name}: nothing should be left to overwrite");
        let copies = kept_copies(&data);
        assert_eq!(copies.len(), 1, "{name}");
        assert_eq!(fs::read(&copies[0]).unwrap(), bytes, "{name}: the copy must match the damaged file");

        // The next start is a clean first run, and saving doesn't touch the copy.
        assert!(load_settings(&data).unwrap().is_none(), "{name}");
        save_settings(&data, &serde_json::json!({ "channels": [] })).unwrap();
        assert_eq!(fs::read(&copies[0]).unwrap(), bytes, "{name}: a save must leave the copy alone");
    }

    #[test]
    fn corrupt_settings_are_set_aside() {
        assert_set_aside("corrupt", b"{ not json");
    }

    #[test]
    fn half_written_settings_are_set_aside() {
        assert_set_aside("half-written", br#"{"channels":["xqc","shr"#);
    }

    #[test]
    fn empty_settings_file_is_set_aside() {
        assert_set_aside("empty", b"");
    }

    #[test]
    fn settings_that_are_not_utf8_are_set_aside() {
        assert_set_aside("bad-byte", b"{\"channels\":[\"caf\xE9\"]}");
        // The report's trigger: Notepad's "Unicode" encoding.
        let mut utf16 = vec![0xFF, 0xFE];
        for unit in r#"{"channels":["xqc"]}"#.encode_utf16() {
            utf16.extend_from_slice(&unit.to_le_bytes());
        }
        assert_set_aside("utf16", &utf16);
    }

    #[test]
    fn json_that_is_not_a_settings_object_is_set_aside() {
        assert_set_aside("json-null", b"null");
        assert_set_aside("json-list", b"[]");
        assert_set_aside("json-empty-object", b"{}");
        assert_set_aside("json-bad-channels", br#"{"channels":"xqc"}"#);
        // A backup copied over settings.json by hand: the channels are one level down.
        assert_set_aside("json-backup", br#"{"zoochattr":1,"settings":{"channels":["xqc"]}}"#);
    }

    #[test]
    fn a_second_damaged_file_keeps_the_first_copy() {
        let data = temp_data_dir("two-copies");
        let file = data.path.join(SETTINGS_FILE);
        fs::write(&file, b"first").unwrap();
        load_settings(&data).unwrap_err();
        fs::write(&file, b"second").unwrap();
        load_settings(&data).unwrap_err();
        let mut kept: Vec<Vec<u8>> = kept_copies(&data).iter().map(|path| fs::read(path).unwrap()).collect();
        kept.sort();
        assert_eq!(kept, vec![b"first".to_vec(), b"second".to_vec()]);
    }

    #[test]
    fn a_healthy_file_is_left_where_it_is() {
        let data = temp_data_dir("healthy");
        fs::write(data.path.join(SETTINGS_FILE), r#"{"channels":["xqc"]}"#).unwrap();
        assert!(load_settings(&data).unwrap().is_some());
        assert!(data.path.join(SETTINGS_FILE).exists());
        assert!(kept_copies(&data).is_empty());
    }

    #[test]
    fn save_leaves_no_temp_file() {
        let data = temp_data_dir("no-temp");
        save_settings(&data, &serde_json::json!({ "channels": ["xqc"] })).unwrap();
        save_settings(&data, &serde_json::json!({ "channels": ["shroud"] })).unwrap();
        assert!(!data.path.join("settings.json.tmp").exists());
        assert_eq!(load_settings(&data).unwrap().unwrap()["channels"][0], "shroud");
    }

    /// Opens a file the way another program can: nobody else may read, write or move it.
    #[cfg(windows)]
    fn lock_exclusively(path: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        OpenOptions::new().read(true).share_mode(0).open(path).unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn locked_settings_stay_in_place_and_report_no_copy() {
        let data = temp_data_dir("locked");
        let file = data.path.join(SETTINGS_FILE);
        let good = br#"{"channels":["xqc"]}"#;
        fs::write(&file, good).unwrap();

        let lock = lock_exclusively(&file);
        let err = load_settings(&data).expect_err("a locked file is not a first run");
        assert_eq!(err.kept_copy, None, "the file was not moved, so saving must stay blocked");
        drop(lock);

        assert_eq!(fs::read(&file).unwrap(), good);
        assert!(kept_copies(&data).is_empty());
        assert!(load_settings(&data).unwrap().is_some(), "the file loads once the lock ends");
    }

    #[cfg(windows)]
    #[test]
    fn damaged_file_that_cannot_be_moved_reports_no_copy() {
        use std::os::windows::fs::OpenOptionsExt;
        let data = temp_data_dir("stuck");
        let file = data.path.join(SETTINGS_FILE);
        fs::write(&file, b"{ not json").unwrap();

        // Readable by others, but it can't be moved while this handle is open.
        let held = OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        let err = load_settings(&data).expect_err("damaged");
        assert_eq!(err.kept_copy, None, "nothing was moved, so saving must stay blocked");
        drop(held);

        assert_eq!(fs::read(&file).unwrap(), b"{ not json");
        assert!(kept_copies(&data).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn a_failed_save_leaves_the_old_file_whole() {
        let data = temp_data_dir("failed-save");
        let file = data.path.join(SETTINGS_FILE);
        let good = br#"{"channels":["xqc"]}"#;
        fs::write(&file, good).unwrap();

        let lock = lock_exclusively(&file);
        save_settings(&data, &serde_json::json!({ "channels": [] })).expect_err("the file is locked");
        drop(lock);

        assert_eq!(fs::read(&file).unwrap(), good);
    }

    #[test]
    fn window_geom_round_trip() {
        let data = temp_data_dir("window");
        assert!(load_window_geom(&data).is_none());
        let geom = WindowGeom {
            x: 40,
            y: 80,
            width: 1280,
            height: 800,
            maximized: true,
        };
        save_window_geom(&data, &geom).unwrap();
        let loaded = load_window_geom(&data).expect("window.json");
        assert_eq!(loaded.x, 40);
        assert_eq!(loaded.y, 80);
        assert_eq!(loaded.width, 1280);
        assert_eq!(loaded.height, 800);
        assert!(loaded.maximized);
    }

    #[test]
    fn offscreen_window_geom_is_ignored() {
        let data = temp_data_dir("window-junk");
        let bad = WindowGeom {
            x: -50_000,
            y: 0,
            width: 10,
            height: 10,
            maximized: false,
        };
        assert!(!bad.looks_usable());
        save_window_geom(&data, &bad).unwrap();
        assert!(load_window_geom(&data).is_none());
    }

    #[test]
    fn window_on_a_monitor_left_or_above_the_primary_is_kept() {
        let left = WindowGeom {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1080,
            maximized: false,
        };
        let above = WindowGeom {
            x: 0,
            y: -1080,
            width: 1920,
            height: 1080,
            maximized: true,
        };
        // Maximized windows sit a few pixels outside the monitor for the border.
        let nudged = WindowGeom {
            x: -1928,
            y: -8,
            width: 1920,
            height: 1080,
            maximized: true,
        };
        assert!(left.looks_usable());
        assert!(above.looks_usable());
        assert!(nudged.looks_usable());
        let far = WindowGeom {
            x: 0,
            y: -20_000,
            width: 800,
            height: 600,
            maximized: false,
        };
        assert!(!far.looks_usable());
    }

    fn window_at(x: i32, y: i32, width: u32, height: u32) -> WindowGeom {
        WindowGeom { x, y, width, height, maximized: false }
    }

    /// The work area above a 48 px taskbar (at 100 %).
    fn screen_at(x: i32, y: i32, width: u32, height: u32, scale: f64) -> Screen {
        Screen { x, y, width, height: height - (48.0 * scale) as u32, scale }
    }

    #[test]
    fn a_window_on_an_unplugged_monitor_comes_back_to_the_primary() {
        let primary = screen_at(0, 0, 1920, 1080, 1.0);
        let second = screen_at(1920, 0, 1920, 1080, 1.0);
        let window = window_at(2300, 120, 1200, 800);
        assert_eq!(window.brought_on_screen(&[primary, second], primary), None);
        // Middle of the 1920 x 1032 that the taskbar leaves free.
        assert_eq!(window.brought_on_screen(&[primary], primary), Some(window_at(360, 116, 1200, 800)));
        // The same with a monitor that stood left of the primary one, or above it.
        for (x, y) in [(-1500, 120), (300, -900)] {
            assert_eq!(window_at(x, y, 1200, 800).brought_on_screen(&[primary], primary), Some(window_at(360, 116, 1200, 800)));
        }
    }

    #[test]
    fn a_window_on_a_monitor_left_of_the_primary_stays() {
        let primary = screen_at(0, 0, 1920, 1080, 1.0);
        let left = screen_at(-2560, -300, 2560, 1440, 1.0);
        for window in [window_at(-2560, -300, 1200, 800), window_at(-1300, 200, 1200, 800), window_at(-2000, -100, 900, 1200)] {
            assert_eq!(window.brought_on_screen(&[primary, left], primary), None, "{window:?}");
        }
    }

    #[test]
    fn a_place_the_user_chose_stays_as_long_as_the_title_bar_can_be_grabbed() {
        let primary = screen_at(0, 0, 1920, 1080, 1.0);
        let second = screen_at(1920, 0, 1920, 1080, 1.0);
        for (window, why) in [
            (window_at(1500, 100, 1200, 800), "across both monitors"),
            (window_at(3700, 100, 1200, 800), "mostly past the right edge"),
            (window_at(-1000, 100, 1200, 800), "mostly past the left edge"),
            (window_at(200, 1010, 1200, 800), "only the title bar shows above the taskbar"),
            (window_at(200, -8, 1200, 800), "a little above the top edge"),
            (window_at(0, 0, 3840, 1032), "as wide as both monitors"),
        ] {
            assert_eq!(window.brought_on_screen(&[primary, second], primary), None, "{why}");
        }
        for (window, why) in [
            (window_at(3835, 100, 1200, 800), "a sliver at the right edge"),
            (window_at(3805, 100, 1200, 800), "only its left end at the right edge"),
            (window_at(-1080, 100, 1200, 800), "only its buttons at the left edge"),
            (window_at(200, 1032, 1200, 800), "the title bar is under the taskbar"),
            (window_at(200, -40, 1200, 800), "the title bar is above the top edge"),
            (window_at(200, -12, 1200, 800), "the pointer can't reach the part where the title bar comes up"),
        ] {
            assert!(window.brought_on_screen(&[primary, second], primary).is_some(), "{why}");
        }
    }

    #[test]
    fn scaling_counts_when_the_title_bar_is_measured() {
        // 4K at 200 %: everything in the window is twice as many pixels, the title bar too.
        let sharp = screen_at(0, 0, 3840, 2160, 2.0);
        let plain = screen_at(3840, 0, 1920, 1080, 1.0);
        assert_eq!(window_at(400, -16, 2400, 1600).brought_on_screen(&[sharp, plain], sharp), None);
        assert!(window_at(4000, -16, 1200, 800).brought_on_screen(&[sharp, plain], sharp).is_some());
        // 60 px at its right edge are more than its left end at 100 %, but not at 200 %.
        assert_eq!(window_at(5700, 300, 1200, 800).brought_on_screen(&[sharp, plain], sharp), None);
        assert_eq!(window_at(3780, 300, 2400, 1600).brought_on_screen(&[sharp], sharp), Some(window_at(720, 232, 2400, 1600)));
        // From the plain monitor, unplugged: it comes to the sharp one with the size it had.
        assert_eq!(window_at(4000, 50, 1200, 800).brought_on_screen(&[sharp], sharp), Some(window_at(1320, 632, 1200, 800)));
        // And from the sharp one to the plain one, now the primary at 0,0: cut down to what fits.
        let plain = screen_at(0, 0, 1920, 1080, 1.0);
        assert_eq!(window_at(-3000, 50, 2400, 1000).brought_on_screen(&[plain], plain), Some(window_at(0, 16, 1920, 1000)));
    }

    #[test]
    fn a_window_larger_than_the_screen_is_cut_down_only_when_it_has_to_move() {
        let primary = screen_at(0, 0, 1920, 1080, 1.0);
        assert_eq!(window_at(0, 0, 2560, 1400).brought_on_screen(&[primary], primary), None);
        assert_eq!(window_at(2000, 0, 2560, 1400).brought_on_screen(&[primary], primary), Some(window_at(0, 0, 1920, 1032)));
        // A taskbar on the left: the work area doesn't start at 0,0.
        let beside = Screen { x: 80, y: 0, width: 1840, height: 1080, scale: 1.0 };
        assert_eq!(window_at(2000, 0, 2560, 1400).brought_on_screen(&[beside], beside), Some(window_at(80, 0, 1840, 1080)));
    }

    #[test]
    fn a_maximized_window_stays_maximized_on_the_primary() {
        let primary = screen_at(0, 0, 1920, 1080, 1.0);
        let second = screen_at(1920, 0, 1920, 1080, 1.0);
        // What is saved for a maximized window is the place it goes back to.
        let window = WindowGeom { maximized: true, ..window_at(2300, 120, 1200, 800) };
        assert_eq!(window.brought_on_screen(&[primary, second], primary), None);
        assert_eq!(
            window.brought_on_screen(&[primary], primary),
            Some(WindowGeom { maximized: true, ..window_at(360, 116, 1200, 800) }),
        );
        // While it is maximized its border lies a few pixels outside the monitor.
        assert_eq!(window_at(1912, -8, 1936, 1048).brought_on_screen(&[primary, second], primary), None);
    }

    #[test]
    fn a_window_is_left_alone_when_no_monitor_is_reported() {
        let window = window_at(2300, 120, 1200, 800);
        let primary = screen_at(0, 0, 1920, 1080, 1.0);
        assert_eq!(window.brought_on_screen(&[], primary), None);
        // Windows answers with an empty rectangle when the primary monitor just went away.
        let nothing = Screen { x: 0, y: 0, width: 0, height: 0, scale: 1.0 };
        assert_eq!(window.brought_on_screen(&[nothing], nothing), None);
    }

    #[test]
    fn chat_history_migrates_once_then_only_appends() {
        let data = temp_data_dir("chat-append");
        let now = now_ms();
        let legacy = serde_json::json!([
            { "id": "a", "text": "first", "ts": now },
            { "id": "old", "text": "expired", "ts": 1 },
            { "id": "b", "text": "second", "ts": now }
        ]);
        let dir = data.path.join("chat");
        fs::create_dir_all(&dir).unwrap();
        let json_path = dir.join("jinnytty.json");
        let jsonl_path = dir.join("jinnytty.jsonl");
        fs::write(&json_path, serde_json::to_string(&legacy).unwrap()).unwrap();

        let loaded = load_chat_history(&data, "jinnytty").unwrap().unwrap();
        let rows = loaded.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["id"], "a");
        assert_eq!(rows[1]["id"], "b");
        assert!(!json_path.exists());
        let migrated = fs::read(&jsonl_path).unwrap();

        let again = load_chat_history(&data, "jinnytty").unwrap().unwrap();
        assert_eq!(again.as_array().unwrap().len(), 2);
        assert_eq!(fs::read(&jsonl_path).unwrap(), migrated, "a fresh log must not be rewritten");

        append_chat_history(&data, "jinnytty", &serde_json::json!([{ "id": "c", "text": "third", "ts": now }])).unwrap();
        let appended = fs::read(&jsonl_path).unwrap();
        assert!(appended.starts_with(&migrated), "append must keep the bytes already on disk");
        assert!(appended.len() > migrated.len());

        let with_new = load_chat_history(&data, "jinnytty").unwrap().unwrap();
        assert_eq!(with_new.as_array().unwrap().len(), 3);
        assert_eq!(fs::read(&jsonl_path).unwrap(), appended, "loading a fresh log must not rewrite it");

        clear_chat_history(&data, Some("jinnytty")).unwrap();
        assert!(load_chat_history(&data, "jinnytty").unwrap().is_none());
    }

    const HOUR_MS: u64 = 60 * 60 * 1000;

    fn chat_line(id: &str, ts: u64) -> String {
        format!("{}\n", serde_json::json!({ "id": id, "text": "hi", "ts": ts }))
    }

    /// Writes a log the way a crash or an older version could have left it, byte for byte.
    fn write_log(data: &DataDir, channel: &str, bytes: &[u8]) -> PathBuf {
        let log = chat_log_file(data, channel).unwrap();
        fs::create_dir_all(log.parent().unwrap()).unwrap();
        fs::write(&log, bytes).unwrap();
        log
    }

    fn loaded_ids(data: &DataDir, channel: &str) -> Vec<String> {
        let rows = load_chat_history(data, channel).unwrap().unwrap_or_default();
        rows.as_array()
            .map(|rows| rows.iter().map(|row| row["id"].as_str().unwrap().to_string()).collect())
            .unwrap_or_default()
    }

    #[test]
    fn a_trim_drops_old_lines_and_leaves_the_rest_as_they_were() {
        let data = temp_data_dir("chat-trim");
        let now = now_ms();
        let fresh = chat_line("b", now - 47 * HOUR_MS) + &chat_line("c", now);
        let old = chat_line("a", now - 49 * HOUR_MS);
        // The second old line was saved late, after a newer one.
        let log = write_log(&data, "jinnytty", (old.clone() + &fresh + &chat_line("late", now - 50 * HOUR_MS)).as_bytes());
        trim_chat_history(&data, &Mutex::new(())).unwrap();
        assert_eq!(fs::read_to_string(&log).unwrap(), fresh);

        append_chat_history(&data, "jinnytty", &serde_json::json!([{ "id": "d", "text": "hi", "ts": now }])).unwrap();
        assert_eq!(loaded_ids(&data, "jinnytty"), ["b", "c", "d"]);
    }

    #[test]
    fn lines_saved_during_a_trim_are_kept() {
        let data = temp_data_dir("chat-trim-append");
        let lock = Mutex::new(());
        let now = now_ms();
        let log = write_log(&data, "jinnytty", (chat_line("a", now - 49 * HOUR_MS) + &chat_line("b", now)).as_bytes());
        let trim = start_trim(&log, now, &lock).unwrap().unwrap();
        assert!(lock.try_lock().is_ok(), "saving must not wait for the long part");
        append_chat_history(&data, "jinnytty", &serde_json::json!([{ "id": "c", "text": "hi", "ts": now }])).unwrap();
        finish_trim(trim, &lock).unwrap();
        assert_eq!(fs::read_to_string(&log).unwrap(), chat_line("b", now) + &chat_line("c", now));
        assert!(!trim_copy_file(&log).exists());
    }

    #[test]
    fn chat_cleared_during_a_trim_stays_cleared() {
        for channel in [None, Some("jinnytty")] {
            let data = temp_data_dir(&format!("chat-trim-clear-{}", channel.is_some()));
            let lock = Mutex::new(());
            let now = now_ms();
            let log = write_log(&data, "jinnytty", (chat_line("a", now - 49 * HOUR_MS) + &chat_line("b", now)).as_bytes());
            let trim = start_trim(&log, now, &lock).unwrap().unwrap();
            clear_chat_history(&data, channel).unwrap();
            append_chat_history(&data, "jinnytty", &serde_json::json!([{ "id": "c", "text": "hi", "ts": now }])).unwrap();
            assert!(finish_trim(trim, &lock).is_err());
            assert_eq!(loaded_ids(&data, "jinnytty"), ["c"]);
        }
    }

    #[test]
    fn a_line_saved_after_half_a_line_is_kept() {
        let data = temp_data_dir("chat-half-line");
        let now = now_ms();
        write_log(&data, "jinnytty", (chat_line("a", now) + "{\"id\":\"b\",\"te").as_bytes());
        append_chat_history(&data, "jinnytty", &serde_json::json!([{ "id": "c", "text": "hi", "ts": now }])).unwrap();
        assert_eq!(loaded_ids(&data, "jinnytty"), ["a", "c"]);
    }

    #[test]
    fn loading_skips_old_lines_and_leaves_the_file_alone() {
        let data = temp_data_dir("chat-load-old");
        let now = now_ms();
        let bytes = chat_line("a", now - 49 * HOUR_MS) + &chat_line("b", now);
        let log = write_log(&data, "jinnytty", bytes.as_bytes());
        assert_eq!(loaded_ids(&data, "jinnytty"), ["b"]);
        assert_eq!(fs::read_to_string(&log).unwrap(), bytes);
    }

    #[test]
    fn a_trim_also_covers_channels_you_left() {
        let data = temp_data_dir("chat-left");
        let now = now_ms();
        let left = write_log(&data, "left_long_ago", chat_line("a", now - 72 * HOUR_MS).as_bytes());
        let kept = write_log(&data, "left_today", chat_line("b", now - HOUR_MS).as_bytes());
        let half_done = kept.with_extension("jsonl.tmp");
        fs::write(&half_done, b"cut off").unwrap();
        let parked = kept.with_file_name("other.corrupt-1.json");
        fs::write(&parked, b"{}").unwrap();
        // Left while an old version still saved chat this way.
        let old_way = kept.with_file_name("left_last_year.json");
        fs::write(&old_way, serde_json::json!([{ "id": "a", "text": "hi", "ts": 1 }]).to_string()).unwrap();
        trim_chat_history(&data, &Mutex::new(())).unwrap();
        assert!(!left.exists(), "nothing in it was newer than 48 hours");
        assert!(kept.exists());
        assert!(!half_done.exists(), "a leftover of a cut-off trim goes too");
        assert!(parked.exists(), "a file set aside is never deleted");
        assert!(!old_way.exists() && !old_way.with_extension("jsonl").exists());
    }

    #[test]
    fn a_trim_with_no_saved_chat_is_fine() {
        let data = temp_data_dir("chat-trim-none");
        trim_chat_history(&data, &Mutex::new(())).unwrap();
        write_log(&data, "empty", b"");
        trim_chat_history(&data, &Mutex::new(())).unwrap();
        assert!(load_chat_history(&data, "empty").unwrap().is_none());
    }

    #[test]
    fn an_odd_first_line_does_not_stop_the_trim() {
        let now = now_ms();
        let old = chat_line("old", now - 60 * HOUR_MS);
        let fresh = chat_line("fresh", now);
        let from_the_future = chat_line("future", now + 400 * 24 * HOUR_MS);
        for (case, first, kept_first) in [
            ("torn", "{\"id\":\"x\",\"te\n", ""),
            ("no-time", "{\"id\":\"x\"}\n", "{\"id\":\"x\"}\n"),
            ("future", from_the_future.as_str(), from_the_future.as_str()),
        ] {
            let data = temp_data_dir(&format!("chat-first-{case}"));
            let log = write_log(&data, "jinnytty", format!("{first}{old}{fresh}").as_bytes());
            trim_chat_history(&data, &Mutex::new(())).unwrap();
            assert_eq!(fs::read_to_string(&log).unwrap(), format!("{kept_first}{fresh}"), "{case}");
        }
    }

    #[test]
    fn a_half_written_character_costs_one_line_not_the_log() {
        let data = temp_data_dir("chat-half-char");
        let now = now_ms();
        let mut bytes = chat_line("a", now).into_bytes();
        // "é" cut after its first byte.
        bytes.extend_from_slice(b"{\"id\":\"b\",\"text\":\"caf\xC3\"}\n");
        bytes.extend_from_slice(chat_line("c", now).as_bytes());
        write_log(&data, "jinnytty", &bytes);
        assert_eq!(loaded_ids(&data, "jinnytty"), ["a", "c"]);
    }

    #[test]
    fn a_later_copy_of_a_line_wins() {
        let data = temp_data_dir("chat-twice");
        let now = now_ms();
        let deleted = format!("{}\n", serde_json::json!({ "id": "a", "text": "hi", "ts": now, "deleted": true }));
        write_log(&data, "jinnytty", (chat_line("a", now) + &chat_line("b", now) + &deleted).as_bytes());
        let rows = load_chat_history(&data, "jinnytty").unwrap().unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(rows[0]["deleted"], true);
    }

    #[test]
    fn only_the_newest_lines_are_loaded() {
        let data = temp_data_dir("chat-newest");
        let log = write_log(&data, "jinnytty", b"one\ntwo\n\nthree\nfour\n");
        let newest = |max, bytes| -> Vec<String> {
            newest_lines(&log, max, bytes).unwrap().into_iter().map(|line| String::from_utf8(line).unwrap()).collect()
        };
        assert_eq!(newest(10, 1000), ["one", "two", "three", "four"]);
        assert_eq!(newest(2, 1000), ["three", "four"]);
        // "three\nfour\n" is 11 bytes: exactly there, and one byte short of it.
        assert_eq!(newest(10, 11), ["three", "four"]);
        assert_eq!(newest(10, 10), ["four"]);
        assert_eq!(newest(10, 0), Vec::<String>::new());
    }

    #[test]
    fn chat_history_append_of_nothing_does_not_create_a_file() {
        let data = temp_data_dir("chat-empty-append");
        let len = append_chat_history(&data, "jinnytty", &serde_json::json!([])).unwrap();
        assert_eq!(len, 0);
        assert!(!data.path.join("chat").join("jinnytty.jsonl").exists());
    }

    #[test]
    fn chat_history_keeps_unrecognized_json() {
        let data = temp_data_dir("chat-odd");
        let dir = data.path.join("chat");
        fs::create_dir_all(&dir).unwrap();
        let json_path = dir.join("jinnytty.json");
        let bytes = br#"{"not":"a log"}"#;
        fs::write(&json_path, bytes).unwrap();
        assert!(load_chat_history(&data, "jinnytty").unwrap().is_none());
        assert!(!json_path.exists(), "the unrecognized file is moved aside");
        let parked = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.path())
            .find(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("jinnytty.corrupt-") && name.ends_with(".json"))
            })
            .expect("unrecognized history is kept");
        assert_eq!(fs::read(parked).unwrap(), bytes);
    }
}
