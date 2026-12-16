use serde_json::{json, Value};
use std::{io::{BufRead, BufReader}, time::Duration};

const SOURCES: [&str; 5] = ["xiaomitou", "xiaoxiaomitou", "mitouzi", "adada", "ada"];

// Only the manager can request a search. Do not accept arbitrary filenames.
pub fn search(request: Value) -> Result<Value, String> {
  let root = request["root"].as_str().unwrap_or_default().trim();
  let source = request["source"].as_str().unwrap_or_default();
  let query = request["query"].as_str().unwrap_or_default().trim().to_lowercase();
  let offset = request["offset"].as_u64().unwrap_or_default();
  if !SOURCES.contains(&source) || query.is_empty() {
    return Err("请检查账号和关键词".into());
  }
  let mut url = reqwest::Url::parse(root).map_err(|e| e.to_string())?;
  if !matches!(url.scheme(), "http" | "https") || url.query().is_some() || url.fragment().is_some() {
    return Err("请输入 HTTP 或 HTTPS 目录地址".into());
  }
  url.path_segments_mut().map_err(|_| "无效目录地址")?
    .pop_if_empty().push(&format!("{source}.jsonl"));
  let response = reqwest::blocking::Client::builder()
    .no_proxy()
    .redirect(reqwest::redirect::Policy::none())
    .connect_timeout(Duration::from_secs(5))
    .timeout(Duration::from_secs(60))
    .build().and_then(|client| client.get(url).send()).map_err(|e| e.to_string())?;
  if !response.status().is_success() { return Err(response.status().to_string()); }
  // Backups are grouped by chat. Page by (ordinal within chat, chat), not file position.
  let mut counts = std::collections::BTreeMap::new();
  let mut page = std::collections::BTreeMap::new();
  let limit = offset.saturating_add(50);
  let mut total = 0u64;
  let mut skipped = 0usize;
  for line in BufReader::with_capacity(128 * 1024, response).split(b'\n') {
    let line = line.map_err(|e| e.to_string())?;
    let bytes = line.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&line);
    if bytes.iter().all(u8::is_ascii_whitespace) { continue; }
    let Ok(row) = serde_json::from_slice::<Value>(bytes) else { skipped += 1; continue; };
    let field = |key: &str| match &row[key] {
      Value::Null => String::new(),
      Value::String(s) => s.clone(),
      other => other.to_string(),
    };
    let chat = field("chat");
    let chat = if chat.trim().is_empty() { field("chat_id") } else { chat };
    let meta = [field("时间"), field("说话人"), field("message_id")].join(" · ");
    let body = field("正文");
    let lower = body.to_lowercase();
    let pos = lower.find(&query);
    if pos.is_none() && !chat.to_lowercase().contains(&query) && !meta.to_lowercase().contains(&query) { continue; }
    total += 1;
    let ordinal = counts.entry(chat.clone()).or_insert(0u64);
    *ordinal += 1;
    let key = (*ordinal, chat.clone());
    if page.len() as u64 >= limit && page.last_key_value().is_some_and(|(last, _)| last < &key) { continue; }
    let start = lower[..pos.unwrap_or(0)].chars().count().saturating_sub(45);
    let mut chars = body.chars().skip(start);
    let mut text = String::new();
    if start > 0 { text.push('…'); }
    text.extend(chars.by_ref().take(240));
    if chars.next().is_some() { text.push('…'); }
    page.insert(key, json!({"chat":chat,"meta":meta,"text":text}));
    if page.len() as u64 > limit { page.pop_last(); }
  }
  let hits: Vec<_> = page.into_values().skip(offset as usize).collect();
  Ok(json!({"hits":hits,"total":total,"skipped":skipped}))
}
