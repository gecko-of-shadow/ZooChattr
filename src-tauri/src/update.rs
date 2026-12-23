//! Portable updates from GitHub Releases.
//! Downloads the zip, replaces only ZooChattr.exe next to this process, and keeps ZooChattr-data.
//!
//! Safety check before anything is installed: the link must be a ZooChattr-portable zip in this repo's
//! GitHub releases, and the zip's SHA-256 must match the `<zip>.sha256` file published next to it
//! (written by .github/workflows/release.yml). Otherwise nothing is changed.

use std::{
    fs,
    io::{self, Cursor, Read},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use sha2::{Digest, Sha256};

const REPO: &str = "gecko-of-shadow/ZooChattr";
const USER_AGENT: &str = "ZooChattr";
/// Shown (and matched by the app) when the link or the fingerprint check fails.
pub const SAFETY_CHECK_FAILED: &str = "This update didn't pass its safety check. Nothing was changed.";
/// One try a second. Closing can take a while when many chats are saved, so this is generous.
#[cfg(windows)]
const HELPER_EXIT_TRIES: u32 = 120;
/// One try a second. A virus scanner usually lets go of a fresh exe within a few seconds.
#[cfg(windows)]
const HELPER_PLACE_TRIES: u32 = 10;
/// cmd usually ends within 0.2 seconds when it refuses a script, but it took a full second once on a busy PC.
#[cfg(windows)]
const HELPER_REFUSAL_LIMIT: Duration = Duration::from_secs(2);
#[cfg(windows)]
const HELPER_REFUSED: &str =
    "Windows wouldn't run the update helper. Nothing was changed. Download the new version from Releases instead.";
/// Written beside the exe. It deletes itself when it's done.
#[cfg(windows)]
const HELPER_FILE: &str = "zoochattr-update.cmd";
/// GitHub gets this long to answer the update check, slow lines included.
const CHECK_LIMIT: Duration = Duration::from_secs(20);
/// The zip may take long on a slow line, but it may not stand still for longer than this.
const DOWNLOAD_STALL_LIMIT: Duration = Duration::from_secs(30);

/// The release file name if `url` is `https://github.com/gecko-of-shadow/ZooChattr/releases/download/<tag>/ZooChattr-portable-<version>.zip`.
/// Anything else (another host or repo, a query, `..`, odd characters) is refused.
pub fn trusted_release_zip(url: &str) -> Option<&str> {
    let prefix = format!("https://github.com/{REPO}/releases/download/");
    let rest = url.strip_prefix(prefix.as_str())?;
    let (tag, name) = rest.split_once('/')?;
    let safe = |part: &str| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'))
    };
    if !safe(tag) || !safe(name) {
        return None;
    }
    release_zip_version(name)?;
    Some(name)
}

/// The `<version>` of `ZooChattr-portable-<version>.zip` (prefix and suffix stripped once).
fn release_zip_version(name: &str) -> Option<&str> {
    let version = name.strip_prefix("ZooChattr-portable-")?.strip_suffix(".zip")?;
    (!version.is_empty()).then_some(version)
}

/// Lower-case hex SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// Reads a `sha256sum`-style line ("<64 hex>  <file name>", or just the hex). When a name is given it must be `zip_name`.
pub fn parse_fingerprint(text: &str, zip_name: &str) -> Option<String> {
    let mut parts = text.trim().split_whitespace();
    let hex = parts.next()?.to_ascii_lowercase();
    if hex.len() != 64 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    match parts.next() {
        None => Some(hex),
        Some(name) if name.trim_start_matches('*') == zip_name && parts.next().is_none() => Some(hex),
        Some(_) => None,
    }
}

fn version_parts(version: &str) -> Vec<u64> {
    version
        .trim_start_matches(['v', 'V'])
        .split(['.', '-', '+'])
        // Like parseVersion in src/lib/updates.ts: non-numeric parts are skipped, not a stop.
        .filter_map(|part| part.parse().ok())
        .collect()
}

/// True when `candidate` is a higher version than `current` (same rule as isNewerVersion in src/lib/updates.ts).
pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    let (a, b) = (version_parts(candidate), version_parts(current));
    for i in 0..a.len().max(b.len()) {
        let (left, right) = (a.get(i).copied().unwrap_or(0), b.get(i).copied().unwrap_or(0));
        if left != right {
            return left > right;
        }
    }
    false
}

/// The fingerprint file, at most 4 KB. Not there (404 / 403): the safety message. A connection problem, rate limit
/// or GitHub error: "Couldn't reach GitHub", so a hiccup isn't mistaken for a bad release.
fn fetch_fingerprint(url: &str) -> Result<String, String> {
    let response = match ureq::get(url).set("User-Agent", USER_AGENT).timeout(Duration::from_secs(30)).call() {
        Ok(response) => response,
        Err(ureq::Error::Status(404 | 403, _)) => return Err(SAFETY_CHECK_FAILED.to_string()),
        Err(ureq::Error::Status(code, _)) => return Err(format!("Couldn't reach GitHub (status {code}). Try again in a minute.")),
        Err(err) => return Err(format!("Couldn't reach GitHub: {err}")),
    };
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(4096)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Couldn't reach GitHub: {err}"))?;
    String::from_utf8(bytes).map_err(|_| SAFETY_CHECK_FAILED.to_string())
}

/// Downloads the zip and its fingerprint file; returns the zip only when they match and it is newer than this build.
fn download_checked_zip(download_url: &str) -> Result<Vec<u8>, String> {
    let zip_name = trusted_release_zip(download_url).ok_or_else(|| SAFETY_CHECK_FAILED.to_string())?;
    // Never "update" to the same or an older release.
    let version = release_zip_version(zip_name).ok_or_else(|| SAFETY_CHECK_FAILED.to_string())?;
    if !is_newer_version(version, env!("CARGO_PKG_VERSION")) {
        return Err(SAFETY_CHECK_FAILED.to_string());
    }
    let zip_bytes = http_get(download_request(download_url, DOWNLOAD_STALL_LIMIT))?;
    let text = fetch_fingerprint(&format!("{download_url}.sha256"))?;
    let expected = parse_fingerprint(&text, zip_name).ok_or_else(|| SAFETY_CHECK_FAILED.to_string())?;
    if sha256_hex(&zip_bytes) != expected {
        return Err(SAFETY_CHECK_FAILED.to_string());
    }
    Ok(zip_bytes)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub tag: String,
    pub version: String,
    pub download_url: String,
    pub notes: String,
    pub published_at: String,
}

/// Gives up after `limit`. Connecting has a limit of its own in ureq, 30 seconds unless it's set.
fn check_request(url: &str, limit: Duration) -> ureq::Request {
    ureq::AgentBuilder::new().timeout_connect(limit).timeout(limit).build().get(url)
}

/// Gives up once nothing has arrived for `stall`, however long the whole download takes.
fn download_request(url: &str, stall: Duration) -> ureq::Request {
    ureq::AgentBuilder::new().timeout_connect(stall).timeout_read(stall).timeout_write(stall).build().get(url)
}

/// `request` must carry its own time limit: ureq has none for a server that connects and then goes silent.
fn http_get(request: ureq::Request) -> Result<Vec<u8>, String> {
    let response = request
        .set("User-Agent", USER_AGENT)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|err| format!("Couldn't reach GitHub: {err}"))?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Couldn't read the response: {err}"))?;
    Ok(bytes)
}

/// Blocking: call it off the window's thread.
pub fn check_for_update() -> Result<Option<UpdateInfo>, String> {
    if !crate::verify::updates_allowed() {
        return Ok(None);
    }
    let url = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let bytes = http_get(check_request(&url, CHECK_LIMIT))?;
    let body: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|err| format!("GitHub's reply wasn't JSON: {err}"))?;
    let tag = body
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if tag.is_empty() {
        return Ok(None);
    }
    let assets = body.get("assets").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let download_url = assets
        .iter()
        .find_map(|asset| {
            let name = asset.get("name")?.as_str()?;
            if name.starts_with("ZooChattr-portable-") && name.ends_with(".zip") {
                asset.get("browser_download_url")?.as_str().map(str::to_string)
            } else {
                None
            }
        })
        .ok_or_else(|| "That release has no ZooChattr-portable zip.".to_string())?;
    Ok(Some(UpdateInfo {
        version: tag.trim_start_matches('v').to_string(),
        tag,
        download_url,
        notes: body.get("body").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
        published_at: body
            .get("published_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    }))
}

/// The update helper leaves the old exe beside the new one as a way back. Running this long proves the new one works.
const OLD_EXE_KEPT_FOR: Duration = Duration::from_secs(30);

fn remove_old_exe(exe: &Path) {
    let _ = fs::remove_file(exe.with_extension("exe.bak"));
}

/// Called at every start. A build that dies before this runs out keeps the old exe beside it.
pub fn forget_old_exe_later() {
    let Ok(exe) = std::env::current_exe() else { return };
    std::thread::spawn(move || {
        std::thread::sleep(OLD_EXE_KEPT_FOR);
        remove_old_exe(&exe);
    });
}

fn exe_dir() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|err| format!("Couldn't find this program: {err}"))?;
    exe.parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "Couldn't find this program's folder.".to_string())
}

fn find_exe_in_zip(archive: &mut zip::ZipArchive<Cursor<Vec<u8>>>) -> Result<usize, String> {
    for i in 0..archive.len() {
        let name = archive
            .by_index(i)
            .map_err(|err| err.to_string())?
            .name()
            .replace('\\', "/")
            .to_lowercase();
        if name.ends_with("zoochattr.exe") && !name.contains("data/") {
            return Ok(i);
        }
    }
    Err("The zip didn't contain ZooChattr.exe.".to_string())
}

/// Downloads the portable zip and schedules a swap of the running exe, keeping ZooChattr-data.
/// Returns once the helper is running; the process should then exit. Blocking: call it off the window's thread.
pub fn apply_update(download_url: &str) -> Result<(), String> {
    if !crate::verify::updates_allowed() {
        return Err("Updates are off in verify mode. Nothing was downloaded.".into());
    }
    // The window keeps working during the download, so Install can be clicked again.
    if INSTALLING.swap(true, Ordering::Relaxed) {
        return Err("An update is already being installed.".into());
    }
    let done = install(download_url);
    // After a success it stays set: the helper is waiting for this process to exit.
    if done.is_err() {
        INSTALLING.store(false, Ordering::Relaxed);
    }
    done
}

static INSTALLING: AtomicBool = AtomicBool::new(false);

fn install(download_url: &str) -> Result<(), String> {
    let dir = exe_dir()?;
    let exe_name = if cfg!(windows) { "ZooChattr.exe" } else { "ZooChattr" };
    let current = dir.join(exe_name);
    if !current.exists() {
        // Dev / Linux builds may be named differently.
        let fallback = std::env::current_exe().map_err(|err| err.to_string())?;
        return apply_update_to(&fallback, download_url);
    }
    apply_update_to(&current, download_url)
}

/// Single-quote a path for `sh`. An embedded `'` becomes `'\''`.
fn shell_single_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

fn apply_update_to(current_exe: &Path, download_url: &str) -> Result<(), String> {
    // Checked before any file is written: a refused update leaves everything as it was.
    let zip_bytes = download_checked_zip(download_url)?;
    install_zip(current_exe, zip_bytes, &staging_folder(std::process::id(), SystemTime::now()))
}

/// One folder per running copy. Two copies that update in the same second would empty each other's folder halfway, and
/// one of them could end up with half an exe.
fn staging_folder(process: u32, now: SystemTime) -> PathBuf {
    let stamp = now.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or_default();
    std::env::temp_dir().join(format!("zoochattr-update-{process}-{stamp}"))
}

/// Unpacks the new exe in `staging`, a temp folder of its own, and starts the swap.
fn install_zip(current_exe: &Path, zip_bytes: Vec<u8>, staging: &Path) -> Result<(), String> {
    let _ = fs::remove_dir_all(staging);
    fs::create_dir_all(staging).map_err(|err| format!("Couldn't make a temp folder: {err}"))?;
    let done = unpack_and_start_helper(current_exe, zip_bytes, staging);
    // Whether that worked or not: the folder holds a whole copy of the exe.
    let _ = fs::remove_dir_all(staging);
    done
}

fn unpack_and_start_helper(current_exe: &Path, zip_bytes: Vec<u8>, staging: &Path) -> Result<(), String> {
    let dir = current_exe
        .parent()
        .ok_or_else(|| "Couldn't find this program's folder.".to_string())?;
    let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes)).map_err(|err| format!("Couldn't open the zip: {err}"))?;
    let index = find_exe_in_zip(&mut archive)?;
    let mut file = archive.by_index(index).map_err(|err| err.to_string())?;
    let new_exe = staging.join("ZooChattr.exe.new");
    {
        let mut out = fs::File::create(&new_exe).map_err(|err| format!("Couldn't write the new exe: {err}"))?;
        io::copy(&mut file, &mut out).map_err(|err| format!("Couldn't extract the new exe: {err}"))?;
    }

    let dest_new = dir.join(format!("{}.new", current_exe.file_name().unwrap().to_string_lossy()));
    place_new_exe(&new_exe, &dest_new)?;

    if cfg!(windows) {
        write_and_spawn_windows_helper(current_exe, &dest_new)?;
    } else {
        // The script must not live in `staging`: that folder is deleted as soon as `sh` starts.
        let helper = staging.with_extension("sh");
        let script = format!(
            "#!/bin/sh\nsleep 1\nmv -f {new} {current}\nchmod +x {current}\nexec {current} &\nrm -f {helper}\n",
            new = shell_single_quote(&dest_new.display().to_string()),
            current = shell_single_quote(&current_exe.display().to_string()),
            helper = shell_single_quote(&helper.display().to_string()),
        );
        fs::write(&helper, script).map_err(|err| err.to_string())?;
        Command::new("sh")
            .arg(&helper)
            .spawn()
            .map_err(|err| format!("Couldn't start the update helper: {err}"))?;
    }
    Ok(())
}

fn place_new_exe(from: &Path, to: &Path) -> Result<(), String> {
    fs::copy(from, to).map_err(|err| format!("Couldn't place the new exe: {err}"))?;
    // On disk before the swap, so a power cut right after it can't leave a ZooChattr.exe without its contents. An error
    // here must not stop the update: only that protection is missing then.
    let _ = fs::OpenOptions::new().write(true).open(to).and_then(|file| file.sync_all());
    Ok(())
}

/// The helper's text. It holds no path: cmd reads a script in the PC's old code page (850, 437, ...), so a path with an
/// accented letter would come out as another path, and the app would close and not come back. The paths are handed
/// over in environment variables instead (see start_windows_helper), which are Unicode. Inside quotes, cmd also leaves
/// `&`, `^`, `%` and the like in them alone.
#[cfg(windows)]
fn windows_helper_script(exit_tries: u32, place_tries: u32) -> String {
    // Wait for this process to exit, swap the exe, restart, clean up. ZooChattr-data is never touched.
    // - The backup is a copy, and `move /y` replaces the exe in one step, so ZooChattr.exe is never missing, even if
    //   this script is killed partway. If the move can't happen, the old exe simply stays where it is.
    // - This script never deletes a good backup. The new app does that itself once it has run for a while, because
    //   only that proves it works (see forget_old_exe_later). A build that fails to start or dies at once is
    //   swapped back here. Rollback copies through a temp name, because a failed `copy` deletes its destination.
    // - "Is it running" is an open for append, which fails while an exe runs. Renaming wouldn't tell: a running exe
    //   CAN be renamed. The `if not exist` comes first because `>>` would create a missing file.
    // - A read-only exe would look like a running one to that check, hence the `attrib`.
    // - `ping` is the pause, about a second per count after the first. `timeout` quits at once when its input isn't a
    //   keyboard, and then the script would give up before the app has closed.
    // - `start` stops on a Windows error box for a file that isn't there, hence the checks before it.
    // - The `exit` shares a line with the `del` because cmd can't read another line from a file it has just deleted.
    format!(
        "@echo off\r\n\
         setlocal\r\n\
         set \"exe=%ZOOCHATTR_UPDATE_EXE%\"\r\n\
         set \"new=%ZOOCHATTR_UPDATE_NEW%\"\r\n\
         set \"bak=%ZOOCHATTR_UPDATE_BAK%\"\r\n\
         set \"ping=%SystemRoot%\\System32\\PING.EXE\"\r\n\
         set made_bak=\r\n\
         set tries=0\r\n\
         attrib -r \"%exe%\" >nul 2>nul\r\n\
         :wait\r\n\
         \"%ping%\" -n 2 127.0.0.1 >nul\r\n\
         if not exist \"%exe%\" goto swap\r\n\
         2>nul (>>\"%exe%\" (call )) && goto swap\r\n\
         set /a tries+=1\r\n\
         if %tries% lss {exit_tries} goto wait\r\n\
         goto restart\r\n\
         :swap\r\n\
         if not exist \"%new%\" goto restart\r\n\
         if not exist \"%exe%\" goto place\r\n\
         del /f /q \"%bak%\" 2>nul\r\n\
         copy /b /y \"%exe%\" \"%bak%\" >nul 2>nul\r\n\
         if errorlevel 1 goto restart\r\n\
         set made_bak=1\r\n\
         :place\r\n\
         set tries=0\r\n\
         :place_again\r\n\
         move /y \"%new%\" \"%exe%\" >nul 2>nul\r\n\
         if not errorlevel 1 goto placed\r\n\
         set /a tries+=1\r\n\
         if %tries% geq {place_tries} goto keep_old\r\n\
         \"%ping%\" -n 2 127.0.0.1 >nul\r\n\
         goto place_again\r\n\
         :placed\r\n\
         if not exist \"%exe%\" goto rollback\r\n\
         start \"\" \"%exe%\"\r\n\
         if errorlevel 1 goto rollback\r\n\
         \"%ping%\" -n 4 127.0.0.1 >nul\r\n\
         if not exist \"%exe%\" goto rollback\r\n\
         2>nul (>>\"%exe%\" (call )) && goto rollback\r\n\
         goto finish\r\n\
         :rollback\r\n\
         set tries=0\r\n\
         :rollback_again\r\n\
         if not exist \"%bak%\" goto restart\r\n\
         move /y \"%bak%\" \"%exe%\" >nul 2>nul\r\n\
         if not errorlevel 1 goto restart\r\n\
         set /a tries+=1\r\n\
         if %tries% geq {place_tries} goto rollback_copy\r\n\
         \"%ping%\" -n 2 127.0.0.1 >nul\r\n\
         goto rollback_again\r\n\
         :rollback_copy\r\n\
         copy /b /y \"%bak%\" \"%bak%.tmp\" >nul 2>nul\r\n\
         if errorlevel 1 goto restart\r\n\
         move /y \"%bak%.tmp\" \"%exe%\" >nul 2>nul\r\n\
         if errorlevel 1 del /f /q \"%bak%.tmp\" 2>nul\r\n\
         goto restart\r\n\
         :keep_old\r\n\
         if defined made_bak del /f /q \"%bak%\" 2>nul\r\n\
         :restart\r\n\
         if not exist \"%exe%\" goto finish\r\n\
         del /f /q \"%new%\" 2>nul\r\n\
         start \"\" \"%exe%\"\r\n\
         :finish\r\n\
         del /f /q \"%~f0\" & exit\r\n"
    )
}

/// Starts the helper and makes sure that it runs. If it doesn't, nothing half-done stays beside the exe.
#[cfg(windows)]
fn write_and_spawn_windows_helper(current_exe: &Path, new_exe: &Path) -> Result<(), String> {
    let script = windows_helper_script(HELPER_EXIT_TRIES, HELPER_PLACE_TRIES);
    // The helper asks the same way: Windows lets nobody write to an exe that runs. `append` wouldn't tell, because Rust
    // then asks for less, and Windows allows that.
    let in_use = fs::OpenOptions::new().write(true).open(current_exe).is_err();
    let started = start_windows_helper(current_exe, new_exe, &script).and_then(|mut helper| {
        // An app that runs under another name, beside the ZooChattr.exe being replaced, has to close at once. The
        // helper doesn't wait for it, and a new version that finds it still open quits again.
        if !in_use {
            return Ok(());
        }
        // cmd starts even when it then refuses to run the script. The app would close now and not come back. A helper
        // that works can't have ended this soon, because it waits for the app to let go of its exe.
        std::thread::sleep(HELPER_REFUSAL_LIMIT);
        match helper.try_wait() {
            Ok(Some(_)) => Err(HELPER_REFUSED.to_string()),
            _ => Ok(()),
        }
    });
    if started.is_err() {
        let _ = fs::remove_file(current_exe.with_file_name(HELPER_FILE));
        let _ = fs::remove_file(new_exe);
    }
    started
}

/// `path` without a leading `\\?\`: cmd can't run a script through such a path. The app has one when another program
/// started it that way.
#[cfg(windows)]
fn plain_path(path: &Path) -> PathBuf {
    let Some(text) = path.to_str() else { return path.to_path_buf() };
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}").into();
    }
    text.strip_prefix(r"\\?\").unwrap_or(text).into()
}

#[cfg(windows)]
fn start_windows_helper(current_exe: &Path, new_exe: &Path, script: &str) -> Result<std::process::Child, String> {
    use std::{os::windows::process::CommandExt, process::Stdio};
    /// The helper gets a console without a window.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let helper = current_exe.with_file_name(HELPER_FILE);
    fs::write(&helper, script).map_err(|err| format!("Couldn't write the update helper: {err}"))?;
    // cmd fills in the variable itself and runs the file as one quoted name. Any path put on this line directly would
    // be split at a `&`, and `start` can't run a script from such a folder at all. /D and /V:OFF: no autorun commands,
    // and `!` stays a normal character, whatever this PC's cmd settings are.
    Command::new("cmd")
        .raw_arg("/D /E:ON /V:OFF /S /C \"\"%ZOOCHATTR_UPDATE_HELPER%\"\"")
        .env("ZOOCHATTR_UPDATE_HELPER", plain_path(&helper))
        .env("ZOOCHATTR_UPDATE_EXE", current_exe)
        .env("ZOOCHATTR_UPDATE_NEW", new_exe)
        .env("ZOOCHATTR_UPDATE_BAK", current_exe.with_extension("exe.bak"))
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| format!("Couldn't start the update helper: {err}"))
}

#[cfg(not(windows))]
fn write_and_spawn_windows_helper(_current_exe: &Path, _new_exe: &Path) -> Result<(), String> {
    Err("Windows-only helper".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-0.6.0.zip";

    #[test]
    fn accepts_only_this_repos_portable_zip() {
        assert_eq!(trusted_release_zip(GOOD), Some("ZooChattr-portable-0.6.0.zip"));
        for bad in [
            "http://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-0.6.0.zip",
            "https://github.com/someone-else/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-0.6.0.zip",
            "https://github.com.example.test/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-0.6.0.zip",
            "https://example.test/https://github.com/gecko-of-shadow/ZooChattr/releases/download/v1/ZooChattr-portable-1.zip",
            "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-0.6.0.zip?x=1",
            "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-0.6.0.zip#a",
            "https://github.com/gecko-of-shadow/ZooChattr/releases/download/../ZooChattr-portable-0.6.0.zip",
            "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/sub/ZooChattr-portable-0.6.0.zip",
            "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-.zip",
            "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/Other-0.6.0.zip",
            "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-0.6.0.exe",
            "https://user@github.com/gecko-of-shadow/ZooChattr/releases/download/v0.6.0/ZooChattr-portable-0.6.0.zip",
            "",
        ] {
            assert_eq!(trusted_release_zip(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_newer_versions_count() {
        assert!(is_newer_version("0.6.0", "0.5.0"));
        assert!(is_newer_version("v1.0", "0.9.9"));
        assert!(is_newer_version("0.5.1", "0.5.0"));
        assert!(!is_newer_version("0.5.0", "0.5.0"));
        assert!(!is_newer_version("0.4.9", "0.5.0"));
        assert!(!is_newer_version("..", "0.5.0"));
        // Same answer as isNewerVersion in src/lib/updates.test.ts.
        assert!(is_newer_version("0.6.0-beta.2", "0.6.0"));
    }

    #[test]
    fn version_comes_from_the_checked_name() {
        assert_eq!(release_zip_version("ZooChattr-portable-0.6.0.zip"), Some("0.6.0"));
        assert_eq!(release_zip_version("ZooChattr-portable-ZooChattr-portable-9.zip"), Some("ZooChattr-portable-9"));
        assert_eq!(release_zip_version("ZooChattr-portable-1.zip.zip"), Some("1.zip"));
        let doubled = "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v9/ZooChattr-portable-ZooChattr-portable-0.zip";
        assert_eq!(download_checked_zip(doubled), Err(SAFETY_CHECK_FAILED.to_string()));
    }

    #[test]
    fn refuses_a_release_that_isnt_newer() {
        let older = "https://github.com/gecko-of-shadow/ZooChattr/releases/download/v0.0.1/ZooChattr-portable-0.0.1.zip";
        assert_eq!(download_checked_zip(older), Err(SAFETY_CHECK_FAILED.to_string()));
    }

    #[test]
    fn sha256_matches_known_values() {
        // FIPS 180-2 test vectors.
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn reads_fingerprint_files() {
        let hex = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let name = "ZooChattr-portable-0.6.0.zip";
        assert_eq!(parse_fingerprint(&format!("{hex}  {name}\n"), name).as_deref(), Some(hex));
        assert_eq!(parse_fingerprint(&format!("{hex} *{name}"), name).as_deref(), Some(hex));
        assert_eq!(parse_fingerprint(&hex.to_uppercase(), name).as_deref(), Some(hex));
        assert_eq!(parse_fingerprint(&format!("{hex}  ZooChattr-portable-0.5.0.zip"), name), None);
        assert_eq!(parse_fingerprint(&hex[..63], name), None);
        assert_eq!(parse_fingerprint("not a hash", name), None);
        assert_eq!(parse_fingerprint("", name), None);
        assert_eq!(parse_fingerprint(&format!("{hex}  {name} extra"), name), None);
    }

    /// Dry run against files written by the release workflow's fingerprint step:
    /// `$env:ZOO_DRYRUN_ZIP = "...\ZooChattr-portable-x.zip"; cargo test -- --ignored`
    #[test]
    #[ignore]
    fn matches_a_release_fingerprint_file() {
        let zip = std::env::var("ZOO_DRYRUN_ZIP").expect("set ZOO_DRYRUN_ZIP to a zip with a .sha256 next to it");
        let name = Path::new(&zip).file_name().unwrap().to_string_lossy().to_string();
        let bytes = fs::read(&zip).unwrap();
        let text = fs::read_to_string(format!("{zip}.sha256")).unwrap();
        assert_eq!(parse_fingerprint(&text, &name), Some(sha256_hex(&bytes)));
        let mut tampered = bytes.clone();
        tampered.push(0);
        assert_ne!(parse_fingerprint(&text, &name), Some(sha256_hex(&tampered)));
    }

    #[test]
    fn refuses_untrusted_links_before_downloading() {
        assert_eq!(
            download_checked_zip("https://example.test/ZooChattr-portable-0.6.0.zip"),
            Err(SAFETY_CHECK_FAILED.to_string())
        );
    }

    /// A server that takes the connection, sends `answer`, and then says nothing more.
    fn silent_server(answer: &'static [u8]) -> String {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.write_all(answer).unwrap();
            // Held open for longer than any test waits.
            std::thread::sleep(Duration::from_secs(60));
        });
        url
    }

    #[test]
    fn a_server_that_goes_silent_does_not_hold_the_check() {
        let started = std::time::Instant::now();
        let limit = Duration::from_millis(300);
        for answer in [&b""[..], b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{\"tag"] {
            assert!(http_get(check_request(&silent_server(answer), limit)).is_err());
            assert!(http_get(download_request(&silent_server(answer), limit)).is_err());
        }
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_refused_update_can_be_tried_again() {
        let untrusted = "https://example.test/ZooChattr-portable-9.0.0.zip";
        for _ in 0..2 {
            assert_eq!(apply_update(untrusted), Err(SAFETY_CHECK_FAILED.to_string()));
        }
    }
}

/// Runs the real helper text on fake exes in temp folders, started the same way the app starts it.
/// The fakes have a name only this test uses, so cleanup can't reach anything else. Nothing here opens a
/// window: these tests run on PCs where someone is working.
#[cfg(all(test, windows))]
mod swap_tests {
    use super::*;
    use std::os::windows::{fs::OpenOptionsExt, process::CommandExt};
    use std::process::{Child, Stdio};
    use std::sync::OnceLock;
    use std::thread::sleep;
    use std::time::Instant;

    /// Bytes after the end of an exe don't stop it running, so this is how a fake is told to end at once.
    const EXITS_AT_ONCE: &[u8] = b"exits at once";
    /// Stays open when started with nothing to do, so a start can be seen. With a number it runs for that many seconds.
    /// A Windows tool such as cmd would do too, but Windows opens a terminal window for each of those the helper starts.
    const FAKE_APP: &str = r#"
        #![windows_subsystem = "windows"]
        fn main() {
            let seconds = std::env::args().nth(1).and_then(|text| text.parse().ok());
            let me = std::fs::read(std::env::current_exe().unwrap()).unwrap();
            if seconds.is_none() && me.ends_with(b"exits at once") {
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(seconds.unwrap_or(300)));
        }
    "#;

    /// The fake app's exe, built once per run.
    fn fake_app() -> &'static [u8] {
        static EXE: OnceLock<Vec<u8>> = OnceLock::new();
        EXE.get_or_init(|| {
            let dir = std::env::temp_dir().join(format!("zc-fake-app-{}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            let (source, exe) = (dir.join("fake.rs"), dir.join("fake.exe"));
            fs::write(&source, FAKE_APP).unwrap();
            let built = quiet("rustc").arg("-o").arg(&exe).arg(&source).output().unwrap();
            assert!(built.status.success(), "{}", String::from_utf8_lossy(&built.stderr));
            let bytes = fs::read(&exe).unwrap();
            let _ = fs::remove_dir_all(&dir);
            bytes
        })
    }

    /// A command that never opens a console window.
    fn quiet(program: impl AsRef<std::ffi::OsStr>) -> Command {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut command = Command::new(program);
        command.creation_flags(CREATE_NO_WINDOW);
        command
    }

    struct Rig {
        dir: PathBuf,
        current: PathBuf,
        new: PathBuf,
        bak: PathBuf,
        helper: PathBuf,
        image: String,
        old_bytes: Vec<u8>,
        new_bytes: Vec<u8>,
        helper_process: std::cell::RefCell<Option<Child>>,
    }

    impl Rig {
        fn new(case: &str) -> Self {
            Self::in_folder(case, "app")
        }

        fn in_folder(case: &str, folder: &str) -> Self {
            let pid = std::process::id();
            let root = std::env::temp_dir().join(format!("zc-swap-test-{pid}-{case}"));
            let _ = fs::remove_dir_all(&root);
            let dir = root.join(folder);
            fs::create_dir_all(&dir).unwrap();
            let image = format!("zcfake{pid}{case}.exe");
            let current = dir.join(&image);
            let new = dir.join(format!("{image}.new"));
            fs::write(&current, fake_app()).unwrap();
            // Runs the same way but is a different file.
            fs::write(&new, [fake_app(), b"new build"].concat()).unwrap();
            Rig {
                bak: current.with_extension("exe.bak"),
                helper: dir.join("zoochattr-update.cmd"),
                old_bytes: fs::read(&current).unwrap(),
                new_bytes: fs::read(&new).unwrap(),
                dir: root,
                current,
                new,
                image,
                helper_process: Default::default(),
            }
        }

        /// The fake app, running for about `seconds`.
        fn run_old_app(&self, seconds: u32) -> Child {
            quiet(&self.current)
                .arg(seconds.to_string())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap()
        }

        fn start_helper(&self, exit_tries: u32, place_tries: u32) {
            let script = windows_helper_script(exit_tries, place_tries);
            assert!(script.is_ascii(), "cmd would misread anything else");
            let child = start_windows_helper(&self.current, &self.new, &script).unwrap();
            self.helper_process.replace(Some(child));
        }

        fn wait_for_helper(&self, seconds: u64) {
            let deadline = Instant::now() + Duration::from_secs(seconds);
            while self.helper.exists() {
                assert!(Instant::now() < deadline, "the helper never finished");
                sleep(Duration::from_millis(100));
            }
            // The last line deletes the file, then a restarted app can take a moment to show up.
            sleep(Duration::from_millis(700));
        }

        fn app_running(&self) -> bool {
            let out = quiet("tasklist")
                .args(["/FI", &format!("IMAGENAME eq {}", self.image), "/NH"])
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).contains(&self.image)
        }

        fn assert_old_kept(&self) {
            assert!(fs::read(&self.current).unwrap() == self.old_bytes, "the old exe must still be there, unchanged");
            assert!(!self.bak.exists(), "nothing should be left aside");
        }

        fn assert_swapped(&self) {
            assert!(fs::read(&self.current).unwrap() == self.new_bytes, "the new exe must be in place");
            assert!(fs::read(&self.bak).unwrap() == self.old_bytes, "the old exe stays until the new app removes it");
            assert!(!self.new.exists(), "the .new file was moved");
            assert!(self.app_running(), "the new app should be running");
        }

        fn make_new_exit_at_once(&mut self) {
            self.new_bytes = [fake_app(), EXITS_AT_ONCE].concat();
            fs::write(&self.new, &self.new_bytes).unwrap();
        }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            let _ = quiet("taskkill").args(["/F", "/IM", &self.image]).output();
            // A failed test can leave its helper waiting.
            if let Some(mut helper) = self.helper_process.take() {
                let _ = helper.kill();
                let _ = helper.wait();
            }
            // A killed fake lets go of its file a moment later.
            for _ in 0..25 {
                sleep(Duration::from_millis(200));
                if fs::remove_dir_all(&self.dir).is_ok() || !self.dir.exists() {
                    break;
                }
            }
        }
    }

    #[test]
    fn swaps_and_cleans_up() {
        let rig = Rig::new("plain");
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn waits_for_the_app_to_close() {
        let rig = Rig::new("waits");
        let mut app = rig.run_old_app(5);
        rig.start_helper(30, 3);
        sleep(Duration::from_secs(3));
        // A running exe can be renamed on Windows, so this fails if the helper doesn't really wait.
        rig.assert_old_kept();
        assert!(rig.helper.exists());
        app.wait().unwrap();
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn gives_up_when_the_app_never_closes() {
        let rig = Rig::new("stuck");
        let mut app = rig.run_old_app(40);
        rig.start_helper(3, 3);
        rig.wait_for_helper(20);
        rig.assert_old_kept();
        let _ = app.kill();
        let _ = app.wait();
    }

    #[test]
    fn a_missing_new_exe_leaves_the_old_one_running() {
        let rig = Rig::new("missing");
        fs::remove_file(&rig.new).unwrap();
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        rig.assert_old_kept();
        assert!(rig.app_running(), "the old app should be restarted");
    }

    #[test]
    fn a_new_exe_that_stays_locked_puts_the_old_one_back() {
        let rig = Rig::new("locked");
        let hold = fs::OpenOptions::new().read(true).share_mode(0).open(&rig.new).unwrap();
        rig.start_helper(10, 2);
        rig.wait_for_helper(20);
        drop(hold);
        rig.assert_old_kept();
        assert!(rig.app_running(), "the old app should be restarted");
    }

    #[test]
    fn a_new_exe_locked_for_a_moment_still_goes_in() {
        let rig = Rig::new("brief");
        let hold = fs::OpenOptions::new().read(true).share_mode(0).open(&rig.new).unwrap();
        rig.start_helper(10, 10);
        sleep(Duration::from_millis(2500));
        // Retrying: the app must still be there the whole time, in case something stops the helper now.
        assert!(fs::read(&rig.current).unwrap() == rig.old_bytes);
        drop(hold);
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn a_new_exe_that_dies_at_once_puts_the_old_one_back() {
        let mut rig = Rig::new("dies");
        rig.make_new_exit_at_once();
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        rig.assert_old_kept();
        assert!(rig.app_running(), "the old app should be restarted");
    }

    #[test]
    fn a_new_exe_windows_refuses_to_run_puts_the_old_one_back() {
        let rig = Rig::new("denied");
        // S-1-1-0 is Everyone, under any Windows language.
        let deny = quiet("icacls").args([rig.new.as_os_str(), "/deny".as_ref(), "*S-1-1-0:(X)".as_ref()]).output().unwrap();
        assert!(deny.status.success());
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        rig.assert_old_kept();
        assert!(rig.app_running(), "the old app should be restarted");
    }

    #[test]
    fn a_locked_backup_is_still_copied_back() {
        let mut rig = Rig::new("lockedbak");
        rig.make_new_exit_at_once();
        let bak = rig.bak.clone();
        // Grabs the backup as soon as it appears, the way a scanner would: reading, no delete sharing.
        let holder = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(15);
            while Instant::now() < deadline {
                if let Ok(file) = fs::OpenOptions::new().read(true).share_mode(1 | 2).open(&bak) {
                    sleep(Duration::from_secs(12));
                    drop(file);
                    return;
                }
                sleep(Duration::from_millis(5));
            }
        });
        rig.start_helper(10, 2);
        rig.wait_for_helper(20);
        assert!(fs::read(&rig.current).unwrap() == rig.old_bytes, "the old exe must be back");
        assert!(rig.app_running(), "the old app should be restarted");
        holder.join().unwrap();
    }

    #[test]
    fn a_backup_that_cant_be_read_leaves_both_files() {
        let mut rig = Rig::new("nobak");
        rig.make_new_exit_at_once();
        let bak = rig.bak.clone();
        let holder = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(15);
            while Instant::now() < deadline {
                if let Ok(file) = fs::OpenOptions::new().read(true).share_mode(0).open(&bak) {
                    sleep(Duration::from_secs(10));
                    drop(file);
                    return;
                }
                sleep(Duration::from_millis(5));
            }
        });
        rig.start_helper(10, 2);
        rig.wait_for_helper(20);
        holder.join().unwrap();
        assert!(fs::read(&rig.current).unwrap() == rig.new_bytes, "nothing could be put back, and nothing was lost");
        assert!(fs::read(&rig.bak).unwrap() == rig.old_bytes);
    }

    #[test]
    fn a_read_only_exe_still_updates() {
        let rig = Rig::new("readonly");
        let mut read_only = fs::metadata(&rig.current).unwrap().permissions();
        read_only.set_readonly(true);
        fs::set_permissions(&rig.current, read_only).unwrap();
        rig.start_helper(4, 3);
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn a_failed_swap_keeps_a_backup_it_did_not_make() {
        let rig = Rig::new("notours");
        fs::rename(&rig.current, &rig.bak).unwrap();
        let hold = fs::OpenOptions::new().read(true).share_mode(0).open(&rig.new).unwrap();
        rig.start_helper(10, 2);
        rig.wait_for_helper(20);
        drop(hold);
        assert!(fs::read(&rig.bak).unwrap() == rig.old_bytes, "the only copy of the old exe must stay");
        assert!(rig.new.exists());
    }

    #[test]
    fn a_stuck_old_exe_is_left_alone() {
        let rig = Rig::new("nomove");
        // Open for writing is allowed, so the "has it closed" check passes, but it can't be renamed.
        let hold = fs::OpenOptions::new().read(true).share_mode(1 | 2).open(&rig.current).unwrap();
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        drop(hold);
        rig.assert_old_kept();
    }

    #[test]
    fn an_old_bak_from_before_does_not_get_in_the_way() {
        let rig = Rig::new("stale");
        fs::write(&rig.bak, b"left over").unwrap();
        let mut read_only = fs::metadata(&rig.bak).unwrap().permissions();
        read_only.set_readonly(true);
        fs::set_permissions(&rig.bak, read_only).unwrap();
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn the_new_app_removes_only_the_backup() {
        let rig = Rig::new("forget");
        fs::write(&rig.bak, b"old").unwrap();
        remove_old_exe(&rig.current);
        assert!(!rig.bak.exists());
        assert!(rig.current.exists());
        assert!(rig.new.exists());
        remove_old_exe(&rig.current);
    }

    /// Updates once in a folder with this name.
    fn updates_in(case: &str, folder: &str) {
        let rig = Rig::in_folder(case, folder);
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn percent_signs_spaces_and_brackets_in_the_folder_work() {
        updates_in("odd", "100% zoo (test)");
    }

    #[test]
    fn accented_letters_in_the_folder_work() {
        updates_in("accent", "Zoë çhät à la ñ");
    }

    #[test]
    fn letters_outside_the_old_code_pages_work() {
        updates_in("script", "Žoo 動物園 Зоо 🦎");
    }

    #[test]
    fn characters_with_a_meaning_in_cmd_work() {
        updates_in("cmdchars", "a & b ^ c %PATH% !d!");
        updates_in("nospace", "a&b^(c);d,e=f'g`h+i@j#k$l~m[n]{o}");
    }

    #[test]
    fn a_path_in_the_long_form_works() {
        let mut rig = Rig::new("longform");
        // What the app sees as its own path when another program started it that way.
        for path in [&mut rig.current, &mut rig.new] {
            *path = format!(r"\\?\{}", path.display()).into();
        }
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn cmd_gets_the_plain_form_of_a_path() {
        for (path, plain) in [
            (r"\\?\C:\Zoé & Max\zoochattr-update.cmd", r"C:\Zoé & Max\zoochattr-update.cmd"),
            (r"\\?\UNC\server\share\Zoo\zoochattr-update.cmd", r"\\server\share\Zoo\zoochattr-update.cmd"),
            (r"C:\Zoo\zoochattr-update.cmd", r"C:\Zoo\zoochattr-update.cmd"),
            (r"\\server\share\Zoo\zoochattr-update.cmd", r"\\server\share\Zoo\zoochattr-update.cmd"),
        ] {
            assert_eq!(plain_path(Path::new(path)).as_os_str(), plain);
        }
    }

    /// Takes this right away from everyone: S-1-1-0 is Everyone, under any Windows language.
    fn deny_everyone(path: &Path, right: &str) {
        let rule = format!("*S-1-1-0:({right})");
        let done = quiet("icacls").arg(path).args(["/deny", &rule]).output().unwrap();
        assert!(done.status.success());
    }

    #[test]
    fn a_helper_that_windows_refuses_to_run_is_an_error() {
        let rig = Rig::new("refused");
        let mut app = rig.run_old_app(10);
        // It can be written but not read. cmd starts, says "Access is denied" to nobody, and ends.
        fs::write(&rig.helper, "").unwrap();
        deny_everyone(&rig.helper, "RD");
        let started = write_and_spawn_windows_helper(&rig.current, &rig.new);
        assert_eq!(started, Err(HELPER_REFUSED.to_string()), "the app would close now, and not come back");
        rig.assert_old_kept();
        assert!(!rig.new.exists(), "the .new file must not stay behind");
        assert!(!rig.helper.exists(), "the script must not stay behind");
        let _ = app.kill();
        let _ = app.wait();
    }

    #[test]
    fn a_helper_that_cant_be_written_leaves_no_new_exe() {
        let rig = Rig::new("unwritten");
        fs::create_dir(&rig.helper).unwrap();
        assert!(write_and_spawn_windows_helper(&rig.current, &rig.new).is_err());
        rig.assert_old_kept();
        assert!(!rig.new.exists(), "the .new file must not stay behind");
    }

    #[test]
    fn an_app_under_another_name_closes_at_once() {
        // It runs as "ZooChattr (2).exe", say, beside the ZooChattr.exe that gets replaced. Nothing runs that one, so
        // the helper starts the new version after a second, and it quits again if the app is still open.
        let rig = Rig::new("othername");
        assert_eq!(write_and_spawn_windows_helper(&rig.current, &rig.new), Ok(()));
        // The app closes now. That has to be before the swap.
        rig.assert_old_kept();
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn a_working_helper_is_not_taken_for_a_refused_one() {
        let rig = Rig::in_folder("working", "Zoé & Max ^ 100% (été)");
        let mut app = rig.run_old_app(5);
        assert_eq!(write_and_spawn_windows_helper(&rig.current, &rig.new), Ok(()));
        rig.assert_old_kept();
        app.wait().unwrap();
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    /// How many bytes this PC has written to the drive that holds `path`. None where Windows doesn't count them.
    fn written_to_drive(path: &Path) -> Option<u64> {
        use std::{ffi::c_void, os::windows::io::AsRawHandle, ptr::null_mut};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn DeviceIoControl(
                device: *mut c_void,
                code: u32,
                input: *mut c_void,
                input_size: u32,
                output: *mut c_void,
                output_size: u32,
                returned: *mut u32,
                overlapped: *mut c_void,
            ) -> i32;
        }
        const IOCTL_DISK_PERFORMANCE: u32 = 0x0007_0020;
        let letter = path.to_str()?.get(..2)?;
        let drive = fs::OpenOptions::new().access_mode(0).open(format!(r"\\.\{letter}")).ok()?;
        // Room for a DISK_PERFORMANCE. Its second number is BytesWritten.
        let mut counts = [0u64; 11];
        let (size, mut returned) = (size_of_val(&counts) as u32, 0);
        let (device, output) = (drive.as_raw_handle(), counts.as_mut_ptr().cast());
        let ok = unsafe {
            DeviceIoControl(device, IOCTL_DISK_PERFORMANCE, null_mut(), 0, output, size, &mut returned, null_mut())
        };
        (ok != 0).then_some(counts[1])
    }

    #[test]
    fn the_new_exe_is_on_the_drive_before_the_swap() {
        let rig = Rig::new("flushed");
        // Big, so that what other programs write meanwhile can't pass for it, and of a kind no drive can squeeze.
        let mut number = 0x9e37_79b9_7f4a_7c15_u64;
        let mut build = Vec::new();
        while build.len() < 16 * 1024 * 1024 {
            number ^= number << 13;
            number ^= number >> 7;
            number ^= number << 17;
            build.extend_from_slice(&number.to_le_bytes());
        }
        let unpacked = rig.dir.join("unpacked.exe");
        fs::write(&unpacked, &build).unwrap();
        let Some(before) = written_to_drive(&rig.dir) else { return };
        place_new_exe(&unpacked, &rig.new).unwrap();
        let written = written_to_drive(&rig.dir).unwrap() - before;
        assert!(written >= build.len() as u64, "a power cut would lose it: only {written} bytes are on the drive");
        assert!(fs::read(&rig.new).unwrap() == build);
    }

    #[test]
    fn a_new_exe_that_cant_be_flushed_is_still_placed() {
        let rig = Rig::new("unflushed");
        // The copy is read-only as well, so it can't be opened for writing.
        let mut read_only = fs::metadata(&rig.new).unwrap().permissions();
        read_only.set_readonly(true);
        fs::set_permissions(&rig.new, read_only).unwrap();
        let placed = rig.dir.join("placed.exe");
        assert_eq!(place_new_exe(&rig.new, &placed), Ok(()));
        assert!(fs::read(&placed).unwrap() == rig.new_bytes);
    }

    /// A release zip with this exe in it.
    fn release_zip(exe: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("ZooChattr-portable/ZooChattr.exe", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(exe).unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn two_copies_that_update_at_the_same_moment_use_different_temp_folders() {
        let now = SystemTime::now();
        assert_ne!(staging_folder(4100, now), staging_folder(4104, now));
    }

    #[test]
    fn a_failed_install_leaves_nothing_in_the_temp_folder() {
        let rig = Rig::new("nowrite");
        fs::remove_file(&rig.new).unwrap();
        // Like Program Files: a folder where no file may be added.
        deny_everyone(rig.current.parent().unwrap(), "WD");
        let staging = rig.dir.join("staging");
        let failed = install_zip(&rig.current, release_zip(&rig.new_bytes), &staging).unwrap_err();
        assert!(failed.starts_with("Couldn't place the new exe"), "{failed}");
        assert!(!staging.exists(), "a whole copy of the exe stays behind after every try");
        rig.assert_old_kept();
    }

    #[test]
    fn a_whole_install_swaps_the_exe_and_tidies_up() {
        let rig = Rig::in_folder("whole", "Zoé & Max ^ 100% (été)");
        fs::remove_file(&rig.new).unwrap();
        let mut app = rig.run_old_app(5);
        let staging = rig.dir.join("staging");
        assert_eq!(install_zip(&rig.current, release_zip(&rig.new_bytes), &staging), Ok(()));
        assert!(!staging.exists());
        rig.assert_old_kept();
        app.wait().unwrap();
        rig.wait_for_helper(20);
        rig.assert_swapped();
    }

    #[test]
    fn a_rollback_works_in_such_a_folder_too() {
        let mut rig = Rig::in_folder("oddback", "Zoë & 動物^園");
        rig.make_new_exit_at_once();
        rig.start_helper(10, 3);
        rig.wait_for_helper(20);
        rig.assert_old_kept();
        assert!(rig.app_running(), "the old app should be restarted");
    }
}
