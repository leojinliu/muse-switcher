//! Windows-only bridge. No credentials in manager snapshots, backups or errors.
use reqwest::{Client, RequestBuilder};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, ptr::null_mut, time::Duration};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

type Result<T> = std::result::Result<T, String>;
const STORAGE: &str = "四方桥本地存储失败";
const MEMBERS: &[&str] = &["leo", "xiaomitou", "xiaoxiaomitou", "mitouzi", "mimi", "adada"];

pub(crate) fn dpapi(data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
  let input = CRYPT_INTEGER_BLOB {
    cbData: data.len().try_into().map_err(|_| STORAGE)?,
    pbData: data.as_ptr() as *mut u8,
  };
  let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
  // DPAPI reads input for this call only. Successful output belongs to LocalFree.
  unsafe {
    let ok = if encrypt {
      CryptProtectData(&input, null_mut(), null_mut(), null_mut(), null_mut(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
    } else {
      CryptUnprotectData(&input, null_mut(), null_mut(), null_mut(), null_mut(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
    };
    if ok == 0 { return Err("Windows 用户加解密失败".into()); }
    let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
    LocalFree(out.pbData.cast());
    Ok(bytes)
  }
}

fn decode(data: Vec<u8>) -> Result<Value> {
  serde_json::from_slice(&dpapi(&data, false)?).map_err(|_| STORAGE.into())
}

fn open(path: &Path) -> Result<Connection> {
  if !path.try_exists().map_err(|_| STORAGE)? {
    match std::fs::File::create_new(path) {
      Ok(_) => (),
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
      Err(_) => return Err(STORAGE.into()),
    }
  }
  crate::vault::protect(path)?;
  let db = Connection::open(path).map_err(|_| STORAGE)?;
  db.execute_batch("PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS deliveries (scope TEXT, rid TEXT, digest BLOB NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('sending','accepted','failed')), PRIMARY KEY(scope,rid));
    CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS cursors (scope TEXT PRIMARY KEY, mid TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (scope TEXT, mid TEXT, data BLOB NOT NULL, UNIQUE(scope,mid));")
    .map_err(|_| STORAGE)?;
  Ok(db)
}

fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
  v[name].as_str().filter(|s| !s.trim().is_empty()).ok_or_else(|| "四方桥字段缺失或格式错误".into())
}

fn config(db: &Connection) -> Result<Value> {
  let data = db.query_row("SELECT data FROM config WHERE id=1", [], |r| r.get(0))
    .optional().map_err(|_| STORAGE)?;
  Ok(data.map(decode).transpose()?.unwrap_or(Value::Null))
}

fn public(c: &Value) -> Value {
  json!({"url":c["url"], "member":c["member"], "revision":c["revision"]})
}

async fn request(req: RequestBuilder, key: &str) -> Result<Value> {
  let res = req.bearer_auth(key).send().await.map_err(|_| "连接失败或超时")?;
  if !res.status().is_success() { return Err(format!("四方桥 HTTP {}", res.status().as_u16())); }
  res.json().await.map_err(|_| "四方桥返回格式异常".into())
}

fn persist(path: &Path, scope: &str, messages: &[Value], next: &str) -> Result<()> {
  let mut db = open(path)?;
  let tx = db.transaction().map_err(|_| STORAGE)?;
  for m in messages {
    let id = field(m,"id")?;
    if tx.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE scope=? AND mid=?)",
      params![scope,id], |r| r.get::<_,bool>(0)).map_err(|_| STORAGE)? { continue; }
    let bytes = dpapi(m.to_string().as_bytes(), true)?;
    tx.execute("INSERT INTO messages(scope,mid,data) VALUES (?,?,?) ON CONFLICT(scope,mid) DO NOTHING",
      params![scope, field(m,"id")?, bytes]).map_err(|_| STORAGE)?;
  }
  tx.execute("INSERT OR REPLACE INTO cursors(scope,mid) VALUES (?,?)", params![scope,next]).map_err(|_| STORAGE)?;
  tx.commit().map_err(|_| STORAGE.into())
}

fn history(path: &Path, scope: &str, after: i64) -> Result<Value> {
  let db = open(path)?;
  let mut stmt = db.prepare("SELECT rowid,data FROM messages WHERE scope=? AND rowid>? ORDER BY rowid LIMIT 200").map_err(|_| STORAGE)?;
  let mut rows = stmt.query(params![scope,after]).map_err(|_| STORAGE)?;
  let mut messages = Vec::new();
  let mut cursor = after;
  while let Some(row) = rows.next().map_err(|_| STORAGE)? {
    cursor = row.get(0).map_err(|_| STORAGE)?;
    let m = decode(row.get(1).map_err(|_| STORAGE)?)?;
    messages.push(json!({"id":m["id"],"from":m["from"],"to":m["to"],"text":m["text"],"ts":m["ts"]}));
  }
  Ok(json!({"messages":messages, "cursor":cursor}))
}

pub async fn dispatch(dir: PathBuf, method: &str, arg: &Value) -> Result<Value> {
  std::fs::create_dir_all(&dir).map_err(|_| STORAGE)?;
  let path = dir.join("four-way.sqlite");
  if method == "fourWaySave" {
    let url = url::Url::parse(field(arg,"url")?).map_err(|_| "地址无效")?;
    let member = field(arg,"member")?;
    let key = crate::vault::prompt("Muse Space Bridge Key")?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some()
      || url.query().is_some() || url.fragment().is_some() || !MEMBERS.contains(&member)
      || key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) { return Err("请检查 HTTPS 地址、成员和 Key".into()); }
    let c = json!({"url":url.as_str().trim_end_matches('/'),"member":member,"key":key,"revision":uuid::Uuid::new_v4().to_string()});
    let bytes = dpapi(c.to_string().as_bytes(),true)?;
    open(&path)?.execute("INSERT OR REPLACE INTO config VALUES (1,?)", [bytes]).map_err(|_| STORAGE)?;
    return Ok(public(&c));
  }
  if method == "fourWayDisable" {
    open(&path)?.execute("DELETE FROM config", []).map_err(|_| STORAGE)?;
    return Ok(Value::Null);
  }
  let c = config(&open(&path)?)?;
  if method == "fourWayConfig" { return Ok(public(&c)); }
  if c["revision"] != arg["revision"] { return Err("桥配置已变更".into()); }
  let url = field(&c,"url")?;
  let member = field(&c,"member")?;
  let key = field(&c,"key")?;
  let scope = format!("{url} {member}");
  if method == "fourWayHistory" { return history(&path, &scope, arg["after"].as_i64().unwrap_or(0)); }
  let http = Client::builder().timeout(Duration::from_secs(35)).redirect(reqwest::redirect::Policy::none())
    .build().map_err(|_| "四方桥网络初始化失败")?;
  match method {
    "fourWayUpload" => {
      use base64::{engine::general_purpose::STANDARD, Engine};
      use reqwest::multipart::{Form, Part};
      let name = field(arg,"name")?;
      let bytes = STANDARD.decode(field(arg,"data")?).map_err(|_| "附件编码错误")?;
      if bytes.len() > 10 * 1024 * 1024 { return Err("单文件上限 10 MB".into()); }
      let form = Form::new().part("file", Part::bytes(bytes).file_name(name.to_owned()));
      let res = request(http.post(format!("{url}/v1/upload")).multipart(form), key).await?;
      let fid = field(&res,"id")?;
      if res["ok"] != true || !fid.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("上传失败".into()); }
      return Ok(json!(format!("{url}/v1/file/{fid}")));
    }
    "fourWaySend" => {
      let to = field(arg,"to")?;
      let text = field(arg,"text")?;
      if to == member || (to != "group" && !MEMBERS.contains(&to)) || text.chars().count() > 4000 {
        return Err("收件人无效或超过 4000 字".into());
      }
      let m = json!({"from":member,"to":to,"text":text});
      use sha2::{Digest, Sha256};
      let rid = uuid::Uuid::parse_str(field(arg,"requestId")?).map_err(|_| "投递 ID 无效")?.to_string();
      let digest = Sha256::digest(m.to_string().as_bytes()).to_vec();
      // Atomic claim across concurrent IPC requests and process restarts.
      {
        let db = open(&path)?;
        if db.execute("INSERT INTO deliveries VALUES (?,?,?,'sending') ON CONFLICT(scope,rid)
          DO UPDATE SET state='sending' WHERE state='failed' AND digest=excluded.digest",
          params![scope,rid,digest]).map_err(|_| STORAGE)? == 0 {
          let accepted: bool = db.query_row("SELECT state='accepted' AND digest=? FROM deliveries WHERE scope=? AND rid=?",
            params![digest,scope,rid], |r| r.get(0)).map_err(|_| STORAGE)?;
          return if accepted { Ok(Value::Null) } else { Err("投递中、结果未知或 ID 冲突，请先核对历史".into()) };
        }
      }
      let response = http.post(format!("{url}/v1/send")).bearer_auth(key).header("Idempotency-Key", &rid)
        .json(&m).send().await;
      let state = match response {
        Err(e) if e.is_connect() || e.is_builder() => "failed",
        Ok(r) if matches!(r.status().as_u16(), 400 | 401 | 403 | 413 | 422 | 429) => "failed",
        Ok(r) if r.status().is_success() => {
          let v = r.json::<Value>().await.map_err(|_| "投递未确认，请先核对历史")?;
          if v["ok"] != true { return Err("投递未确认，请先核对历史".into()); }
          "accepted"
        }
        _ => return Err("投递未确认，请先核对历史".into()),
      };
      open(&path)?.execute("UPDATE deliveries SET state=? WHERE scope=? AND rid=? AND state='sending'",
        params![state,scope,rid]).map_err(|_| STORAGE)?;
      if state == "failed" { return Err("发送失败，可重试".into()); }
    }
    "fourWayPoll" => {
      // Serialize incremental pulls, including those triggered immediately after a send.
      static SYNC: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
      let _guard = SYNC.lock().await;
      let mut after: String = open(&path)?.query_row("SELECT mid FROM cursors WHERE scope=?", [&scope], |r| r.get(0))
        .optional().map_err(|_| STORAGE)?.unwrap_or_default();
      loop {
        let mut endpoint = url::Url::parse(&format!("{url}/v1/history")).map_err(|_| "地址无效")?;
        endpoint.query_pairs_mut().append_pair("after", &after).append_pair("limit", "200");
        let res = request(http.get(endpoint),key).await?;
        let batch = res["messages"].as_array().ok_or("历史返回异常")?;
        if batch.is_empty() { break; }
        let mut last = after.as_str();
        for m in batch {
          if m["to"] != "group" && m["to"] != member && m["from"] != member { return Err("成员与 Key 不匹配".into()); }
          field(m,"from")?;
          field(m,"text")?;
          let id = field(m,"id")?;
          if id <= last { return Err("历史游标未递增".into()); }
          last = id;
        }
        if field(&res,"next")? != last { return Err("历史游标不匹配".into()); }
        if config(&open(&path)?)?["revision"] != c["revision"] { return Err("桥配置已变更".into()); }
        persist(&path,&scope,batch,last)?;
        if batch.len() < 200 { break; }
        after = last.to_owned();
      }
    }
    _ => return Err("未知桥操作".into()),
  }
  Ok(Value::Null)
}
