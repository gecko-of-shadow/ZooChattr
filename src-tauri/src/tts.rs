//! Text to speech with Google Cloud Text-to-Speech Chirp 3 HD voices (ported from Curlytail,
//! `specs/tts-chirp3hd.md` there).
//!
//! The API key lives in the OS credential store (see `secrets.rs`) and never goes back to a page:
//! the pages only ask whether a key is saved, hand over a newly typed key to be checked and saved,
//! and ask for speech. Google's reply audio (base64 MP3) goes to the page as is.
//!
//! - The key is sent only in the `X-Goog-Api-Key` header, never in the URL.
//! - No result text ever holds the key (Google's message is redacted) or the chat text.
//! - `pitch` is never sent (Chirp 3 HD does not support it). `speakingRate` is clamped to 0.25..2.0.
//! - Reads of Google's reply stop at 4 MB.

use serde::Serialize;
use std::io::Read;
use std::sync::Mutex;
use std::time::Duration;

pub const ENDPOINT: &str = "https://texttospeech.googleapis.com/v1/text:synthesize";
const LANGUAGE_CODE: &str = "en-US";
const MIN_RATE: f64 = 0.25;
const MAX_RATE: f64 = 2.0;
const MAX_RESPONSE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_DETAIL_CHARS: usize = 160;
const MAX_REASON_CHARS: usize = 64;
const MAX_TEXT_CHARS: usize = 1000;
/// Spoken by a key check: a short clip, so a check costs next to nothing.
pub const CHECK_TEXT: &str = "ZooChattr voice ready";
pub const CHECK_VOICE: &str = "Aoede";

/// The 30 `en-US` Chirp 3 HD voices. Must match `src/lib/tts/voices.ts`.
pub const VOICES: [&str; 30] = [
    "Achernar", "Achird", "Algenib", "Algieba", "Alnilam", "Aoede", "Autonoe", "Callirrhoe", "Charon", "Despina",
    "Enceladus", "Erinome", "Fenrir", "Gacrux", "Iapetus", "Kore", "Laomedeia", "Leda", "Orus", "Puck",
    "Pulcherrima", "Rasalgethi", "Sadachbia", "Sadaltager", "Schedar", "Sulafat", "Umbriel", "Vindemiatrix",
    "Zephyr", "Zubenelgenubi",
];

/// What a synthesize call gave. Sent to the page as `{ kind: ..., ... }`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Outcome {
    /// `audio` is Google's base64 MP3.
    #[serde(rename_all = "camelCase")]
    Ok { audio: String },
    /// No key is saved.
    #[serde(rename_all = "camelCase")]
    NoKey,
    /// 401 / 403, or a key refused before any call (status 0).
    #[serde(rename_all = "camelCase")]
    Unauthorized { status: u16, detail: String, reason: Option<String> },
    #[serde(rename_all = "camelCase")]
    RateLimited { retry_after: Option<u64> },
    /// `status` is `None` when Google was not reached.
    #[serde(rename_all = "camelCase")]
    Error { status: Option<u16>, detail: String, reason: Option<String> },
}

/// The saved key, read from the credential store once. Cleared by a save or a remove.
static KEY_CACHE: Mutex<Option<Option<String>>> = Mutex::new(None);

fn cached_key() -> Result<Option<String>, String> {
    let mut cache = KEY_CACHE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(value) = cache.as_ref() {
        return Ok(value.clone());
    }
    let loaded = crate::secrets::load_tts_key()?;
    *cache = Some(loaded.clone());
    Ok(loaded)
}

fn set_cached_key(value: Option<String>) {
    *KEY_CACHE.lock().unwrap_or_else(|p| p.into_inner()) = Some(value);
}

/// True only when every character is printable ASCII without the space. A Google API key never
/// has another character.
pub fn has_only_key_characters(key: &str) -> bool {
    !key.is_empty() && key.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

pub fn is_voice(short_name: &str) -> bool {
    VOICES.contains(&short_name)
}

pub fn full_voice_name(short_name: &str) -> String {
    format!("{LANGUAGE_CODE}-Chirp3-HD-{short_name}")
}

/// Request body. Never has `pitch`.
pub fn request_body(text: &str, voice: &str, rate: f64) -> serde_json::Value {
    let rate = if rate.is_finite() { rate.clamp(MIN_RATE, MAX_RATE) } else { 1.0 };
    serde_json::json!({
        "input": { "text": text },
        "voice": { "languageCode": LANGUAGE_CODE, "name": full_voice_name(voice) },
        "audioConfig": { "audioEncoding": "MP3", "speakingRate": rate },
    })
}

/// Google's `error.message`, with the key replaced and cut to a short line.
pub fn safe_detail(body: &str, key: &str, fallback: &str) -> String {
    let message = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v.get("error")?.get("message")?.as_str().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty());
    let Some(message) = message else { return fallback.to_string() };
    let redacted = if key.is_empty() { message } else { message.replace(key, "[redacted]") };
    redacted.chars().take(MAX_DETAIL_CHARS).collect()
}

/// Google's `ErrorInfo.reason` (e.g. `API_KEY_INVALID`). Only `A-Z`, `0-9`, `_` pass.
pub fn error_reason(body: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    let details = value.get("error")?.get("details")?.as_array()?;
    let info = details.iter().find(|item| {
        item.get("@type").and_then(|t| t.as_str()).is_some_and(|t| t.ends_with("google.rpc.ErrorInfo"))
    })?;
    let reason = info.get("reason")?.as_str()?;
    let ok = !reason.is_empty()
        && reason.len() <= MAX_REASON_CHARS
        && reason.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_');
    ok.then(|| reason.to_string())
}

/// Reads a success body: `audioContent` must be non-empty base64.
pub fn parse_success(status: u16, body: &str) -> Outcome {
    let audio = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v.get("audioContent")?.as_str().map(str::to_string))
        .unwrap_or_default();
    if audio.trim().is_empty() {
        return Outcome::Error { status: Some(status), detail: "Missing audioContent".into(), reason: None };
    }
    let base64_ok = audio.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
    if !base64_ok {
        return Outcome::Error { status: Some(status), detail: "Invalid audio encoding".into(), reason: None };
    }
    Outcome::Ok { audio }
}

/// Maps an HTTP answer to an outcome.
pub fn classify(status: u16, body: &str, retry_after: Option<&str>, key: &str) -> Outcome {
    match status {
        200..=299 => parse_success(status, body),
        401 | 403 => Outcome::Unauthorized {
            status,
            detail: safe_detail(body, key, "API key rejected"),
            reason: error_reason(body),
        },
        429 => Outcome::RateLimited {
            retry_after: retry_after.and_then(|h| h.trim().parse::<u64>().ok()).filter(|s| *s > 0),
        },
        _ => Outcome::Error {
            status: Some(status),
            detail: safe_detail(body, key, &format!("HTTP {status}")),
            reason: error_reason(body),
        },
    }
}

fn read_capped(response: ureq::Response) -> Option<String> {
    let mut buf = Vec::new();
    let read = response.into_reader().take(MAX_RESPONSE_BYTES + 1).read_to_end(&mut buf).ok()?;
    if read as u64 > MAX_RESPONSE_BYTES {
        return None;
    }
    String::from_utf8(buf).ok()
}

/// One synthesize call with `key`. Blocking: call it off the main thread.
pub fn synthesize(endpoint: &str, key: &str, text: &str, voice: &str, rate: f64) -> Outcome {
    let key = key.trim();
    if key.is_empty() {
        return Outcome::Unauthorized { status: 0, detail: "API key is empty".into(), reason: None };
    }
    if !has_only_key_characters(key) {
        return Outcome::Unauthorized { status: 0, detail: "API key has a character that is not allowed".into(), reason: None };
    }
    let text = text.trim();
    if text.is_empty() {
        return Outcome::Error { status: None, detail: "Empty text".into(), reason: None };
    }
    let text: String = text.chars().take(MAX_TEXT_CHARS).collect();
    if !is_voice(voice) {
        return Outcome::Error { status: None, detail: "Unknown voice".into(), reason: None };
    }
    if !endpoint.starts_with("https://") && !cfg!(test) {
        return Outcome::Error { status: None, detail: "Endpoint must use https".into(), reason: None };
    }
    let result = ureq::post(endpoint)
        .set("X-Goog-Api-Key", key)
        .set("Content-Type", "application/json; charset=utf-8")
        .timeout(Duration::from_secs(20))
        .send_string(&request_body(&text, voice, rate).to_string());
    let response = match result {
        Ok(response) => response,
        Err(ureq::Error::Status(_, response)) => response,
        // A transport error's text can hold the URL, never the key (it is a header), but keep it plain.
        Err(ureq::Error::Transport(_)) => {
            return Outcome::Error { status: None, detail: "Network error".into(), reason: None };
        }
    };
    let status = response.status();
    let retry_after = response.header("Retry-After").map(str::to_string);
    match read_capped(response) {
        Some(body) => classify(status, &body, retry_after.as_deref(), key),
        None => Outcome::Error { status: Some(status), detail: "Response too large".into(), reason: None },
    }
}

async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|err| err.to_string())
}

/// Whether a key is saved. Never returns the key.
#[tauri::command]
pub async fn tts_key_saved() -> Result<bool, String> {
    off_thread(|| cached_key().map(|k| k.is_some())).await?
}

/// Checks a newly typed key with a short clip and saves it when Google accepts it. The clip comes
/// back so the page can play it. The stored key is never used here.
#[tauri::command]
pub async fn tts_key_check(key: String) -> Result<Outcome, String> {
    off_thread(move || {
        let key = key.trim().to_string();
        let outcome = synthesize(ENDPOINT, &key, CHECK_TEXT, CHECK_VOICE, 1.0);
        if matches!(outcome, Outcome::Ok { .. }) {
            crate::secrets::save_tts_key(&key)?;
            set_cached_key(Some(key));
        }
        Ok(outcome)
    })
    .await?
}

#[tauri::command]
pub async fn tts_key_clear() -> Result<(), String> {
    off_thread(|| {
        crate::secrets::clear_tts_key()?;
        set_cached_key(None);
        Ok(())
    })
    .await?
}

/// Speaks `text` with the saved key.
#[tauri::command]
pub async fn tts_speak(text: String, voice: String, rate: f64) -> Result<Outcome, String> {
    off_thread(move || {
        let Some(key) = cached_key()? else { return Ok(Outcome::NoKey) };
        Ok(synthesize(ENDPOINT, &key, &text, &voice, rate))
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "AIzaSyTESTKEY000000000000000000000000";

    #[test]
    fn body_has_voice_rate_and_no_pitch() {
        let body = request_body("hi", "Kore", 9.0);
        assert_eq!(body["voice"]["name"], "en-US-Chirp3-HD-Kore");
        assert_eq!(body["voice"]["languageCode"], "en-US");
        assert_eq!(body["audioConfig"]["audioEncoding"], "MP3");
        assert_eq!(body["audioConfig"]["speakingRate"], 2.0);
        assert!(body["audioConfig"].get("pitch").is_none());
        assert_eq!(request_body("hi", "Kore", 0.0)["audioConfig"]["speakingRate"], 0.25);
    }

    #[test]
    fn key_characters() {
        assert!(has_only_key_characters(KEY));
        assert!(!has_only_key_characters("AIza é"));
        assert!(!has_only_key_characters("AIza–x"));
        assert!(!has_only_key_characters("ＡIza"));
        assert!(!has_only_key_characters(""));
    }

    #[test]
    fn bad_key_refused_before_any_call() {
        let out = synthesize("https://127.0.0.1:1/", "AIza é", "hi", "Kore", 1.0);
        match out {
            Outcome::Unauthorized { status: 0, detail, .. } => assert!(!detail.contains("AIza")),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn success_reads_audio() {
        assert_eq!(classify(200, r#"{"audioContent":"SUQz"}"#, None, KEY), Outcome::Ok { audio: "SUQz".into() });
        assert!(matches!(classify(200, r#"{}"#, None, KEY), Outcome::Error { .. }));
        assert!(matches!(classify(200, r#"{"audioContent":"<x>"}"#, None, KEY), Outcome::Error { .. }));
    }

    #[test]
    fn unauthorized_reads_reason_and_redacts_key() {
        let body = format!(
            r#"{{"error":{{"code":401,"message":"Bad key {KEY}","status":"UNAUTHENTICATED","details":[{{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"CREDENTIALS_MISSING"}}]}}}}"#
        );
        match classify(401, &body, None, KEY) {
            Outcome::Unauthorized { status, detail, reason } => {
                assert_eq!(status, 401);
                assert!(!detail.contains(KEY));
                assert!(detail.contains("[redacted]"));
                assert_eq!(reason.as_deref(), Some("CREDENTIALS_MISSING"));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn invalid_key_is_error_with_reason() {
        let body = r#"{"error":{"code":400,"message":"API key not valid.","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"API_KEY_INVALID"}]}}"#;
        match classify(400, body, None, KEY) {
            Outcome::Error { status, reason, detail } => {
                assert_eq!(status, Some(400));
                assert_eq!(reason.as_deref(), Some("API_KEY_INVALID"));
                assert_eq!(detail, "API key not valid.");
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn odd_reason_is_dropped() {
        let body = r#"{"error":{"details":[{"@type":"x.google.rpc.ErrorInfo","reason":"bad reason"}]}}"#;
        assert_eq!(error_reason(body), None);
    }

    #[test]
    fn rate_limited_reads_retry_after() {
        assert_eq!(classify(429, "", Some(" 7 "), KEY), Outcome::RateLimited { retry_after: Some(7) });
        assert_eq!(classify(429, "", Some("soon"), KEY), Outcome::RateLimited { retry_after: None });
    }

    #[test]
    fn outcome_json_shape() {
        let json = serde_json::to_value(Outcome::RateLimited { retry_after: Some(3) }).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "rateLimited", "retryAfter": 3 }));
        let json = serde_json::to_value(Outcome::NoKey).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "noKey" }));
    }
}
