use serde_json::{json, Value};
use std::{fs::File, io::{BufRead, BufReader}, path::Path};

const SOURCES: [&str; 5] = ["xiaomitou", "xiaoxiaomitou", "mitouzi", "adada", "ada"];

// Only the manager can request a search. Do not accept arbitrary filenames.
pub fn search(request: Value) -> Result<Value, String> {
  let root = Path::new(request["root"].as_str().unwrap_or_default());
  let source = request["source"].as_str().unwrap_or_default();
  let query = request["query"].as_str().unwrap_or_default().trim().to_lowercase();
  let offset = request["offset"].as_u64().unwrap_or_default();
  if !root.is_absolute() || !SOURCES.contains(&source) || query.is_empty() {
    return Err("请检查备份绝对路径、账号和关键词".into());
  }
  let file = File::open(root.join(format!("{source}.jsonl"))).map_err(|e| e.to_string())?;
  let mut hits = Vec::new();
  let mut total = 0u64;
  let mut skipped = 0usize;
  for line in BufReader::with_capacity(128 * 1024, file).split(b'\n') {
    let line = line.map_err(|e| e.to_string())?;
    let bytes = line.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&line);
    if bytes.iter().all(u8::is_ascii_whitespace) { continue; }
    let Ok(row) = serde_json::from_slice::<Value>(bytes) else { skipped += 1; continue; };
    let field = |key: &str| match &row[key] {
      Value::Null => String::new(),
      Value::String(s) => s.clone(),
      other => other.to_string(),
    };
    let meta = [field("chat"), field("时间"), field("说话人"), field("message_id")].join(" · ");
    let body = field("正文");
    let lower = body.to_lowercase();
    let pos = lower.find(&query);
    if pos.is_none() && !meta.to_lowercase().contains(&query) { continue; }
    total += 1;
    if total <= offset || hits.len() >= 50 { continue; }
    let start = lower[..pos.unwrap_or(0)].chars().count().saturating_sub(45);
    let mut chars = body.chars().skip(start);
    let mut text = String::new();
    if start > 0 { text.push('…'); }
    text.extend(chars.by_ref().take(240));
    if chars.next().is_some() { text.push('…'); }
    hits.push(json!({"meta":meta,"text":text}));
  }
  Ok(json!({"hits":hits,"total":total,"skipped":skipped}))
}
