use serde_json::{json, Value};
use std::{collections::HashMap, sync::{Arc, Mutex, OnceLock}, time::{Duration, Instant}};

const SOURCES: [&str; 5] = ["xiaomitou", "xiaoxiaomitou", "mitouzi", "adada", "ada"];

// Filter switches re-query with parameters; a short in-memory cache keeps
// them from re-downloading the whole JSONL each time.
fn cache() -> &'static Mutex<HashMap<String, (Instant, Arc<Vec<u8>>)>> {
  static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Arc<Vec<u8>>)>>> = OnceLock::new();
  CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

// Four-character Chinese searches often combine two concepts (city + item).
// Match both in either order, including chat title + body. A single concept
// is only a labelled fallback when the source has no complete matches.
fn term_pair(query: &str) -> Option<(&str, &str)> {
  if query.len() != 12 || !query.chars().all(|c| ('一'..='鿿').contains(&c)) { return None; }
  Some(query.split_at(6))
}

fn pair_position(body: &str, chat: &str, (a,b): (&str,&str)) -> Option<(bool,usize)> {
  let left = body.find(a);
  let right = body.find(b);
  let pos = left.into_iter().chain(right).min()?;
  let both = (left.is_some() || chat.contains(a)) && (right.is_some() || chat.contains(b));
  Some((both,pos))
}

// Keep exact matches first. Short Chinese queries may span intervening
// cities, dates or punctuation. Bound the distance to avoid unrelated hits.
fn match_position(text: &str, query: &str) -> Option<usize> {
  if let Some(pos) = text.find(query) { return Some(pos); }
  let mut letters = query.chars().filter(|c| !c.is_whitespace());
  let first = letters.next()?;
  if !(3..=24).contains(&letters.clone().count()) || !query.contains(|c| ('一'..='鿿').contains(&c)) {
    return None;
  }
  for (pos, _) in text.match_indices(first) {
    let mut span = text[pos+first.len_utf8()..].chars().take(40);
    if letters.clone().all(|c| span.by_ref().any(|ch| ch == c)) { return Some(pos); }
  }
  None
}

#[test]
fn chinese_search() {
  assert_eq!(match_position("去徐州的往返机票", "徐州机票"), Some(3));
  assert_eq!(match_position("徐州到上海", "徐州机票"), None);
  let pair = term_pair("徐州机票").unwrap();
  assert_eq!(pair_position("机票去徐州", "", pair), Some((true,0)));
  assert_eq!(pair_position("明天的机票", "去徐州", pair), Some((true,9)));
  assert_eq!(pair_position("去徐州", "", pair), Some((false,3)));
  assert_eq!(pair_position("徐汇机场", "", pair), None);
  assert_eq!(term_pair("test12345678"), None);
  assert_eq!(match_position("x机票", "机票"), Some(1));
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
  let y = if m <= 2 { y - 1 } else { y };
  let era = if y >= 0 { y } else { y - 399 } / 400;
  let yoe = y - era * 400;
  let mp = ((m + 9) % 12) as i64;
  let doy = (153 * mp + 2) / 5 + d as i64 - 1;
  let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  era * 146097 + doe - 719468
}

// Epoch milliseconds from ISO-8601 / "YYYY-MM-DD HH:MM:SS" / epoch s|ms.
// Naive timestamps are treated as UTC; backups carry offsets in practice.
fn parse_ts(raw: &str) -> Option<i64> {
  let s = raw.trim();
  if s.is_empty() { return None; }
  if s.bytes().all(|b| b.is_ascii_digit()) {
    let n: i64 = s.parse().ok()?;
    return Some(if s.len() <= 10 { n * 1000 } else { n });
  }
  let b = s.as_bytes();
  if b.len() < 10 || b[4] != b'-' || b[7] != b'-' { return None; }
  let num = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
  let (y, mo, d) = (num(0, 4)?, num(5, 7)? as u32, num(8, 10)? as u32);
  if !(1..=12).contains(&mo) || !(1..=31).contains(&d) { return None; }
  let mut secs = days_from_civil(y, mo, d) * 86400;
  let mut ms = 0i64;
  if b.len() > 10 {
    if !matches!(b[10], b'T' | b' ') || b.len() < 19 { return None; }
    let (hh, mm, ss) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if hh > 23 || mm > 59 || ss > 60 { return None; }
    secs += hh * 3600 + mm * 60 + ss;
    let mut i = 19;
    if b.get(i) == Some(&b'.') {
      let start = i + 1;
      while b.get(i + 1).is_some_and(u8::is_ascii_digit) { i += 1; }
      let frac = &s[start..=i];
      ms = format!("{frac:0<3}")[..3].parse().unwrap_or(0);
      i += 1;
    }
    match b.get(i) {
      None | Some(b'Z') | Some(b'z') => {}
      Some(sign @ (b'+' | b'-')) => {
        let rest = s[i + 1..].replace(':', "");
        if rest.len() < 4 { return None; }
        let oh: i64 = rest[..2].parse().ok()?;
        let om: i64 = rest[2..4].parse().ok()?;
        let off = oh * 3600 + om * 60;
        secs += if *sign == b'+' { -off } else { off };
      }
      _ => return None,
    }
  }
  Some(secs * 1000 + ms)
}

// Only the manager can request a search. Do not accept arbitrary filenames.
pub fn search(request: Value) -> Result<Value, String> {
  let root = request["root"].as_str().unwrap_or_default().trim();
  let source = request["source"].as_str().unwrap_or_default();
  let query = request["query"].as_str().unwrap_or_default().trim().to_lowercase();
  let offset = request["offset"].as_u64().unwrap_or_default();
  let since = request["since"].as_i64();
  if !SOURCES.contains(&source) || query.is_empty() {
    return Err("请检查账号和关键词".into());
  }
  let mut url = reqwest::Url::parse(root).map_err(|e| e.to_string())?;
  if !matches!(url.scheme(), "http" | "https") || url.query().is_some() || url.fragment().is_some() {
    return Err("请输入 HTTP 或 HTTPS 目录地址".into());
  }
  url.path_segments_mut().map_err(|_| "无效目录地址")?
    .pop_if_empty().push(&format!("{source}.jsonl"));
  let key = url.to_string();
  let cached = cache().lock().ok()
    .and_then(|c| c.get(&key).filter(|(at, _)| at.elapsed() < Duration::from_secs(300)).map(|(_, v)| Arc::clone(v)));
  let bytes = match cached {
    Some(v) => v,
    None => {
      let response = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(60))
        .build().and_then(|client| client.get(url).send()).map_err(|e| e.to_string())?;
      if !response.status().is_success() { return Err(response.status().to_string()); }
      let body = Arc::new(response.bytes().map_err(|e| e.to_string())?.to_vec());
      if body.len() <= 32 * 1024 * 1024 {
        if let Ok(mut c) = cache().lock() { c.insert(key, (Instant::now(), Arc::clone(&body))); }
      }
      body
    }
  };
  // Backups are grouped by chat. Page by (ordinal within chat, chat), not file position.
  let mut counts = std::collections::BTreeMap::new();
  let mut page = std::collections::BTreeMap::new();
  let limit = offset.saturating_add(50);
  let mut total = 0u64;
  let pair = term_pair(&query);
  let mut partial = false;
  let mut skipped = 0usize;
  for line in bytes.split(|b| *b == b'\n') {
    let bytes = line.strip_prefix(b"\xef\xbb\xbf").unwrap_or(line);
    if bytes.iter().all(u8::is_ascii_whitespace) { continue; }
    let Ok(row) = serde_json::from_slice::<Value>(bytes) else { skipped += 1; continue; };
    let field = |key: &str| match &row[key] {
      Value::Null => String::new(),
      Value::String(s) => s.clone(),
      other => other.to_string(),
    };
    let chat = field("chat");
    let chat = if chat.trim().is_empty() { field("chat_id") } else { chat };
    // Structured time + speaker for the UI; message_id never leaves here.
    let ts = parse_ts(&field("时间")).or_else(|| parse_ts(&field("ts"))).or_else(|| parse_ts(&field("timestamp")));
    if let Some(since) = since {
      if ts.is_none_or(|t| t < since) { continue; }
    }
    let speaker = field("说话人");
    let body = ["正文", "text", "content", "message"].into_iter()
      .map(field).find(|s| !s.trim().is_empty()).unwrap_or_default();
    let lower = body.to_lowercase();
    let mut pos = match_position(&lower, &query);
    let mut weak = false;
    if pos.is_none() && match_position(&chat.to_lowercase(), &query).is_none() && !speaker.to_lowercase().contains(&query) {
      let Some((both,start)) = pair.and_then(|terms| pair_position(&lower,&chat,terms)) else { continue; };
      weak = !both;
      pos = Some(start);
    }
    // Keep the same bounded pagination for both tiers without scanning twice.
    if weak && !partial && total > 0 { continue; }
    if !weak && partial {
      counts.clear();
      page.clear();
      total = 0;
    }
    partial = weak;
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
    page.insert(key, json!({"chat":chat,"speaker":speaker,"ts":ts,"text":text}));
    if page.len() as u64 > limit { page.pop_last(); }
  }
  let hits: Vec<_> = page.into_values().skip(offset as usize).collect();
  Ok(json!({"hits":hits,"partial":partial,"total":total,"skipped":skipped}))
}

#[cfg(test)]
mod tests {
  use super::parse_ts;
  #[test]
  fn iso_offsets() {
    assert_eq!(parse_ts("2026-12-16T18:30:00+13:00"), parse_ts("2026-12-16T05:30:00Z"));
    assert_eq!(parse_ts("2026-12-16T05:30:00.500Z").unwrap() % 1000, 500);
    assert_eq!(parse_ts("1797399000"), Some(1797399000000));
    assert_eq!(parse_ts("not a date"), None);
  }
}
