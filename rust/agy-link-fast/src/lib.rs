#![deny(clippy::all)]

use std::borrow::Cow;
use std::collections::HashSet;

use memchr::{memchr, memchr2, memchr_iter};
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use serde::Deserialize;

const FNV1A_OFFSET_BASIS: u32 = 0x811c_9dc5;
const FNV1A_PRIME: u32 = 0x0100_0193;
const DEFAULT_TOOL_ALIAS_MAX_LEN: usize = 44;

const NAME_ALIASES: [(&str, &str); 2] = [
    ("mcp__github-mjyoke__", "ghm_"),
    ("mcp__github__", "gh_"),
];

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NdjsonFrameResult {
    pub lines: Vec<String>,
    pub remainder: String,
    pub dropping_oversized: bool,
    pub dropped_count: u32,
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct AcpFastFrame {
    pub kind: String,
    pub id_num: Option<f64>,
    pub id_str: Option<String>,
    pub method: Option<String>,
    pub session_id: Option<String>,
    pub update_kind: Option<String>,
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
    pub status: Option<String>,
    pub text_chunk: Option<String>,
    pub has_bg_handoff: bool,
    pub task_id: Option<String>,
    pub has_error: bool,
    pub error_message: Option<String>,
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BgSignalScan {
    pub has_handoff: bool,
    pub is_terminal_log: bool,
    pub is_task_finished: bool,
    pub task_id: Option<String>,
}

/// Frames incoming NDJSON chunks identically to `AcpProcess.consumeStdout`.
#[napi]
pub fn frame_ndjson_chunk(
    remainder: String,
    chunk: String,
    max_line_bytes: u32,
    dropping_oversized: bool,
) -> NdjsonFrameResult {
    frame_ndjson_impl(&remainder, &chunk, max_line_bytes as usize, dropping_oversized)
}

pub fn frame_ndjson_impl(
    remainder: &str,
    chunk: &str,
    max_line_bytes: usize,
    mut dropping_oversized: bool,
) -> NdjsonFrameResult {
    if chunk.is_empty() {
        return NdjsonFrameResult {
            lines: Vec::new(),
            remainder: remainder.to_string(),
            dropping_oversized,
            dropped_count: 0,
        };
    }

    let mut slice = chunk;
    if dropping_oversized {
        match memchr(b'\n', slice.as_bytes()) {
            None => {
                return NdjsonFrameResult {
                    lines: Vec::new(),
                    remainder: String::new(),
                    dropping_oversized: true,
                    dropped_count: 0,
                };
            }
            Some(nl) => {
                dropping_oversized = false;
                if nl + 1 >= slice.len() {
                    return NdjsonFrameResult {
                        lines: Vec::new(),
                        remainder: String::new(),
                        dropping_oversized: false,
                        dropped_count: 0,
                    };
                }
                slice = &slice[nl + 1..];
            }
        }
    }

    let combined: Cow<'_, str> = if remainder.is_empty() {
        Cow::Borrowed(slice)
    } else {
        let mut s = String::with_capacity(remainder.len() + slice.len());
        s.push_str(remainder);
        s.push_str(slice);
        Cow::Owned(s)
    };

    let bytes = combined.as_bytes();
    let mut lines = Vec::new();
    let mut pos = 0usize;

    for nl in memchr_iter(b'\n', bytes) {
        let end = if nl > pos && bytes[nl - 1] == b'\r' {
            nl - 1
        } else {
            nl
        };
        let trimmed = combined[pos..end].trim();
        if !trimmed.is_empty() {
            lines.push(trimmed.to_string());
        }
        pos = nl + 1;
    }

    let mut rem = if pos == 0 {
        combined.into_owned()
    } else if pos < bytes.len() {
        combined[pos..].to_string()
    } else {
        String::new()
    };

    let mut dropped_count = 0u32;
    if max_line_bytes > 0 && rem.len() > max_line_bytes {
        rem.clear();
        dropping_oversized = true;
        dropped_count = 1;
    }

    NdjsonFrameResult {
        lines,
        remainder: rem,
        dropping_oversized,
        dropped_count,
    }
}

#[derive(Deserialize)]
struct RawRpcEnvelope<'a> {
    #[serde(default)]
    id: Option<serde_json::Value>,
    #[serde(default)]
    method: Option<Cow<'a, str>>,
    #[serde(default)]
    params: Option<RawRpcParams<'a>>,
    #[serde(default)]
    error: Option<RawRpcError<'a>>,
}

#[derive(Deserialize)]
struct RawRpcError<'a> {
    #[serde(default)]
    code: Option<i64>,
    #[serde(default)]
    message: Option<Cow<'a, str>>,
}

#[derive(Deserialize)]
struct RawRpcParams<'a> {
    #[serde(rename = "sessionId", default)]
    session_id: Option<Cow<'a, str>>,
    #[serde(default)]
    update: Option<RawSessionUpdate<'a>>,
}

#[derive(Deserialize)]
struct RawSessionUpdate<'a> {
    #[serde(rename = "sessionUpdate", default)]
    session_update: Option<Cow<'a, str>>,
    #[serde(rename = "toolCallId", default)]
    tool_call_id: Option<Cow<'a, str>>,
    #[serde(default)]
    name: Option<Cow<'a, str>>,
    #[serde(default)]
    title: Option<Cow<'a, str>>,
    #[serde(default)]
    status: Option<Cow<'a, str>>,
    #[serde(default)]
    content: Option<serde_json::Value>,
    #[serde(rename = "rawOutput", default)]
    raw_output: Option<serde_json::Value>,
}

fn extract_content_text(val: &serde_json::Value) -> Option<String> {
    match val {
        serde_json::Value::Object(map) => {
            if map.get("type").and_then(|v| v.as_str()) == Some("text") {
                if let Some(t) = map.get("text").and_then(|v| v.as_str()) {
                    if !t.is_empty() {
                        return Some(t.to_string());
                    }
                }
            }
            None
        }
        serde_json::Value::Array(items) => {
            let mut out = String::new();
            for item in items {
                if let Some(obj) = item.as_object() {
                    let txt = obj
                        .get("text")
                        .and_then(|v| v.as_str())
                        .or_else(|| {
                            obj.get("content")
                                .and_then(|c| c.as_object())
                                .and_then(|c| {
                                    c.get("text").and_then(|v| v.as_str()).or_else(|| {
                                        c.get("content")
                                            .and_then(|cc| cc.as_object())
                                            .and_then(|cc| cc.get("text").and_then(|v| v.as_str()))
                                    })
                                })
                        });
                    if let Some(s) = txt {
                        if !s.is_empty() {
                            if !out.is_empty() {
                                out.push('\n');
                            }
                            out.push_str(s);
                        }
                    }
                }
            }
            if out.is_empty() { None } else { Some(out) }
        }
        _ => None,
    }
}

fn extract_raw_output_text(raw_output: Option<&serde_json::Value>, content: Option<&serde_json::Value>) -> Option<String> {
    if let Some(ro) = raw_output {
        if let Some(s) = ro.as_str() {
            return Some(s.to_string());
        }
        if let Some(obj) = ro.as_object() {
            for k in ["output", "text", "result"] {
                if let Some(s) = obj.get(k).and_then(|v| v.as_str()) {
                    if !s.is_empty() {
                        return Some(s.to_string());
                    }
                }
            }
        }
    }
    if let Some(c) = content {
        if let Some(s) = extract_content_text(c) {
            return Some(s);
        }
    }
    None
}

/// Parses a batch of ACP JSON-RPC NDJSON lines in a single native pass.
#[napi]
pub fn parse_acp_ndjson_batch(chunk: String) -> Vec<AcpFastFrame> {
    parse_acp_ndjson_batch_impl(&chunk)
}

pub fn parse_acp_ndjson_batch_impl(chunk: &str) -> Vec<AcpFastFrame> {
    let bytes = chunk.as_bytes();
    let mut out = Vec::new();
    let mut pos = 0usize;

    let mut process_line = |raw_line: &str| {
        let line = raw_line.trim();
        if line.is_empty() || !line.starts_with('{') {
            return;
        }
        let Ok(env) = serde_json::from_str::<RawRpcEnvelope<'_>>(line) else {
            return;
        };

        let (id_num, id_str) = match env.id {
            Some(serde_json::Value::Number(n)) => (n.as_f64(), None),
            Some(serde_json::Value::String(s)) => (None, Some(s)),
            _ => (None, None),
        };
        let has_id = id_num.is_some() || id_str.is_some();
        let method = env.method.map(|m| m.into_owned());

        if has_id && method.is_some() {
            out.push(AcpFastFrame {
                kind: "server_request".to_string(),
                id_num,
                id_str,
                method,
                session_id: env.params.and_then(|p| p.session_id.map(|s| s.into_owned())),
                update_kind: None,
                tool_call_id: None,
                tool_name: None,
                status: None,
                text_chunk: None,
                has_bg_handoff: false,
                task_id: None,
                has_error: false,
                error_message: None,
            });
            return;
        }

        if id_num.is_some() {
            let (has_error, error_message) = match env.error {
                Some(e) => {
                    let msg = e
                        .message
                        .map(|m| m.into_owned())
                        .filter(|s| !s.is_empty())
                        .or_else(|| e.code.map(|c| format!("ACP error {c}")));
                    (true, msg)
                }
                None => (false, None),
            };
            out.push(AcpFastFrame {
                kind: "response".to_string(),
                id_num,
                id_str,
                method: None,
                session_id: None,
                update_kind: None,
                tool_call_id: None,
                tool_name: None,
                status: None,
                text_chunk: None,
                has_bg_handoff: false,
                task_id: None,
                has_error,
                error_message,
            });
            return;
        }

        if method.as_deref() == Some("session/update") {
            if let Some(params) = env.params {
                if let (Some(sid), Some(upd)) = (params.session_id, params.update) {
                    let update_kind = upd.session_update.map(|s| s.into_owned());
                    let tool_name = upd
                        .name
                        .filter(|s| !s.is_empty())
                        .or_else(|| upd.title.filter(|s| !s.is_empty()))
                        .map(|s| s.into_owned());
                    let status = upd.status.map(|s| s.to_ascii_lowercase());
                    let (text_chunk, has_bg_handoff, task_id) = match update_kind.as_deref() {
                        Some("agent_message_chunk" | "agent_thought_chunk") => (
                            upd.content.as_ref().and_then(extract_content_text),
                            false,
                            None,
                        ),
                        Some("tool_call" | "tool_call_update") => {
                            let out_text = extract_raw_output_text(
                                upd.raw_output.as_ref(),
                                upd.content.as_ref(),
                            );
                            let (bg, tid) = match out_text.as_deref() {
                                Some(t) => (
                                    has_background_handoff_impl(t),
                                    extract_task_id_impl(t),
                                ),
                                None => (false, None),
                            };
                            (out_text, bg, tid)
                        }
                        _ => (None, false, None),
                    };
                    out.push(AcpFastFrame {
                        kind: "session_update".to_string(),
                        id_num: None,
                        id_str: None,
                        method,
                        session_id: Some(sid.into_owned()),
                        update_kind,
                        tool_call_id: upd.tool_call_id.map(|s| s.into_owned()),
                        tool_name,
                        status,
                        text_chunk,
                        has_bg_handoff,
                        task_id,
                        has_error: false,
                        error_message: None,
                    });
                    return;
                }
            }
        }

        out.push(AcpFastFrame {
            kind: "other".to_string(),
            id_num,
            id_str,
            method,
            session_id: None,
            update_kind: None,
            tool_call_id: None,
            tool_name: None,
            status: None,
            text_chunk: None,
            has_bg_handoff: false,
            task_id: None,
            has_error: false,
            error_message: None,
        });
    };

    for nl in memchr_iter(b'\n', bytes) {
        let end = if nl > pos && bytes[nl - 1] == b'\r' {
            nl - 1
        } else {
            nl
        };
        process_line(&chunk[pos..end]);
        pos = nl + 1;
    }
    if pos < bytes.len() {
        process_line(&chunk[pos..]);
    }

    out
}

#[inline]
fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut hash = FNV1A_OFFSET_BASIS;
    for &b in bytes {
        hash ^= b as u32;
        hash = hash.wrapping_mul(FNV1A_PRIME);
    }
    hash
}

fn sanitize_mcp_name(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    out
}

pub fn compact_tool_alias_impl(name: &str, max_len: usize) -> String {
    let limit = max_len.max(10);
    let aliased: Cow<'_, str> = {
        let mut hit = None;
        for (prefix, repl) in NAME_ALIASES {
            if let Some(rest) = name.strip_prefix(prefix) {
                let mut s = String::with_capacity(repl.len() + rest.len());
                s.push_str(repl);
                s.push_str(rest);
                hit = Some(s);
                break;
            }
        }
        match hit {
            Some(s) => Cow::Owned(s),
            None => Cow::Borrowed(name),
        }
    };

    let clean = sanitize_mcp_name(&aliased);
    if clean.len() <= limit {
        return clean;
    }

    let hash = fnv1a_32(name.as_bytes());
    let prefix_budget = limit - 9; // '_' + 8 hex chars
    let prefix = clean[..prefix_budget].trim_end_matches('_');
    if prefix.is_empty() {
        format!("t_{hash:08x}")
    } else {
        format!("{prefix}_{hash:08x}")
    }
}

/// Deterministically compacts & hashes an MCP tool name to fit Antigravity's
/// `^[a-zA-Z0-9_-]{1,64}$` composed-name budget (default tool budget: 44 chars).
#[napi]
pub fn compact_tool_alias(name: String, max_len: Option<u32>) -> String {
    let limit = max_len.map(|v| v as usize).unwrap_or(DEFAULT_TOOL_ALIAS_MAX_LEN);
    compact_tool_alias_impl(&name, limit)
}

/// Compacts a full batch of tool names with deterministic deduplication.
#[napi]
pub fn compact_tool_aliases_batch(names: Vec<String>, max_len: Option<u32>) -> Vec<String> {
    let limit = max_len
        .map(|v| v as usize)
        .unwrap_or(DEFAULT_TOOL_ALIAS_MAX_LEN)
        .max(10);
    let mut used = HashSet::with_capacity(names.len());
    let mut out = Vec::with_capacity(names.len());
    for name in &names {
        let base = compact_tool_alias_impl(name, limit);
        let mut cand = base.clone();
        if used.contains(&cand) {
            let mut idx = 2usize;
            loop {
                let suffix = format!("__{idx}");
                let keep = limit.saturating_sub(suffix.len());
                let head = base[..base.len().min(keep)].trim_end_matches('_');
                cand = format!("{head}{suffix}");
                if !used.contains(&cand) {
                    break;
                }
                idx += 1;
            }
        }
        used.insert(cand.clone());
        out.push(cand);
    }
    out
}

#[inline]
fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

#[inline]
fn is_js_space_non_nl(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | 0x0b | 0x0c)
}

#[inline]
fn is_js_space(b: u8) -> bool {
    b == b'\n' || is_js_space_non_nl(b)
}

fn find_subslice(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    if needle.len() > hay.len() {
        return None;
    }
    let first = needle[0];
    let mut start = 0usize;
    while let Some(rel) = memchr(first, &hay[start..]) {
        let pos = start + rel;
        if pos + needle.len() > hay.len() {
            return None;
        }
        if &hay[pos..pos + needle.len()] == needle {
            return Some(pos);
        }
        start = pos + 1;
    }
    None
}

fn has_ascii_ci_token(bytes: &[u8], lower_needle: &[u8]) -> bool {
    if lower_needle.is_empty() || lower_needle.len() > bytes.len() {
        return false;
    }
    let lo = lower_needle[0];
    let hi = lo.to_ascii_uppercase();
    let mut start = 0usize;
    while let Some(rel) = memchr2(lo, hi, &bytes[start..]) {
        let pos = start + rel;
        if pos + lower_needle.len() > bytes.len() {
            return false;
        }
        if bytes[pos..pos + lower_needle.len()].eq_ignore_ascii_case(lower_needle)
        {
            return true;
        }
        start = pos + 1;
    }
    false
}

fn consume_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && is_js_space(b[i]) {
        i += 1;
    }
    i
}

fn has_exit_header_lower(b: &[u8]) -> bool {
    let mut line_start = 0usize;
    loop {
        let rest = &b[line_start..];
        let after_the = rest.strip_prefix(b"the ").unwrap_or(rest);
        if let Some(after_prefix) = after_the.strip_prefix(b"command exited with code ") {
            if after_prefix.first().is_some_and(|c| c.is_ascii_digit()) {
                return true;
            }
        }
        match memchr(b'\n', rest) {
            Some(nl) => line_start += nl + 1,
            None => return false,
        }
    }
}

fn match_line_broad_handoff(b: &[u8], start: usize) -> bool {
    let mut i = consume_ws(b, start);
    // Optional "command\s+"
    if b[i..].starts_with(b"command") {
        let after = i + 7;
        let next = consume_ws(b, after);
        if next > after {
            i = next;
        }
    }
    // Optional "is\s+"
    if b[i..].starts_with(b"is") {
        let after = i + 2;
        let next = consume_ws(b, after);
        if next > after {
            i = next;
        }
    }
    // Optional "still\s+"
    if b[i..].starts_with(b"still") {
        let after = i + 5;
        let next = consume_ws(b, after);
        if next > after {
            i = next;
        }
    }

    // Verb: running | continues?(?:\s+running)? | moved | started
    let after_verb = if b[i..].starts_with(b"running") {
        i + 7
    } else if b[i..].starts_with(b"continues") {
        let mut v = i + 9;
        let ws = consume_ws(b, v);
        if ws > v && b[ws..].starts_with(b"running") {
            v = ws + 7;
        }
        v
    } else if b[i..].starts_with(b"continue") {
        let mut v = i + 8;
        let ws = consume_ws(b, v);
        if ws > v && b[ws..].starts_with(b"running") {
            v = ws + 7;
        }
        v
    } else if b[i..].starts_with(b"moved") {
        i + 5
    } else if b[i..].starts_with(b"started") {
        i + 7
    } else {
        return false;
    };

    let mut j = consume_ws(b, after_verb);
    if j == after_verb {
        return false;
    }

    // Optional ("as a " | "in the " | "in ")
    if b[j..].starts_with(b"as a ") {
        j += 5;
    } else if b[j..].starts_with(b"in the ") {
        j += 7;
    } else if b[j..].starts_with(b"in ") {
        j += 3;
    }

    if !b[j..].starts_with(b"background") {
        return false;
    }
    let after_bg = j + 10;
    // Check optional "\s+task" then word boundary
    let ws = consume_ws(b, after_bg);
    if ws > after_bg && b[ws..].starts_with(b"task") {
        let after_task = ws + 4;
        if after_task == b.len() || !is_word_byte(b[after_task]) {
            return true;
        }
    }
    after_bg == b.len() || !is_word_byte(b[after_bg])
}

fn match_broad_handoff_lower(b: &[u8]) -> bool {
    // Branch 1: line-anchored running/continues/moved/started ... background
    let mut line_start = 0usize;
    loop {
        if match_line_broad_handoff(b, line_start) {
            return true;
        }
        match memchr(b'\n', &b[line_start..]) {
            Some(nl) => line_start += nl + 1,
            None => break,
        }
    }

    // Branch 2: \bbackground task\s*(?:\(|id\s*:|started)
    let mut pos = 0usize;
    while let Some(rel) = find_subslice(&b[pos..], b"background task") {
        let idx = pos + rel;
        if idx == 0 || !is_word_byte(b[idx - 1]) {
            let after = consume_ws(b, idx + 15);
            if after < b.len() {
                if b[after] == b'(' || b[after..].starts_with(b"started") {
                    return true;
                }
                if b[after..].starts_with(b"id") {
                    let after_id = consume_ws(b, after + 2);
                    if after_id < b.len() && b[after_id] == b':' {
                        return true;
                    }
                }
            }
        }
        pos = idx + 1;
    }

    // Branch 3: \bcontinues?(?:\s+running)?\s+in (?:the )?background\b
    let mut cpos = 0usize;
    while let Some(rel) = find_subslice(&b[cpos..], b"continue") {
        let idx = cpos + rel;
        if idx == 0 || !is_word_byte(b[idx - 1]) {
            let mut v = idx + 8;
            if v < b.len() && b[v] == b's' {
                v += 1;
            }
            let ws1 = consume_ws(b, v);
            if ws1 > v {
                let mut cur = ws1;
                if b[cur..].starts_with(b"running") {
                    let ws2 = consume_ws(b, cur + 7);
                    if ws2 > cur + 7 {
                        cur = ws2;
                    }
                }
                if b[cur..].starts_with(b"in ") {
                    let mut after_in = cur + 3;
                    if b[after_in..].starts_with(b"the ") {
                        after_in += 4;
                    }
                    if b[after_in..].starts_with(b"background") {
                        let end = after_in + 10;
                        if end == b.len() || !is_word_byte(b[end]) {
                            return true;
                        }
                    }
                }
            }
        }
        cpos = idx + 1;
    }

    false
}

pub fn has_background_handoff_impl(text: &str) -> bool {
    let bytes = text.as_bytes();
    // Every positive match requires the ASCII token "background".
    if !has_ascii_ci_token(bytes, b"background") {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    let lb = lower.as_bytes();
    if find_subslice(lb, b"running as a background task").is_some()
        || find_subslice(lb, b"background task with task id:").is_some()
    {
        return true;
    }
    if has_exit_header_lower(lb) {
        return false;
    }
    match_broad_handoff_lower(lb)
}

/// Fast zero-regex scanner with 100% parity with `hasBackgroundHandoffText`.
#[napi]
pub fn has_background_handoff_fast(text: String) -> bool {
    has_background_handoff_impl(&text)
}

pub fn extract_task_id_impl(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut start = 0usize;
    while let Some(rel) = memchr2(b't', b'T', &bytes[start..]) {
        let pos = start + rel;
        if pos + 6 <= bytes.len()
            && (pos == 0 || !is_word_byte(bytes[pos - 1]))
            && bytes[pos + 1..pos + 4].eq_ignore_ascii_case(b"ask")
            && bytes[pos + 4] == b'-'
            && bytes[pos + 5].is_ascii_digit()
        {
            let mut end = pos + 6;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
            if end == bytes.len() || !is_word_byte(bytes[end]) {
                return Some(format!("task-{}", &text[pos + 5..end]));
            }
        }
        start = pos + 1;
    }
    None
}

/// Extracts the first `\b(task-\d+)\b` token (lowercased).
#[napi]
pub fn extract_task_id_fast(text: String) -> Option<String> {
    extract_task_id_impl(&text)
}

fn has_prefix_plus_digits_ci(bytes: &[u8], prefix_lower: &[u8], require_close_bracket: bool) -> bool {
    if prefix_lower.len() + 1 > bytes.len() {
        return false;
    }
    let lo = prefix_lower[0];
    let hi = lo.to_ascii_uppercase();
    let mut start = 0usize;
    while let Some(rel) = memchr2(lo, hi, &bytes[start..]) {
        let pos = start + rel;
        let p_end = pos + prefix_lower.len();
        if p_end >= bytes.len() {
            return false;
        }
        if bytes[pos..p_end].eq_ignore_ascii_case(prefix_lower)
            && bytes[p_end].is_ascii_digit()
        {
            let mut d_end = p_end + 1;
            while d_end < bytes.len() && bytes[d_end].is_ascii_digit() {
                d_end += 1;
            }
            if !require_close_bracket || (d_end < bytes.len() && bytes[d_end] == b']') {
                return true;
            }
        }
        start = pos + 1;
    }
    false
}

pub fn is_terminal_log_impl(text: &str) -> bool {
    let bytes = text.as_bytes();
    has_prefix_plus_digits_ci(bytes, b"command exited with code ", false)
        || has_prefix_plus_digits_ci(bytes, b"[exit code ", true)
        || has_ascii_ci_token(bytes, b"[command timed out")
}

/// Fast zero-regex matcher for `TERMINAL_LOG_RE`.
#[napi]
pub fn is_terminal_log_fast(text: String) -> bool {
    is_terminal_log_impl(&text)
}

pub fn is_task_finished_impl(text: &str) -> bool {
    let bytes = text.as_bytes();
    has_ascii_ci_token(bytes, b"finished with result")
        || has_ascii_ci_token(bytes, b"finished with status")
        || has_prefix_plus_digits_ci(bytes, b"exited with code ", false)
        || has_prefix_plus_digits_ci(bytes, b"[exit code ", true)
}

/// Fast zero-regex matcher for `TASK_FINISHED_RE`.
#[napi]
pub fn is_task_finished_fast(text: String) -> bool {
    is_task_finished_impl(&text)
}

/// Batch-scans background task & schedule signals across many recording step texts in one native call.
#[napi]
pub fn scan_background_signals(texts: Vec<String>) -> Vec<BgSignalScan> {
    texts
        .iter()
        .map(|t| BgSignalScan {
            has_handoff: has_background_handoff_impl(t),
            is_terminal_log: is_terminal_log_impl(t),
            is_task_finished: is_task_finished_impl(t),
            task_id: extract_task_id_impl(t),
        })
        .collect()
}


/// Zero-copy raw-Buffer ACP NDJSON stream extractor:
/// frames lines with SIMD `memchr`, accumulates text/thought chunks directly into contiguous
/// UTF-8 buffers, counts responses/updates/tool calls, and surfaces sparse background handoffs
/// and task IDs without marshalling tens of thousands of JS objects across N-API.
#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcpStreamSummary {
    pub total_lines: u32,
    pub parsed_frames: u32,
    pub response_count: u32,
    pub server_request_count: u32,
    pub text_chunk_count: u32,
    pub thought_chunk_count: u32,
    pub tool_event_count: u32,
    pub bg_handoff_count: u32,
    pub accumulated_text: String,
    pub task_ids: Vec<String>,
}

fn unescape_json_str_fast(raw: &[u8], out: &mut String) -> bool {
    if memchr(b'\\', raw).is_none() {
        if let Ok(s) = std::str::from_utf8(raw) {
            out.push_str(s);
            return true;
        }
        return false;
    }
    // Fall back to serde_json for escaped strings
    let mut quoted = Vec::with_capacity(raw.len() + 2);
    quoted.push(b'"');
    quoted.extend_from_slice(raw);
    quoted.push(b'"');
    if let Ok(s) = serde_json::from_slice::<String>(&quoted) {
        out.push_str(&s);
        return true;
    }
    false
}

fn find_json_string_field<'a>(line: &'a [u8], key_pat: &[u8]) -> Option<&'a [u8]> {
    let idx = find_subslice(line, key_pat)?;
    let mut i = idx + key_pat.len();
    while i < line.len() && (line[i] == b' ' || line[i] == b'\t') {
        i += 1;
    }
    if i >= line.len() || line[i] != b'"' {
        return None;
    }
    i += 1;
    let start = i;
    while i < line.len() {
        let b = line[i];
        if b == b'\\' {
            i += 2;
            continue;
        }
        if b == b'"' {
            return Some(&line[start..i]);
        }
        i += 1;
    }
    None
}

#[napi]
pub fn extract_acp_stream_summary(buf: Buffer) -> AcpStreamSummary {
    extract_acp_stream_summary_impl(buf.as_ref())
}

pub fn extract_acp_stream_summary_impl(bytes: &[u8]) -> AcpStreamSummary {
    let mut total_lines = 0u32;
    let mut parsed_frames = 0u32;
    let mut response_count = 0u32;
    let mut server_request_count = 0u32;
    let mut text_chunk_count = 0u32;
    let mut thought_chunk_count = 0u32;
    let mut tool_event_count = 0u32;
    let mut bg_handoff_count = 0u32;
    let mut accumulated_text = String::with_capacity(bytes.len() / 4);
    let mut task_ids: Vec<String> = Vec::new();
    let mut seen_tasks: HashSet<String> = HashSet::new();
    let mut scratch = String::new();

    let mut pos = 0usize;
    let mut handle = |raw_line: &[u8]| {
        // Trim ASCII whitespace
        let mut s = 0usize;
        let mut e = raw_line.len();
        while s < e && raw_line[s].is_ascii_whitespace() {
            s += 1;
        }
        while e > s && raw_line[e - 1].is_ascii_whitespace() {
            e -= 1;
        }
        if s == e {
            return;
        }
        total_lines += 1;
        let line = &raw_line[s..e];
        if line[0] != b'{' || line[line.len() - 1] != b'}' {
            return;
        }

        // Ultra-fast path for the 90%+ hot case: session/update agent_message_chunk & agent_thought_chunk
        if find_subslice(line, b"\"agent_message_chunk\"").is_some()
            && find_subslice(line, b"\"session/update\"").is_some()
        {
            if let Some(raw_text) = find_json_string_field(line, b"\"text\":") {
                parsed_frames += 1;
                text_chunk_count += 1;
                let _ = unescape_json_str_fast(raw_text, &mut accumulated_text);
                return;
            }
        }
        if find_subslice(line, b"\"agent_thought_chunk\"").is_some()
            && find_subslice(line, b"\"session/update\"").is_some()
            && find_json_string_field(line, b"\"text\":").is_some()
        {
            parsed_frames += 1;
            thought_chunk_count += 1;
            return;
        }
        if (find_subslice(line, b"\"tool_call_update\"").is_some()
            || find_subslice(line, b"\"tool_call\"").is_some())
            && find_subslice(line, b"\"session/update\"").is_some()
        {
            if let Some(raw_out) = find_json_string_field(line, b"\"rawOutput\":") {
                parsed_frames += 1;
                tool_event_count += 1;
                scratch.clear();
                if unescape_json_str_fast(raw_out, &mut scratch) {
                    if has_background_handoff_impl(&scratch) {
                        bg_handoff_count += 1;
                    }
                    if let Some(tid) = extract_task_id_impl(&scratch) {
                        if seen_tasks.insert(tid.clone()) {
                            task_ids.push(tid);
                        }
                    }
                }
                return;
            }
        }

        // General serde_json fallback for responses, server requests, or nested rawOutput/content
        let Ok(line_str) = std::str::from_utf8(line) else {
            return;
        };
        let Ok(env) = serde_json::from_str::<RawRpcEnvelope<'_>>(line_str) else {
            return;
        };
        parsed_frames += 1;
        let has_id = matches!(
            env.id,
            Some(serde_json::Value::Number(_)) | Some(serde_json::Value::String(_))
        );
        if has_id && env.method.is_some() {
            server_request_count += 1;
            return;
        }
        if matches!(env.id, Some(serde_json::Value::Number(_))) {
            response_count += 1;
            return;
        }
        if env.method.as_deref() == Some("session/update") {
            if let Some(upd) = env.params.and_then(|p| p.update) {
                match upd.session_update.as_deref() {
                    Some("agent_message_chunk") => {
                        text_chunk_count += 1;
                        if let Some(t) = upd.content.as_ref().and_then(extract_content_text) {
                            accumulated_text.push_str(&t);
                        }
                    }
                    Some("agent_thought_chunk") => {
                        thought_chunk_count += 1;
                    }
                    Some("tool_call" | "tool_call_update") => {
                        tool_event_count += 1;
                        if let Some(out_text) =
                            extract_raw_output_text(upd.raw_output.as_ref(), upd.content.as_ref())
                        {
                            if has_background_handoff_impl(&out_text) {
                                bg_handoff_count += 1;
                            }
                            if let Some(tid) = extract_task_id_impl(&out_text) {
                                if seen_tasks.insert(tid.clone()) {
                                    task_ids.push(tid);
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    };

    for nl in memchr_iter(b'\n', bytes) {
        let end = if nl > pos && bytes[nl - 1] == b'\r' {
            nl - 1
        } else {
            nl
        };
        handle(&bytes[pos..end]);
        pos = nl + 1;
    }
    if pos < bytes.len() {
        handle(&bytes[pos..]);
    }

    AcpStreamSummary {
        total_lines,
        parsed_frames,
        response_count,
        server_request_count,
        text_chunk_count,
        thought_chunk_count,
        tool_event_count,
        bg_handoff_count,
        accumulated_text,
        task_ids,
    }
}

/// Zero-copy newline-delimited Buffer tool-alias compaction & deduplication.
/// Input: UTF-8 tool names separated by `\n`. Output: compacted aliases separated by `\n`.
#[napi]
pub fn compact_tool_aliases_buffer(buf: Buffer, max_len: Option<u32>) -> Buffer {
    let limit = max_len
        .map(|v| v as usize)
        .unwrap_or(DEFAULT_TOOL_ALIAS_MAX_LEN)
        .max(10);
    Buffer::from(compact_tool_aliases_buffer_impl(buf.as_ref(), limit))
}

pub fn compact_tool_aliases_buffer_impl(bytes: &[u8], limit: usize) -> Vec<u8> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let mut used: HashSet<String> = HashSet::new();
    let mut out = Vec::with_capacity(bytes.len());
    let mut pos = 0usize;
    let mut first = true;

    let mut emit_name = |slice: &[u8]| {
        let Ok(name) = std::str::from_utf8(slice) else {
            return;
        };
        let base = compact_tool_alias_impl(name, limit);
        let mut cand = base.clone();
        if used.contains(&cand) {
            let mut idx = 2usize;
            loop {
                let suffix = format!("__{idx}");
                let keep = limit.saturating_sub(suffix.len());
                let head = base[..base.len().min(keep)].trim_end_matches('_');
                cand = format!("{head}{suffix}");
                if !used.contains(&cand) {
                    break;
                }
                idx += 1;
            }
        }
        if !first {
            out.push(b'\n');
        }
        first = false;
        out.extend_from_slice(cand.as_bytes());
        used.insert(cand);
    };

    for nl in memchr_iter(b'\n', bytes) {
        let end = if nl > pos && bytes[nl - 1] == b'\r' {
            nl - 1
        } else {
            nl
        };
        emit_name(&bytes[pos..end]);
        pos = nl + 1;
    }
    if pos < bytes.len() {
        emit_name(&bytes[pos..]);
    }
    out
}

/// Zero-copy packed background-signal scanner over NUL-delimited (`\0`) records in a raw Buffer.
/// Returns 1 bitmask byte per record (bit 0 = hasHandoff, bit 1 = isTerminalLog,
/// bit 2 = isTaskFinished, bit 3 = hasTaskId) + aggregate counts + unique task IDs.
#[napi(object)]
pub struct BgSignalBufferResult {
    pub flags: Buffer,
    pub handoff_count: u32,
    pub terminal_log_count: u32,
    pub task_finished_count: u32,
    pub task_id_count: u32,
}

#[napi]
pub fn scan_background_signals_buffer(buf: Buffer) -> BgSignalBufferResult {
    let (flags, handoff_count, terminal_log_count, task_finished_count, task_id_count) =
        scan_background_signals_buffer_impl(buf.as_ref());
    BgSignalBufferResult {
        flags: Buffer::from(flags),
        handoff_count,
        terminal_log_count,
        task_finished_count,
        task_id_count,
    }
}

pub fn scan_background_signals_buffer_impl(bytes: &[u8]) -> (Vec<u8>, u32, u32, u32, u32) {
    if bytes.is_empty() {
        return (Vec::new(), 0, 0, 0, 0);
    }
    let mut flags = Vec::with_capacity(bytes.len() / 32 + 16);
    let mut handoff_count = 0u32;
    let mut terminal_log_count = 0u32;
    let mut task_finished_count = 0u32;
    let mut task_id_count = 0u32;

    let mut scan_one = |rec: &[u8]| {
        let Ok(s) = std::str::from_utf8(rec) else {
            flags.push(0);
            return;
        };
        let mut mask = 0u8;
        if has_background_handoff_impl(s) {
            mask |= 1;
            handoff_count += 1;
        }
        if is_terminal_log_impl(s) {
            mask |= 2;
            terminal_log_count += 1;
        }
        if is_task_finished_impl(s) {
            mask |= 4;
            task_finished_count += 1;
        }
        if extract_task_id_impl(s).is_some() {
            mask |= 8;
            task_id_count += 1;
        }
        flags.push(mask);
    };

    let mut pos = 0usize;
    for nul in memchr_iter(0u8, bytes) {
        scan_one(&bytes[pos..nul]);
        pos = nul + 1;
    }
    if pos < bytes.len() {
        scan_one(&bytes[pos..]);
    }
    (
        flags,
        handoff_count,
        terminal_log_count,
        task_finished_count,
        task_id_count,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_frame_ndjson_chunk_crlf_and_partial() {
        let r1 = frame_ndjson_impl("", "{\"a\":1}\r\n  \n{\"b\":2", 1024, false);
        assert_eq!(r1.lines, vec!["{\"a\":1}"]);
        assert_eq!(r1.remainder, "{\"b\":2");
        assert!(!r1.dropping_oversized);

        let r2 = frame_ndjson_impl(&r1.remainder, "}\n", 1024, r1.dropping_oversized);
        assert_eq!(r2.lines, vec!["{\"b\":2}"]);
        assert!(r2.remainder.is_empty());
    }

    #[test]
    fn test_frame_ndjson_oversized_drop() {
        let r1 = frame_ndjson_impl("", &"x".repeat(50), 32, false);
        assert!(r1.lines.is_empty());
        assert!(r1.dropping_oversized);
        assert_eq!(r1.dropped_count, 1);

        let r2 = frame_ndjson_impl("", "still-too-big\n{\"ok\":true}\n", 32, true);
        assert_eq!(r2.lines, vec!["{\"ok\":true}"]);
        assert!(!r2.dropping_oversized);
    }

    #[test]
    fn test_parse_acp_ndjson_batch() {
        let ndjson = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"stopReason\":\"end_turn\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"sid-1\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"hello\"}}}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"sid-1\",\"update\":{\"sessionUpdate\":\"tool_call_update\",\"toolCallId\":\"tc-1\",\"name\":\"run_command\",\"status\":\"completed\",\"rawOutput\":\"Tool is running as a background task with task id: sid-1/task-26\"}}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":\"req-1\",\"method\":\"session/request_permission\",\"params\":{\"sessionId\":\"sid-1\"}}\n"
        );
        let frames = parse_acp_ndjson_batch_impl(ndjson);
        assert_eq!(frames.len(), 4);
        assert_eq!(frames[0].kind, "response");
        assert_eq!(frames[0].id_num, Some(1.0));
        assert_eq!(frames[1].kind, "session_update");
        assert_eq!(frames[1].text_chunk.as_deref(), Some("hello"));
        assert_eq!(frames[2].update_kind.as_deref(), Some("tool_call_update"));
        assert!(frames[2].has_bg_handoff);
        assert_eq!(frames[2].task_id.as_deref(), Some("task-26"));
        assert_eq!(frames[3].kind, "server_request");
        assert_eq!(frames[3].id_str.as_deref(), Some("req-1"));
    }

    #[test]
    fn test_compact_tool_alias_preserves_github_and_caps_long_names() {
        assert_eq!(
            compact_tool_alias_impl("mcp__github__create_pull_request", 44),
            "gh_create_pull_request"
        );
        assert_eq!(
            compact_tool_alias_impl("mcp__github-mjyoke__list_repository_collaborators", 44),
            "ghm_list_repository_collaborators"
        );
        let long_name = "mcp__enterprise_service__very_long_operation_name_exceeding_budget_limit";
        let compacted = compact_tool_alias_impl(long_name, 44);
        assert!(compacted.len() <= 44);
        assert!(compacted
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        // Deterministic across repeated invocations
        assert_eq!(compacted, compact_tool_alias_impl(long_name, 44));
    }

    #[test]
    fn test_background_signal_parity() {
        assert!(has_background_handoff_impl(
            "Tool is running as a background task with task id: conv-1/task-26"
        ));
        assert!(has_background_handoff_impl(
            "Command is running in the background with task id: conv-1/task-31"
        ));
        assert!(has_background_handoff_impl("Running in background (task-32)"));
        assert!(has_background_handoff_impl(
            "Command did not finish within 500ms and continues running in the background. Task ID: conv-1/task-33"
        ));
        assert!(!has_background_handoff_impl(
            "Command exited with code 0.\n\nCommand output:\nRunning in background"
        ));
        assert_eq!(
            extract_task_id_impl("Task id: conv-1/TASK-99 completed"),
            Some("task-99".to_string())
        );
        assert!(is_terminal_log_impl("The command exited with code 0."));
        assert!(is_terminal_log_impl("[command timed out after 60s]"));
        assert!(is_task_finished_impl("Task task-7 finished with result: ok"));
        assert!(!is_task_finished_impl("Still processing batch 4/10"));
    }

    #[test]
    fn test_zero_copy_buffer_apis() {
        let ndjson = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"stopReason\":\"end_turn\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"s\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"hello \"}}}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"s\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"world\"}}}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"s\",\"update\":{\"sessionUpdate\":\"tool_call_update\",\"toolCallId\":\"tc-1\",\"name\":\"run_command\",\"status\":\"completed\",\"rawOutput\":\"Tool is running as a background task with task id: s/task-77\"}}}\n"
        );
        let summary = extract_acp_stream_summary_impl(ndjson.as_bytes());
        assert_eq!(summary.total_lines, 4);
        assert_eq!(summary.parsed_frames, 4);
        assert_eq!(summary.response_count, 1);
        assert_eq!(summary.text_chunk_count, 2);
        assert_eq!(summary.tool_event_count, 1);
        assert_eq!(summary.bg_handoff_count, 1);
        assert_eq!(summary.accumulated_text, "hello world");
        assert_eq!(summary.task_ids, vec!["task-77"]);

        let tools = b"mcp__github__create_pull_request\nmcp__github__create_pull_request\nbash";
        let packed = compact_tool_aliases_buffer_impl(tools, 44);
        assert_eq!(
            String::from_utf8(packed).unwrap(),
            "gh_create_pull_request\ngh_create_pull_request__2\nbash"
        );

        let sig_buf = b"normal line\0Tool is running as a background task with task id: c/task-9\0The command exited with code 0.";
        let (flags, h, term, fin, tid) = scan_background_signals_buffer_impl(sig_buf);
        assert_eq!(flags, vec![0, 1 | 8, 2 | 4]);
        assert_eq!((h, term, fin, tid), (1, 1, 1, 1));
    }

}
