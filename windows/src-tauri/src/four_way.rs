//! Windows-only bridge. No credentials in manager snapshots, backups or errors.
use reqwest::{Client, RequestBuilder};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, ptr::null_mut, time::Duration};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

type Result<T> = std::result::Result<T, String>;
const STORAGE: &str = "四方桥本地存储失败";
const MEMBERS: &[&str] = &["leo", "xiaomitou", "xiaoxiaomitou", "mitouzi", "mimi", "adada"];

fn dpapi(data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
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
  let db = Connection::open(path).map_err(|_| STORAGE)?;
  db.execute_batch("PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, data BLOB NOT NULL);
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

fn persist(path: &Path, scope: &str, messages: &[Value]) -> Result<()> {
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
    messages.push(decode(row.get(1).map_err(|_| STORAGE)?)?);
  }
  Ok(json!({"messages":messages, "cursor":cursor}))
}

pub async fn dispatch(dir: PathBuf, method: &str, arg: &Value) -> Result<Value> {
  std::fs::create_dir_all(&dir).map_err(|_| STORAGE)?;
  let path = dir.join("four-way.sqlite");
  if method == "fourWaySave" {
    let url = url::Url::parse(field(arg,"url")?).map_err(|_| "地址无效")?;
    let member = field(arg,"member")?;
    let key = field(arg,"key")?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some()
      || url.query().is_some() || url.fragment().is_some() || !MEMBERS.contains(&member)
      || !key.bytes().all(|b| b.is_ascii_graphic()) { return Err("请检查 HTTPS 地址、成员和 Key".into()); }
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
      let mut m = json!({"from":member,"to":to,"text":text});
      let res = request(http.post(format!("{url}/v1/send")).json(&m),key).await?;
      if res["ok"] != true { return Err("发送未确认".into()); }
      m["id"] = json!(field(&res,"id")?);
      persist(&path,&scope,&[m]).map_err(|_| "桥已发送，本地保存失败，请勿重发")?;
    }
    "fourWayPoll" => {
      let res = request(http.get(format!("{url}/v1/inbox?wait=25")),key).await?;
      let batch = res["messages"].as_array().ok_or("收件箱返回异常")?;
      if batch.is_empty() { return Ok(Value::Null); }
      for m in batch {
        if m["to"] != "group" && m["to"] != member { return Err("成员与 Key 不匹配".into()); }
        field(m,"from")?;
        field(m,"text")?;
        field(m,"id")?;
      }
      if config(&open(&path)?)?["revision"] != c["revision"] { return Ok(Value::Null); }
      // The inbox is shared by all clients of this member. Never consume it.
      persist(&path,&scope,batch)?;
    }
    _ => return Err("未知桥操作".into()),
  }
  Ok(Value::Null)
}
