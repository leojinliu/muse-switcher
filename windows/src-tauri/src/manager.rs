use crate::crypto_backup::{
  decrypt_backup_envelope, encrypt_backup_payload, extract_email_hint_from_cookies,
  format_cookies_export, is_muse_allowed_cookie_domain, normalize_account_proxy,
  parse_cookie_input, parse_legacy_chrome_export, pull_encrypted_webdav, push_encrypted_webdav,
  summarize_cookie_expiry, test_proxy_connection, test_webdav_connection,
};
use crate::group_engine::{
  build_group_member_prompt, build_review_stage_instruction, evaluate_account_quota,
  execute_local_cli_turn, execute_openai_api_turn, execute_plugin_webhook, parse_at_mentions,
  parse_skill_markdown, scan_capability_source_directory, scan_local_skills_directory,
  serialize_skill_markdown,
  slugify_skill_name, summarize_latest_round, validate_custom_plugin_manifest, AccountQuotaEval,
  EligibleMember,
};
use crate::models::{
  ensure_builtin_plugins, load_store_with_dirty,
  merge_site_adapters, now_ms, resolve_adapter_for_host, save_store_atomic, AccountBotState,
  AccountPageError, BackupPayload, CapabilityAccountSyncRecord, CookieSpec, DownloadItemRecord,
  ExternalAgentRecord, LocalCapabilityPackage,
  GroupChatMessage, GroupChatRecord, GroupMemberRole, GroupSharedSkill, ManagerSnapshot, MemberKey,
  MuseAccountRecord, MuseStoreFile, PluginSlashCommand, QuickPromptRecord, QuotaDetail,
  SiteAdapterConfig, SiteAdaptersSnapshot, SkillRecord, SyncImportSummary, UpdateState,
  WebDavConfig,
};
use crate::muse_scripts;
use crate::updater::{download_and_launch_windows_installer, fetch_latest_github_release};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager};
use tokio::sync::Mutex;
use url::Url;

// Each concurrent scan appends complete lines. Do not serialize scan replies,
// account records, WebView errors or unfiltered URLs here.
struct ScanLog {
  file: fs::File,
  account: String,
  started: std::time::Instant,
}

impl ScanLog {
  fn open(base: &std::path::Path, id: &str) -> Result<Self,String> {
    use sha2::{Digest, Sha256};
    let path = base.join("debug.log");
    if path.metadata().is_ok_and(|m| m.len() >= 10 * 1024 * 1024) {
      let _ = fs::rename(&path, base.join("debug.log.1"));
    }
    let file = fs::OpenOptions::new().create(true).append(true).open(path)
      .map_err(|_| "无法打开 debug.log，请检查数据目录权限".to_owned())?;
    let account = format!("{:x}", Sha256::digest(id.as_bytes()))[..12].to_owned();
    Ok(Self { file, account, started: std::time::Instant::now() })
  }

  fn event(&self, action: &str, event: &str, details: Value) {
    use std::io::Write;
    let line = json!({"timeMs":now_ms(),"account":self.account,"action":action,
      "elapsedMs":self.started.elapsed().as_millis(),"event":event,"details":details});
    if (&self.file).write_all(format!("{line}\n").as_bytes()).is_err() { eprintln!("debug.log write failed"); }
  }
}

// Must match --sidebar-w in src/renderer/styles.css. v1.8.34 widened the
// CSS sidebar to 330px but this stayed 284, so the native account WebView
// started 46px too far left and covered the cards' right edge (clipped
// quota text + phantom horizontal scrollbar). Change both together.
const SIDEBAR_WIDTH: f64 = 330.0;
const TOP_BAR_HEIGHT: f64 = 44.0;
const ACCOUNT_SUBBAR_HEIGHT: f64 = 44.0;
const MAX_WARM_VIEWS: usize = 8;
const AUTO_ROUTE_COOLDOWN_MS: i64 = 45_000;
const SPACE_STORAGE_MAGIC: &[u8] = b"MuseSpace-LS-1\0";
const SPACE_STORAGE_MAX_KEYS: usize = 128;
const SPACE_STORAGE_MAX_BYTES: usize = 128 * 1024;

/// New-window requests (window.open / target=_blank) inside account and
/// external web views. Without a handler Tauri/wry denies them, so links
/// and "new page" actions inside Muse silently did nothing on Windows
/// (macOS already creates a popup webview). Allow http/https/about:blank
/// popups so WebView2 opens them in the same profile; hand other schemes
/// (mailto:, tel:, ...) to the OS and deny the in-app popup.
fn handle_new_window_request<R: tauri::Runtime>(url: Url) -> tauri::webview::NewWindowResponse<R> {
  match url.scheme() {
    "http" | "https" | "about" => tauri::webview::NewWindowResponse::Allow,
    _ => {
      let _ = open::that_detached(url.as_str());
      tauri::webview::NewWindowResponse::Deny
    }
  }
}

struct WarmEntry {
  account_id: String,
  webview_label: String,
  ready: bool,
  is_foreground: bool,
  avatar_verified: bool,
  pending_usage: Option<i32>,
  last_used_ms: i64,
}

// One validated native Space, either visible or parked for a short reopen.
struct WarmSpace {
  label: String,
  dir: PathBuf,
  key: (String, String, String, Option<String>), // profile, slug, requested URL, proxy
  resolved: String,
  parked: Option<std::time::Instant>,
}

struct SpaceViewState {
  label: String,
  dir: PathBuf,
  slug: String,
  x: f64,
  y: f64,
  w: f64,
  h: f64,
  zoom: f64,
  revealed: bool,
  seq: u64,
}

struct InnerState {
  user_data_dir: PathBuf,
  store_path: Option<PathBuf>,
  skills_dir: PathBuf,
  store: MuseStoreFile,
  active_section: String,
  active_account_id: Option<String>,
  active_external_web_id: Option<String>,
  external_web_labels: HashMap<String, String>,
  active_group_id: Option<String>,
  modal_open: bool,
  sidebar_collapsed: bool,
  mini_mode: bool,
  pre_mini_size: Option<(f64, f64)>,
  active_zoom: HashMap<String, f64>,
  notice: Option<String>,
  update_state: UpdateState,
  warm_pool: HashMap<String, WarmEntry>,
  notify_views: HashMap<String, String>,
  // Dynamic Space native child view.
  warm_space: Option<WarmSpace>,
  space_view: Option<SpaceViewState>,
  space_view_seq: u64,
  account_errors: HashMap<String, String>,
  account_bot_states: HashMap<String, String>,
  syncing_account_ids: HashSet<String>,
  typed_email_hints: HashMap<String, String>,
  busy_members: HashSet<String>,
  in_flight_group_counts: HashMap<String, usize>,
  active_member_turns: HashSet<String>,
  cooldown_until_ms: HashMap<String, i64>,
  last_assigned_ms: HashMap<String, i64>,
  sticky_channel_account: HashMap<String, MemberKey>,
  group_context_synced: HashMap<String, String>,
  downloads: Vec<DownloadItemRecord>,
  pending_dl_by_url: HashMap<String, VecDeque<(String, PathBuf)>>,
}

pub(crate) const LOCKED: &str = "保险箱初始化失败，当前为只读模式。请检查 Windows 用户、文件权限和 debug.log 后重启，勿删除原配置。";

fn data_root() -> PathBuf {
  let roaming = dirs::data_dir().unwrap_or_else(|| PathBuf::from("."));
  let current = roaming.join("MuseSpace");
  let legacy = roaming.join("MuseSwitcher");
  let file = "muse-switcher-store.json";
  if matches!(current.join(file).try_exists(), Ok(false)) &&
      (legacy.join(file).exists() || (!current.exists() && legacy.is_dir())) { legacy } else { current }
}

// Fixed stage names only: never include panic payloads, paths or store data.
pub(crate) fn startup_log(stage: &'static str) {
  let base = data_root();
  let _ = fs::create_dir_all(&base);
  let log = ScanLog::open(&base, "startup").or_else(|err| {
    let fallback = dirs::data_local_dir().ok_or(err)?.join("MuseSpace");
    let _ = fs::create_dir_all(&fallback);
    ScanLog::open(&fallback, "startup")
  });
  if let Ok(log) = log {
    log.event("startup", stage, json!({"version":env!("CARGO_PKG_VERSION")}));
  }
}

impl InnerState {
  fn save(&self) -> Result<(), String> {
    save_store_atomic(&self.store, self.store_path.as_deref().ok_or(LOCKED)?)
  }
}

pub struct AppManager {
  pub(crate) read_only: bool,
  inner: Mutex<InnerState>,
}

impl AppManager {
  pub fn new(app_version: &str) -> Self {
    // Keep WebView2 profiles and the account store together at their original path.
    let base = data_root();
    let skills_dir = base.join("skills");
    let _ = fs::create_dir_all(&skills_dir);
    let store_path = base.join("muse-switcher-store.json");
    // load_store_with_dirty 负责首次播种（默认账号 / web 预设）并报告是否改动；
    // 改动立即落盘，避免每次启动重复播种或生成新账号 ID。
    startup_log("store.check");
    let mut read_only = false;
    let mut recovery = Vec::new();
    let loaded = std::panic::catch_unwind(std::panic::AssertUnwindSafe(||
      load_store_with_dirty(&store_path, &mut recovery)));
    let (mut store, seeded_dirty) = match loaded {
      Ok(Ok(loaded)) => loaded,
      _ => {
        startup_log("store.load_failed");
        read_only = true;
        (crate::models::recovery_store(&base, recovery), false)
      }
    };
    let active_account_id = store
      .last_active_account_id
      .clone()
      .filter(|id| store.accounts.iter().any(|a| &a.id == id))
      .or_else(|| store.accounts.first().map(|a| a.id.clone()));
    if store.last_active_account_id != active_account_id {
      store.last_active_account_id = active_account_id.clone();
    }
    // 分屏账号失效时自动修正：第二账号失效则第三账号顶上（降为双屏），
    // 都失效则关闭分屏；三屏第三账号失效只降为双屏。
    let split_before = (
      store.split_view_enabled,
      store.split_second_account_id.clone(),
      store.split_pane_count,
      store.split_third_account_id.clone(),
    );
    Self::normalize_split_store(&mut store, active_account_id.as_deref());
    let split_dirty = split_before
      != (
        store.split_view_enabled,
        store.split_second_account_id.clone(),
        store.split_pane_count,
        store.split_third_account_id.clone(),
      );
    if !read_only && (seeded_dirty || split_dirty) {
      startup_log("store.encrypt_and_commit");
      match std::panic::catch_unwind(|| save_store_atomic(&store, &store_path)) {
        Ok(Ok(())) => (),
        Ok(Err(e)) => {
          // Only static vault errors, not underlying OS or serialization messages.
          startup_log(match e.as_str() {
            "DPAPI 加密失败" => "store.encrypt_failed",
            "无法验证临时文件权限" => "store.temp_acl_failed",
            "无法替换加密配置" => "store.rename_failed",
            _ => "store.save_failed",
          });
          read_only = true;
        }
        Err(_) => read_only = true,
      }
      if read_only {
        store = crate::models::recovery_store(&base, store.accounts);
      }
    }
    startup_log(if read_only { "store.read_only" } else { "store.ready" });
    let active_group_id = store.group_chats.first().map(|g| g.id.clone());

    Self {
      read_only,
      inner: Mutex::new(InnerState {
        user_data_dir: base,
        store_path: (!read_only).then_some(store_path),
        skills_dir,
        store,
        active_section: "accounts".into(),
        active_account_id,
        active_external_web_id: None,
        external_web_labels: HashMap::new(),
        active_group_id,
        modal_open: false,
        sidebar_collapsed: false,
        mini_mode: false,
        pre_mini_size: None,
        active_zoom: HashMap::new(),
        notice: read_only.then(|| LOCKED.to_owned()),
        update_state: UpdateState::initial(app_version),
        warm_pool: HashMap::new(),
        notify_views: HashMap::new(),
        warm_space: None,
        space_view: None,
        space_view_seq: 0,
        account_errors: HashMap::new(),
        account_bot_states: HashMap::new(),
        syncing_account_ids: HashSet::new(),
        typed_email_hints: HashMap::new(),
        busy_members: HashSet::new(),
        in_flight_group_counts: HashMap::new(),
        active_member_turns: HashSet::new(),
        cooldown_until_ms: HashMap::new(),
        last_assigned_ms: HashMap::new(),
        sticky_channel_account: HashMap::new(),
        group_context_synced: HashMap::new(),
        downloads: Vec::new(),
        pending_dl_by_url: HashMap::new(),
      }),
    }
  }

  pub async fn minimize_to_tray_enabled(&self) -> bool {
    self.inner.lock().await.store.settings.minimize_to_tray
  }

  fn make_snapshot_locked(st: &InnerState) -> ManagerSnapshot {
    let adapters = merge_site_adapters(&st.store.site_adapter_overrides);
    let ov_json = if st.store.site_adapter_overrides.is_empty() {
      String::new()
    } else {
      serde_json::to_string_pretty(&st.store.site_adapter_overrides).unwrap_or_default()
    };
    ManagerSnapshot {
      read_only: st.store_path.is_none(),
      platform: if cfg!(windows) { "win32" } else { "darwin" }.into(),
      app_version: st.update_state.current_version.clone(),
      active_section: st.active_section.clone(),
      accounts: st.store.accounts.clone(),
      active_account_id: st.active_account_id.clone(),
      split_view_enabled: st.store.split_view_enabled,
      split_second_account_id: st.store.split_second_account_id.clone(),
      split_pane_count: st.store.split_pane_count,
      split_third_account_id: st.store.split_third_account_id.clone(),
      active_external_web_id: st.active_external_web_id.clone(),
      warm_account_ids: st
        .warm_pool
        .iter()
        .filter(|(k, e)| e.ready || Some((*k).clone()) == st.active_account_id)
        .map(|(k, _)| k.clone())
        .collect(),
      account_errors: st
        .account_errors
        .iter()
        .map(|(k, v)| AccountPageError {
          account_id: k.clone(),
          message: v.clone(),
        })
        .collect(),
      account_bot_states: st
        .account_bot_states
        .iter()
        .map(|(k, v)| AccountBotState {
          account_id: k.clone(),
          status: v.clone(),
        })
        .collect(),
      syncing_account_ids: st.syncing_account_ids.iter().cloned().collect(),
      group_chats: st.store.group_chats.clone(),
      active_group_id: st.active_group_id.clone(),
      external_agents: st.store.external_agents.iter().cloned().map(|mut e| { e.api_key = None;
        if e.base_url.as_deref().is_some_and(|v| crate::vault::validate_endpoint(v).is_err()) { e.base_url = None; }
        e }).collect(),
      skills: st.store.skills.clone(),
      plugins: st.store.plugins.iter().cloned().map(|mut p| {
        p.config.clear();
        for w in p.webhooks.iter_mut().flatten() {
          w.headers = None; w.url.clear(); w.body_template = None;
        }
        p
      }).collect(),
      quick_prompts: st.store.quick_prompts.clone(),
      site_adapters: SiteAdaptersSnapshot {
        adapters,
        has_overrides: !st.store.site_adapter_overrides.is_empty(),
        override_json: ov_json,
      },
      settings: { let mut cfg = st.store.settings.clone(); cfg.webdav.password.clear();
        if crate::vault::validate_endpoint(&cfg.webdav.url).is_err() { cfg.webdav.url.clear(); }
        cfg },
      global_shortcut_active: false,
      global_shortcut_error: None,
      notice: st.notice.clone(),
      user_data_dir: st.user_data_dir.to_string_lossy().to_string(),
      skills_dir: st.skills_dir.to_string_lossy().to_string(),
      update_state: st.update_state.clone(),
      downloads: st.downloads.clone(),
      scanned_capabilities: st.store.scanned_capabilities.clone(),
      capability_sync_records: st.store.capability_sync_records.clone(),
    }
  }

  fn emit_snapshot_value(app: &AppHandle, snap: &ManagerSnapshot) {
    if let Some(mgr_wv) = app.get_webview("manager") {
      if let Ok(json) = serde_json::to_string(snap) {
        let js = format!("window.__museOnSnapshot && window.__museOnSnapshot({json});");
        let _ = mgr_wv.eval(&js);
      }
    }
  }

  async fn emit_snapshot(&self, app: &AppHandle) -> ManagerSnapshot {
    let snap = {
      let st = self.inner.lock().await;
      Self::make_snapshot_locked(&st)
    };
    Self::emit_snapshot_value(app, &snap);
    snap
  }

  async fn persist_and_emit(&self, app: &AppHandle) -> ManagerSnapshot {
    let snap = {
      let st = self.inner.lock().await;
      let mut snapshot = Self::make_snapshot_locked(&st);
      if let Err(e) = st.save() {
        snapshot.notice = Some(e);
      }
      snapshot
    };
    Self::emit_snapshot_value(app, &snap);
    snap
  }

  fn discard_warm_space(app: &AppHandle, st: &mut InnerState, id: &str) {
    if st.warm_space.as_ref().is_some_and(|e| e.key.0 == id) {
      if let Some(wv) = st.warm_space.take().and_then(|e| app.get_webview(&e.label)) {
        let _ = wv.close();
      }
    }
  }

  fn space_storage_path(dir: &std::path::Path, slug: &str) -> Option<PathBuf> {
    if slug.is_empty()
      || slug.len() > 128
      || !slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
      return None;
    }
    Some(dir.join("space-storage").join(format!("{slug}.bin")))
  }

  fn load_space_storage(dir: &std::path::Path, slug: &str) -> (i64, HashMap<String, String>) {
    let Some(path) = Self::space_storage_path(dir, slug) else {
      return (0, HashMap::new());
    };
    if !path.is_file() || crate::vault::protect(&path).is_err() {
      return (0, HashMap::new());
    }
    let Ok(raw) = fs::read(&path) else {
      return (0, HashMap::new());
    };
    let Some(enc) = raw.strip_prefix(SPACE_STORAGE_MAGIC) else {
      return (0, HashMap::new());
    };
    let Ok(plain) = crate::four_way::dpapi(enc, false) else {
      return (0, HashMap::new());
    };
    let Ok(v) = serde_json::from_slice::<Value>(&plain) else {
      return (0, HashMap::new());
    };
    let ts = v["ts"].as_i64().unwrap_or(0);
    let mut out = HashMap::new();
    if let Some(obj) = v["data"].as_object() {
      let mut total = 0usize;
      for (k, val) in obj.iter().take(SPACE_STORAGE_MAX_KEYS) {
        if let Some(s) = val.as_str() {
          total += k.len() + s.len();
          if total > SPACE_STORAGE_MAX_BYTES {
            break;
          }
          out.insert(k.clone(), s.to_owned());
        }
      }
    }
    (ts, out)
  }

  fn save_space_storage(
    dir: &std::path::Path,
    slug: &str,
    ts: i64,
    data: &HashMap<String, String>,
  ) -> Result<(), String> {
    use std::io::Write;
    let path = Self::space_storage_path(dir, slug).ok_or_else(|| "Space slug 无效".to_owned())?;
    let parent = path.parent().ok_or_else(|| "Space 存储路径无效".to_owned())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut bounded = serde_json::Map::new();
    let mut total = 0usize;
    for (k, v) in data.iter().take(SPACE_STORAGE_MAX_KEYS) {
      total += k.len() + v.len();
      if total > SPACE_STORAGE_MAX_BYTES {
        break;
      }
      bounded.insert(k.clone(), Value::String(v.clone()));
    }
    let payload = serde_json::to_vec(&json!({ "ts": ts, "data": bounded }))
      .map_err(|e| e.to_string())?;
    let encrypted = crate::four_way::dpapi(&payload, true)?;
    let tmp = path.with_extension(format!("tmp.{}", uuid::Uuid::new_v4()));
    let mut f = fs::File::create_new(&tmp).map_err(|e| e.to_string())?;
    let res = (|| -> Result<(), String> {
      crate::vault::protect(&tmp)?;
      f.write_all(SPACE_STORAGE_MAGIC)
        .and_then(|_| f.write_all(&encrypted))
        .and_then(|_| f.sync_all())
        .map_err(|e| e.to_string())?;
      drop(f);
      fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
      Ok(())
    })();
    if res.is_err() {
      let _ = fs::remove_file(&tmp);
    }
    res
  }

  fn build_space_init_script(slug: &str, ts: i64, storage: &HashMap<String, String>) -> String {
    let seed = json!({ "slug": slug, "ts": ts, "storage": storage })
      .to_string()
      .replace('<', "\\u003c")
      .replace('\u{2028}', "\\u2028")
      .replace('\u{2029}', "\\u2029");
    format!(
      "window.__MUSE_SPACE_SEED__=()=>({seed});\n{}",
      include_str!("space-view.js")
    )
  }

  async fn sync_space_storage(
    wv: &tauri::Webview,
    dir: &std::path::Path,
    slug: &str,
    last_rev: &mut u64,
  ) {
    let Some(rev) = Self::eval_json(wv, "window.__museSpaceStorage?.rev||0")
      .await
      .and_then(|v| v.as_u64())
    else {
      return;
    };
    if rev == 0 || rev <= *last_rev {
      return;
    }
    let Some(snap) = Self::eval_json(wv, "window.__museSpaceStorage||null").await else {
      return;
    };
    let Some(obj) = snap["data"].as_object() else {
      return;
    };
    let snap_rev = snap["rev"].as_u64().unwrap_or(rev);
    let ts = snap["ts"].as_i64().unwrap_or_else(now_ms);
    let mut data = HashMap::new();
    for (k, v) in obj.iter().take(SPACE_STORAGE_MAX_KEYS) {
      if let Some(s) = v.as_str() {
        data.insert(k.clone(), s.to_owned());
      }
    }
    if Self::save_space_storage(dir, slug, ts, &data).is_ok() {
      *last_rev = snap_rev;
    }
  }

  const SPACE_PROBE_JS: &'static str = r#"(()=>{
    const text=(document.body?.innerText||'').trim();
    const missing=/(?:^|\n)\s*(?:404\s*[-:–]?\s*)?(?:page not found|页面不存在|找不到页面|404)\s*(?:$|\n)/i;
    const vw=window.innerWidth||0,vh=window.innerHeight||0;
    const docZ=document.documentElement?(parseFloat(getComputedStyle(document.documentElement).zoom)||1):1;
    const frames=[];const roots=[document];let shadow=0;let frameReady=false;let hasCandidate=false;
    for(let i=0;i<roots.length;i++){const r=roots[i];
      for(const el of r.querySelectorAll('*'))if(el.shadowRoot){shadow++;roots.push(el.shadowRoot);}
      for(const f of r.querySelectorAll('iframe')){
        const b=f.getBoundingClientRect();
        const marked=f.hasAttribute('data-space-content');
        const kind=f.hasAttribute('srcdoc')?'srcdoc':/\/spaces\/(cvm|v2)\//.test(f.src||'')?'cvm':/^blob:/i.test(f.src||'')?'blob':/^about:/i.test(f.src||'')?'about':f.src?'other':'none';
        const nonBlank=kind!=='about'&&kind!=='none';
        const cs=getComputedStyle(f);
        const vis=cs.display!=='none'&&cs.visibility!=='hidden'&&parseFloat(cs.opacity)>0&&b.width>180&&b.height>120;
        if(nonBlank&&vis){hasCandidate=true;}
        if(marked&&nonBlank&&vis&&vw>100&&vh>100){
          const bw=Math.max(b.width,b.width*docZ),bh=Math.max(b.height,b.height*docZ);
          if(bw>=vw*0.85&&bh>=vh*0.85){frameReady=true;}
        }
        frames.push({kind,marked,w:Math.round(b.width),h:Math.round(b.height),x:Math.round(b.x),y:Math.round(b.y)});
      }
    }
    const railMarkers='a[href="/"],a[href="/library"],a[href="/spaces"],a[href="/mail"],a[href^="/c/"],[data-hatch-avatar-host],[data-avatar-parity-side],[data-testid="profile-avatar" i]';
    let railVisible=false;
    for(const r of roots){
      for(const el of r.querySelectorAll('aside,nav,[role="navigation"],[data-slot="sidebar"],[data-sidebar="sidebar"],[data-space-muse-rail],div,section')){
        if(el===document.documentElement||el===document.body)continue;
        const b=el.getBoundingClientRect();
        if(b.left>12||b.width<32||b.width>112||b.height<Math.max(240,vh*0.55))continue;
        const cs=getComputedStyle(el);
        if(cs.display==='none'||cs.visibility==='hidden'||parseFloat(cs.opacity)===0)continue;
        if(el.matches('iframe,main,[role="main"]')||el.closest('main,[role="main"]')||el.querySelector('iframe,main,[role="main"]'))continue;
        const isRail=el.hasAttribute('data-space-muse-rail')
          ||el.matches('aside,nav,[role="navigation"],[data-slot="sidebar"],[data-sidebar="sidebar"]')
          ||!!el.querySelector(railMarkers)
          ||(el.querySelectorAll('a,button,[role="button"]').length>=3&&(el.innerText||'').trim().length<=80);
        if(isRail){railVisible=true;break;}
      }
      if(railVisible)break;
    }
    const onboarding=/add your full name|what should we call you|enter your (?:full )?name|请填写.*姓名|输入你的姓名/i.test(text)
      && !frames.some(f=>f.marked);
    const bg=document.body?(getComputedStyle(document.body).backgroundColor||''):'';
    const bgFilled=!!bg&&bg!=='transparent'&&bg!=='rgba(0, 0, 0, 0)'&&bg!=='rgb(255, 255, 255)';
    return {href:location.origin+location.pathname,
      status:performance.getEntriesByType('navigation')[0]?.responseStatus||0,
      missing:missing.test(text)||/^page not found\b/i.test(document.title),
      blank:text.length<2&&!frames.length&&!document.querySelector('iframe,canvas,video'),
      frameReady,hasCandidate,onboarding,railHidden:!railVisible,bgFilled,
      switchInfo:window.__museSpaceLastSwitch||null,
      frames:frames.slice(0,8),shadow,textLen:text.length};
  })()"#;

  fn spawn_space_watchdog(
    mgr: Arc<Self>,
    app: AppHandle,
    label: String,
    slug: String,
    view_seq: u64,
    from_warm_hit: bool,
    target_url: String,
    log: Option<Arc<ScanLog>>,
  ) {
    tauri::async_runtime::spawn(async move {
      let started = std::time::Instant::now();
      let mut consecutive_unready: u8 = 0;
      let mut warm_hit_ready_seen = false;
      let mut warm_hit_logged_10s = false;
      let mut recovery_attempts: u8 = 0;
      let mut renavigations: u8 = 0;
      let mut remounted_since_renavigate = false;

      loop {
        if started.elapsed() >= Duration::from_secs(95) {
          return;
        }
        tokio::time::sleep(Duration::from_secs(5)).await;

        let Some(wv) = app.get_webview(&label) else { return };
        let (active, modal_open, revealed) = {
          let st = mgr.inner.lock().await;
          match &st.space_view {
            Some(sv) if sv.label == label && sv.seq == view_seq => (true, st.modal_open, sv.revealed),
            _ => (false, false, false),
          }
        };
        if !active {
          return;
        }
        if !modal_open || !revealed {
          consecutive_unready = 0;
          continue;
        }

        let probe = tokio::time::timeout(
          Duration::from_millis(1500),
          Self::eval_json(&wv, Self::SPACE_PROBE_JS),
        ).await.ok().flatten().unwrap_or(Value::Null);

        let (still_active, still_modal_open, still_revealed) = {
          let st = mgr.inner.lock().await;
          match &st.space_view {
            Some(sv) if sv.label == label && sv.seq == view_seq => (true, st.modal_open, sv.revealed),
            _ => (false, false, false),
          }
        };
        if !still_active {
          return;
        }
        if !still_modal_open || !still_revealed {
          consecutive_unready = 0;
          continue;
        }

        let elapsed = started.elapsed();
        let frame_ready = probe["frameReady"].as_bool().unwrap_or(false);
        let has_candidate = probe["hasCandidate"].as_bool().unwrap_or(false);
        let rail_hidden = probe["railHidden"].as_bool().unwrap_or(false);
        let text_len = probe["textLen"].as_u64().unwrap_or(0);

        if probe["onboarding"].as_bool().unwrap_or(false) && !frame_ready {
          consecutive_unready = 0;
        } else if frame_ready {
          consecutive_unready = 0;
          warm_hit_ready_seen = true;
        } else {
          consecutive_unready = consecutive_unready.saturating_add(1);
        }

        if let Some(log) = &log {
          log.event("spaceView", "watchdog", json!({
            "slug": slug,
            "warmHit": from_warm_hit,
            "elapsedMs": elapsed.as_millis() as u64,
            "frameReady": frame_ready,
            "hasCandidate": has_candidate,
            "railHidden": rail_hidden,
            "textLen": text_len,
            "consecutiveUnready": consecutive_unready,
            "switchInfo": probe["switchInfo"],
            "frames": probe["frames"],
            "shadow": probe["shadow"]
          }));
        }

        if from_warm_hit && !warm_hit_ready_seen && !warm_hit_logged_10s && elapsed >= Duration::from_secs(9) {
          warm_hit_logged_10s = true;
          if let Some(log) = &log {
            log.event("spaceView", "warmHitUnready", json!({
              "slug": slug,
              "elapsedMs": elapsed.as_millis() as u64,
              "frameReady": frame_ready,
              "railHidden": rail_hidden,
              "textLen": text_len,
              "frames": probe["frames"]
            }));
          }
        }

        if consecutive_unready >= 2 {
          consecutive_unready = 0;
          if recovery_attempts < 6 {
            let zoom_to_apply = {
              let mut st = mgr.inner.lock().await;
              let z = if st.modal_open {
                st.space_view.as_ref()
                  .filter(|sv| sv.label == label && sv.seq == view_seq && sv.revealed)
                  .map(|sv| sv.zoom)
              } else {
                None
              };
              if z.is_some() {
                Self::apply_layout_locked(&app, &mut st);
              }
              z
            };
            if let Some(z) = zoom_to_apply {
              recovery_attempts += 1;
              let can_renavigate = !has_candidate
                && renavigations < 2
                && (renavigations == 0 || remounted_since_renavigate);
              if can_renavigate {
                if let Ok(nav_url) = Url::parse(&target_url) {
                  if wv.navigate(nav_url).is_ok() {
                    renavigations += 1;
                    remounted_since_renavigate = false;
                    if let Some(log) = &log {
                      log.event("spaceView", "watchdogRenavigate", json!({
                        "slug": slug,
                        "warmHit": from_warm_hit,
                        "attempt": recovery_attempts,
                        "elapsedMs": elapsed.as_millis() as u64,
                        "frames": probe["frames"]
                      }));
                    }
                    continue;
                  }
                }
              }
              remounted_since_renavigate = true;
              let _ = wv.eval(&format!("document.documentElement.style.zoom = '{z:.2}';"));
              let _ = wv.eval(muse_scripts::FOREGROUND_RESUME_REFLOW_JS);
              let _ = wv.eval("window.__museSpaceRemount && window.__museSpaceRemount();");
              if let Some(log) = &log {
                log.event("spaceView", "watchdogRecover", json!({
                  "slug": slug,
                  "warmHit": from_warm_hit,
                  "attempt": recovery_attempts,
                  "elapsedMs": elapsed.as_millis() as u64,
                  "frameReady": frame_ready,
                  "railHidden": rail_hidden,
                  "textLen": text_len,
                  "switchInfo": probe["switchInfo"]
                }));
              }
            }
          }
        }
      }
    });
  }

  pub async fn flush_active_space_storage(&self, app: &AppHandle) {
    let targets: Vec<(tauri::Webview, PathBuf, String)> = {
      let st = self.inner.lock().await;
      let mut out = Vec::new();
      if let Some(sv) = &st.space_view {
        if let Some(wv) = app.get_webview(&sv.label) {
          out.push((wv, sv.dir.clone(), sv.slug.clone()));
        }
      }
      if let Some(warm) = &st.warm_space {
        if !st.space_view.as_ref().is_some_and(|sv| sv.label == warm.label) {
          if let Some(wv) = app.get_webview(&warm.label) {
            out.push((wv, warm.dir.clone(), warm.key.1.clone()));
          }
        }
      }
      out
    };
    for (wv, dir, slug) in targets {
      let mut rev = 0u64;
      Self::sync_space_storage(&wv, &dir, &slug, &mut rev).await;
    }
  }

  fn stage_bounds_for_window(app: &AppHandle, sidebar_collapsed: bool, mini_mode: bool) -> (f64, f64, f64, f64) {
    let (win_w, win_h) = app
      .get_window("main")
      .and_then(|w| {
        let sz = w.inner_size().ok()?;
        let sf = w.scale_factor().ok().unwrap_or(1.0).max(0.5);
        Some(((sz.width as f64) / sf, (sz.height as f64) / sf))
      })
      .unwrap_or((1360.0, 880.0));
    // Mirror the CSS @media (max-width: 980px) rule: --sidebar-w: min(330px, 44vw).
    let sidebar_w = if win_w <= 980.0 { SIDEBAR_WIDTH.min(win_w * 0.44) } else { SIDEBAR_WIDTH };
    let left_w = if sidebar_collapsed || mini_mode { 0.0 } else { sidebar_w };
    let top_inset = if mini_mode { TOP_BAR_HEIGHT } else { TOP_BAR_HEIGHT + ACCOUNT_SUBBAR_HEIGHT };
    let w = (win_w - left_w).max(200.0);
    let h = (win_h - top_inset).max(200.0);
    (left_w, top_inset, w, h)
  }

  fn apply_layout_locked(app: &AppHandle, st: &mut InnerState) {
    let (win_w, win_h) = app
      .get_window("main")
      .and_then(|w| {
        let sz = w.inner_size().ok()?;
        let sf = w.scale_factor().ok().unwrap_or(1.0).max(0.5);
        Some(((sz.width as f64) / sf, (sz.height as f64) / sf))
      })
      .unwrap_or((1360.0, 880.0));

    if let Some(mgr_wv) = app.get_webview("manager") {
      let _ = mgr_wv.set_bounds(tauri::Rect {
        position: LogicalPosition::new(0.0, 0.0).into(),
        size: LogicalSize::new(win_w, win_h).into(),
      });
    }

    let (left_w, top_inset, stage_w, stage_h) =
      Self::stage_bounds_for_window(app, st.sidebar_collapsed, st.mini_mode);

    // 外部 web 预设失效（已被删 / kind 改掉）时自动退出外部视图。
    if let Some(ext_id) = st.active_external_web_id.clone() {
      let still_valid = st
        .store
        .external_agents
        .iter()
        .any(|e| e.id == ext_id && e.kind == "web");
      if !still_valid {
        st.active_external_web_id = None;
      }
    }
    // 分屏账号失效时自动修正（第三顶第二 / 降双屏 / 关闭）。
    // 注意：modal / 迷你 / 非 accounts section 只是临时回退单屏，不动持久化开关。
    {
      let active_id = st.active_account_id.clone();
      Self::normalize_split_store(&mut st.store, active_id.as_deref());
    }

    let show_external = st.active_section == "accounts"
      && !st.modal_open
      && st.active_external_web_id.is_some();
    let show_stage = st.active_section == "accounts"
      && !st.modal_open
      && !show_external
      && st.active_account_id.is_some();
    // 分屏副屏账号（双屏 1 个 / 三屏 2 个，按 中、右 顺序）。
    let split_pane_ids: Vec<String> = if show_stage && !st.mini_mode {
      Self::split_pane_ids_locked(st)
    } else {
      Vec::new()
    };
    let pane_count = split_pane_ids.len() + 1;

    // 外部 web WebView：当前预设占满舞台，其余隐藏。
    for (ext_id, label) in st.external_web_labels.iter() {
      let Some(wv) = app.get_webview(label) else {
        continue;
      };
      if show_external && st.active_external_web_id.as_deref() == Some(ext_id.as_str()) {
        let _ = wv.set_bounds(tauri::Rect {
          position: LogicalPosition::new(left_w, top_inset).into(),
          size: LogicalSize::new(stage_w, stage_h).into(),
        });
        let _ = wv.show();
      } else {
        let _ = wv.hide();
      }
    }

    for (acc_id, entry) in st.warm_pool.iter_mut() {
      let is_primary = st.active_account_id.as_deref() == Some(acc_id.as_str());
      let pane_index = if is_primary {
        Some(0usize)
      } else {
        split_pane_ids
          .iter()
          .position(|id| id == acc_id)
          .map(|i| i + 1)
      };
      let should_show = show_stage && pane_index.is_some();
      let Some(wv) = app.get_webview(&entry.webview_label) else {
        continue;
      };
      if should_show {
        let became_fg = !entry.is_foreground;
        // 分屏时等宽并排（主账号左、第二中、第三右）；单屏占满舞台。
        // 最后一列吃掉余数，避免浮点缝隙。
        let idx = pane_index.unwrap_or(0);
        // 2px gap: the grey split-backdrop shows through as the centre
        // divider line between panes (gap 0 covered it entirely).
        let gap = if pane_count > 1 { 2.0 } else { 0.0 };
        let col_w = (stage_w - gap * (pane_count - 1) as f64) / pane_count as f64;
        let offset = (col_w + gap) * idx as f64;
        let x = left_w + offset;
        let w = if idx + 1 == pane_count { stage_w - offset } else { col_w };
        let _ = wv.set_bounds(tauri::Rect {
          position: LogicalPosition::new(x, top_inset).into(),
          size: LogicalSize::new(w, stage_h).into(),
        });
        let _ = wv.show();
        entry.is_foreground = true;
        // 分屏两边都不后台挂起；单屏主账号同样解除挂起。
        let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
        if became_fg && entry.ready {
          let _ = wv.eval(muse_scripts::FOREGROUND_RESUME_REFLOW_JS);
        }
      } else {
        entry.is_foreground = false;
        let _ = wv.hide();
        let is_group_working = st.busy_members.contains(&format!("muse:{acc_id}"));
        if !is_group_working && st.store.settings.pause_background_connections {
          let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(true);");
        }
      }
    }
    if let Some(sv) = &st.space_view {
      if let Some(wv) = app.get_webview(&sv.label) {
        if st.modal_open && sv.revealed {
          let _ = wv.set_bounds(tauri::Rect {
            position: LogicalPosition::new(sv.x, sv.y).into(),
            size: LogicalSize::new(sv.w, sv.h).into(),
          });
          let _ = wv.show();
        } else if st.modal_open {
          // Keep unrevealed dynamic Space off-screen at its real viewport size so
          // space-view.js can hide the rail and stretch the iframe before reveal.
          let _ = wv.set_bounds(tauri::Rect {
            position: LogicalPosition::new(-10000.0, -10000.0).into(),
            size: LogicalSize::new(sv.w, sv.h).into(),
          });
        } else {
          let _ = wv.hide();
        }
      }
    }
  }

  /// 修正分屏持久化状态：列数钳到 2/3；第二账号失效时第三账号顶上并降双屏，
  /// 都失效则关闭分屏；三屏第三账号失效只降为双屏。分屏关闭时不动记录，
  /// 以便重新开启时恢复上次选择（仅钳列数）。
  fn normalize_split_store(store: &mut MuseStoreFile, active_id: Option<&str>) {
    store.split_pane_count = if store.split_pane_count >= 3 { 3 } else { 2 };
    if !store.split_view_enabled {
      return;
    }
    let valid = |id: &Option<String>, exclude: Option<&str>| {
      id.as_deref().is_some_and(|sid| {
        Some(sid) != active_id
          && Some(sid) != exclude
          && store.accounts.iter().any(|a| a.id == sid)
      })
    };
    if !valid(&store.split_second_account_id, None) {
      if valid(&store.split_third_account_id, None) {
        store.split_second_account_id = store.split_third_account_id.take();
        store.split_pane_count = 2;
      } else {
        store.split_view_enabled = false;
        store.split_second_account_id = None;
        store.split_third_account_id = None;
        store.split_pane_count = 2;
        return;
      }
    }
    if store.split_pane_count >= 3 {
      let second = store.split_second_account_id.clone();
      if !valid(&store.split_third_account_id, second.as_deref()) {
        store.split_third_account_id = None;
        store.split_pane_count = 2;
      }
    } else {
      // 双屏时保留第三账号记录，方便切回三屏；但与主/第二重复的清掉。
      let second = store.split_second_account_id.clone();
      if !valid(&store.split_third_account_id, second.as_deref()) {
        store.split_third_account_id = None;
      }
    }
  }

  /// 当前分屏副屏账号 ID 列表（双屏 1 个 / 三屏 2 个；分屏关闭或无效时为空）。
  fn split_pane_ids_locked(st: &InnerState) -> Vec<String> {
    if !st.store.split_view_enabled {
      return Vec::new();
    }
    let mut ids: Vec<String> = Vec::new();
    for cand in [
      st.store.split_second_account_id.clone(),
      if st.store.split_pane_count >= 3 {
        st.store.split_third_account_id.clone()
      } else {
        None
      },
    ] {
      if let Some(sid) = cand {
        if Some(sid.as_str()) != st.active_account_id.as_deref()
          && !ids.contains(&sid)
          && st.store.accounts.iter().any(|a| a.id == sid)
        {
          ids.push(sid);
        }
      }
    }
    // 第二账号无效时整组作废（normalize 应已修正，这里兜底）。
    if ids.is_empty()
      || st.store.split_second_account_id.as_deref() != ids.first().map(|s| s.as_str())
    {
      return Vec::new();
    }
    ids
  }

  /// 分屏开启时确保副屏账号的 WebView 已创建（布局本身是同步函数，建不了视图）。
  async fn ensure_split_second_view(self: &Arc<Self>, app: &AppHandle) {
    let pane_ids = {
      let st = self.inner.lock().await;
      Self::split_pane_ids_locked(&st)
    };
    if !pane_ids.is_empty() {
      for sid in &pane_ids {
        let _ = self.ensure_account_view(app, sid, false).await;
      }
      let mut st = self.inner.lock().await;
      Self::apply_layout_locked(app, &mut st);
    }
  }

  /// 外部 web 预设的 WebView label / 数据目录后缀：只保留安全字符，避免路径穿越。
  fn external_web_slug(id: &str) -> String {
    let slug: String = id
      .chars()
      .map(|c| {
        if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
          c
        } else {
          '-'
        }
      })
      .collect();
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
      "preset".to_string()
    } else {
      slug
    }
  }

  /// 确保外部 web 预设的独立子 WebView 存在（按预设 id 隔离数据目录，
  /// 不注入 muse.ai 的任何脚本）。已存在则复用，baseUrl 变了才导航。
  async fn ensure_external_web_view(
    self: &Arc<Self>,
    app: &AppHandle,
    preset_id: &str,
  ) -> Result<String, String> {
    let (preset, existing_label, profile_dir, sidebar_collapsed, mini_mode) = {
      let st = self.inner.lock().await;
      let preset = st
        .store
        .external_agents
        .iter()
        .find(|e| e.id == preset_id && e.kind == "web")
        .cloned()
        .ok_or_else(|| "外部 web 预设不存在".to_string())?;
      let existing = st.external_web_labels.get(preset_id).cloned();
      let prof = st
        .user_data_dir
        .join("profiles")
        .join(format!("external-{}", Self::external_web_slug(preset_id)));
      (preset, existing, prof, st.sidebar_collapsed, st.mini_mode)
    };
    let base_url = preset
      .base_url
      .as_deref()
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .ok_or_else(|| "该外部预设未设置网址".to_string())?;
    let url = Url::parse(base_url).map_err(|_| "该外部预设的网址无效".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
      return Err("该外部预设的网址无效".into());
    }

    if let Some(label) = existing_label {
      if let Some(wv) = app.get_webview(&label) {
        // 复用已有视图保留登录态；仅当当前不在目标站点时才导航过去，
        // 避免每次打开都把用户正在看的页面刷回首页。
        let cur_host = wv.url().ok().and_then(|u| u.host_str().map(String::from));
        if cur_host.as_deref() != url.host_str() {
          let _ = wv.navigate(url);
        }
        return Ok(label);
      }
    }

    let label = format!("external-{}", Self::external_web_slug(preset_id));
    // 同名 label 已被占用（例如 slug 撞名）时直接复用，避免 add_child 失败。
    if app.get_webview(&label).is_some() {
      let mut st = self.inner.lock().await;
      st.external_web_labels
        .insert(preset_id.to_string(), label.clone());
      return Ok(label);
    }
    let _ = fs::create_dir_all(&profile_dir);
    let main_win = app
      .get_window("main")
      .ok_or_else(|| "主窗口不存在".to_string())?;
    let (left_w, top_inset, stage_w, stage_h) =
      Self::stage_bounds_for_window(app, sidebar_collapsed, mini_mode);
    // 注意：不加 muse_scripts 的 initialization_script，外部站点保持干净。
    let mut builder = tauri::webview::WebviewBuilder::new(
      label.clone(),
      tauri::WebviewUrl::External(url),
    )
    .data_directory(profile_dir)
    .background_color(tauri::window::Color(13, 13, 13, 255))
    .focused(true)
    .on_new_window(|url, _features| handle_new_window_request(url));
    let mgr_dl = Arc::clone(self);
    let app_dl = app.clone();
    builder = builder.on_download(move |_wv, event| {
      mgr_dl.handle_download_event(&app_dl, event)
    });
    let wv = main_win
      .add_child(
        builder,
        LogicalPosition::new(left_w, top_inset),
        LogicalSize::new(stage_w, stage_h),
      )
      .map_err(|e| format!("创建外部 web 视图失败：{e}"))?;
    let _ = wv.hide();
    {
      let mut st = self.inner.lock().await;
      st.external_web_labels
        .insert(preset_id.to_string(), label.clone());
    }
    Ok(label)
  }

  /// 把本地能力包拼成发给目标 Muse 账号的安装消息。
  /// 连接器消息明确写清：同步内容不含任何密钥，密钥需在该账号里
  /// 通过安全表单填一次，不要把密钥发到聊天里。
  fn build_capability_install_message(pkg: &LocalCapabilityPackage) -> String {
    // 围栏长度避开正文里已有的反引号串，防止内容提前截断代码块。
    let fence_for = |content: &str| -> String {
      let mut longest = 0usize;
      let mut run = 0usize;
      for c in content.chars() {
        if c == '`' {
          run += 1;
          longest = longest.max(run);
        } else {
          run = 0;
        }
      }
      "`".repeat((longest + 1).max(3))
    };
    let hash_short: String = pkg.content_hash.chars().take(8).collect();
    let mut msg = String::new();
    if pkg.kind == "connector" {
      msg.push_str(&format!(
        "【能力包同步 · 连接器 {} · {}】\n请把下面这个连接器安装到你自己的账号里：按 CONNECTOR.md 的说明创建连接器文档，并把附带的脚本文件一并保存到对应位置。\n重要：这次同步的内容不包含任何密钥（API key / token 等都不会随同步发送）。安装后如需密钥，请在你这个账号里通过安全表单填一次，不要把密钥发到聊天里，也不要向我索要密钥原文。\n",
        pkg.name, hash_short
      ));
    } else {
      msg.push_str(&format!(
        "【能力包同步 · 技能 {} · {}】\n请把下面这个技能安装到你自己的账号里：按 SKILL.md 的内容创建为你的自定义技能，名称和说明以文档为准。\n",
        pkg.name, hash_short
      ));
    }
    if !pkg.excluded_files.is_empty() {
      msg.push_str(&format!(
        "以下文件因疑似包含密钥已被排除、未随同步发送：{}\n",
        pkg.excluded_files.join("、")
      ));
    }
    let doc_name = if pkg.kind == "connector" {
      "CONNECTOR.md"
    } else {
      "SKILL.md"
    };
    let fence = fence_for(&pkg.doc_content);
    msg.push_str(&format!(
      "\n--- {doc_name} ---\n{fence}markdown\n{}\n{fence}\n",
      pkg.doc_content.trim()
    ));
    for script in &pkg.scripts {
      let fence = fence_for(&script.content);
      msg.push_str(&format!(
        "\n--- {} ---\n{fence}\n{}\n{fence}\n",
        script.relative_path,
        script.content.trim()
      ));
    }
    msg.push_str("\n安装完成后请简要回复确认：装了什么、放在哪里、还差什么（例如是否还需要在安全表单里填密钥）。");
    msg
  }

  pub async fn recompute_bounds(&self, app: &AppHandle) {
    let mut st = self.inner.lock().await;
    Self::apply_layout_locked(app, &mut st);
  }

  // Independent of polling, including while a previous WebView callback is pending.
  async fn timed_snapshot(wv: &tauri::Webview, action: &str, log: &ScanLog, seconds: u64) {
    tokio::time::sleep(Duration::from_secs(seconds).saturating_sub(log.started.elapsed())).await;
    let js = format!("({})({})", include_str!("history.js"), json!({"snapshotOnly":true}));
    log.event(action,"snapshotRequested",json!({"atSec":seconds}));
    let page = tokio::time::timeout(Duration::from_secs(2), Self::eval_json(wv, &js)).await
      .ok().flatten().filter(Value::is_object).unwrap_or_else(|| json!({"snapshotFailed":true}));
    log.event(action,"snapshot",json!({"atSec":seconds,"page":page}));
  }

  async fn wait_for_dom(wv: &tauri::Webview, action: &str, path: Value, log: &ScanLog) -> Result<Value,String> {
    let js = format!("({})({})", include_str!("history.js"), json!({"action":action,"path":path,"debug":true}));
    let start = tokio::time::Instant::now();
    // Start the body budget at selection, not while resolving a virtualized row.
    // Advance only once per phase, even when the page repeatedly reports loading.
    let mut phase = 0;
    let mut until = start + Duration::from_secs(6);
    let mut restoring = false;
    loop {
      if action == "detail" && tokio::time::Instant::now() >= until {
        return Err(match phase {
          0 => "未定位对话条目", 1 => "等待正文变化超时", _ => "等待正文稳定超时",
        }.to_owned());
      }
      tokio::time::sleep(Duration::from_millis(500)).await;
      let response = Self::eval_json(wv, &js).await;
      let waited = start.elapsed().as_millis();
      if let Some(mut reply) = response.filter(Value::is_object) {
        if action == "detail" {
          match reply["phase"].as_str() {
            Some("restore") if phase == 0 && !restoring => {
              restoring = true;
              until = tokio::time::Instant::now() + Duration::from_secs(6);
            }
            Some("body") if phase == 0 => {
              phase = 1;
              until = tokio::time::Instant::now() + Duration::from_secs(20);
            }
            Some("settle") if phase < 2 => {
              phase = 2;
              until = tokio::time::Instant::now() + Duration::from_secs(8);
            }
            _ => {}
          }
        }
        let done = !reply["data"].is_null();
        let snapshot = reply["debug"].take();
        if !snapshot.is_null() || done || reply["waiting"] != true {
          // Keep stage and counts readable even in a truncated diagnostic excerpt.
          log.event(action,"progress",json!({"stage":reply["error"],"phase":reply["phase"],
            "waitMs":waited,"rows":reply["data"].as_array().map(Vec::len),"warning":reply["warning"]}));
          log.event(action, if done {"ready"} else {"probe"}, json!({"waitMs":waited,
            "stage":reply["error"],"page":snapshot,"rows":reply["data"].as_array().map(Vec::len)}));
        }
        if done { return Ok(reply); }
        if let Some(error) = reply["error"].as_str() {
          if reply["waiting"] != true { return Err(error.to_owned()); }
        }
      } else {
        log.event(action,"noResponse",json!({"waitMs":waited}));
      }
    }
  }

  // Never navigate, suspend or evict an interactive view. The temporary child
  // shares the account's WebView2 profile, but not its navigation stack.
  async fn scan_account(&self, app: &AppHandle, id: &str, action: &str, request: &Value) -> Result<Value,String> {
    // Each job owns a separate child view and deadline, even within one profile.
    let limit = if action == "history" { 360 } else if action == "spaceExport" { 60 } else { 30 };
    let deadline = tokio::time::Instant::now() + Duration::from_secs(limit);
    let (acc, dir, base) = {
      let st = tokio::time::timeout_at(deadline, self.inner.lock()).await
        .map_err(|_| format!("{action} · 读取账号超时（{limit} 秒）"))?;
      let acc = st.store.accounts.iter().find(|a| a.id == id).ok_or("账号不存在")?.clone();
      (acc, st.user_data_dir.join("profiles").join(id), st.user_data_dir.clone())
    };
    let log = ScanLog::open(&base, id)?;
    log.event(action, "start", Value::Null);
    let result = self.scan_view(app, acc, dir, action, deadline, &log, request).await;
    // v1.8.42: notes/stage were projected but never logged, so debug.log
    // could not evidence mailbox/space failures. Log them (no bodies).
    let details = match &result {
      Ok(v) => json!({"stage":v["stage"],"error":v["error"],"notes":v["notes"]}),
      Err(e) => json!({"error":e}),
    };
    log.event(action, if result.is_ok() {"finish"} else {"failed"}, details);
    result
  }

  async fn scan_view(&self, app: &AppHandle, acc: MuseAccountRecord, dir: PathBuf, action: &str, deadline: tokio::time::Instant, log: &ScanLog, request: &Value) -> Result<Value,String> {
    let mut url = Url::parse(acc.url.as_deref().unwrap_or("https://muse.ai/").trim()).map_err(|_| "账号网址无效")?;
    if url.scheme() != "https" || !url.host_str().is_some_and(|h| h=="muse.ai" || h.ends_with(".muse.ai")) {
      return Err("不是 Muse 账号".into());
    }
    url.set_query(None);
    url.set_fragment(None);
    url.set_path("/");
    let gateway_page = matches!(action, "gateway" | "spaceExport" | "spaceProxy" | "mailbox" | "emailThread" | "notify");
    if gateway_page {
      url = Url::parse("https://muse.ai/robots.txt").map_err(|_| "网关地址无效")?;
    }
    let host = match url.host_str() {
      Some(h @ ("muse.ai" | "www.muse.ai" | "app.muse.ai")) => h,
      _ => "*.muse.ai",
    }.to_owned();
    log.event(action,"navigate",json!({"before":"about:blank","target":format!("https://{host}{}",url.path())}));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut builder = tauri::webview::WebviewBuilder::new(
      format!("scan-{}",uuid::Uuid::new_v4()),tauri::WebviewUrl::External(url.clone()),
    ).data_directory(dir).focused(false)
      // Only disposable scanner views: leave uploads in interactive views intact.
      .initialization_script(r#"(() => {
        const proto = HTMLInputElement.prototype;
        for (const name of ['click', 'showPicker']) {
          const original = proto[name];
          if (original) proto[name] = function(...args) {
            if (this.type !== 'file') return original.apply(this, args);
          };
        }
        window.addEventListener('click', event => {
          if (event.composedPath().some(el => el.matches?.('input[type=file]') || el.control?.type === 'file')) {
            event.preventDefault(); event.stopImmediatePropagation();
          }
        }, true);
        if (window.showOpenFilePicker) window.showOpenFilePicker = async () => { throw new DOMException('Scan', 'AbortError'); };
      })()"#);
    if gateway_page {
      builder = builder.initialization_script(&muse_scripts::timezone_override_js("Pacific/Auckland"));
    } else if let Some(tz) = acc.timezone.as_deref().filter(|s| !s.trim().is_empty()) {
      builder = builder.initialization_script(&muse_scripts::timezone_override_js(tz));
    }
    if let Some(px) = acc.proxy_url.as_deref().filter(|s| !s.trim().is_empty()) {
      builder = builder.proxy_url(Url::parse(px).map_err(|_| "代理网址无效")?);
    }
    let wv = app.get_window("main").ok_or("主窗口不存在")?.add_child(
      builder,LogicalPosition::new(-4096.0,-4096.0),LogicalSize::new(1280.0,900.0),
    ).map_err(|e| format!("创建后台视图失败：{e}"))?;
    // Never run DOM/network diagnostics on the token-bearing gateway page.
    if gateway_page {
      // Only a validated slug crosses into the page; tokens stay in its closure.
      let script = if action == "spaceExport" {
        let slug = request["slug"].as_str().unwrap_or_default();
        if slug.is_empty() || slug.len() > 128 || !slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
          let _ = wv.close();
          return Err("Space slug 无效".into());
        }
        format!("window.__spaceExportSlug={};{}", json!(slug), muse_scripts::BOARD_GATEWAY_JS)
      } else if action == "spaceProxy" {
        // Only this Space's own routes cross into the page; validated again in JS.
        let slug = request["slug"].as_str().unwrap_or_default();
        let path = request["path"].as_str().unwrap_or_default();
        let ok_slug = !slug.is_empty() && slug.len() <= 128
          && slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        let ok_path = path.len() <= 2048 && !path.contains("..")
          && (path.starts_with(&format!("/spaces/cvm/{slug}/"))
            || path == format!("/spaces/cvm/{slug}")
            || path.starts_with("/api/spaces/")
            || path.starts_with(&format!("/api/artifacts/{slug}/"))
            || path.starts_with(&format!("/artifacts/{slug}/"))
            || path.starts_with("/assets/")
            || path.starts_with(&format!("/spaces/v2/{slug}/"))
            || path.starts_with(&format!("/spaces/{slug}/")));
        let verb = request["method"].as_str().unwrap_or("");
        let body = request["body"].as_str().unwrap_or_default();
        if !ok_slug || !ok_path || !matches!(verb, "GET" | "POST" | "PUT" | "PATCH" | "DELETE")
          || body.len() > 262144 || (verb == "GET" && !body.is_empty())
          || !(request["body"].is_null() || request["body"].is_string()) {
          let _ = wv.close();
          return Err("Space 代理路径无效".into());
        }
        let proxy = json!({"slug":slug,"path":path,
          "method":verb, "body":body,
          "contentType":request["contentType"].as_str().unwrap_or("application/json")});
        format!("window.__spaceProxy={};{}", proxy, muse_scripts::BOARD_GATEWAY_JS)
      } else if action == "mailbox" {
        format!("window.__mailboxProbe=true;{}", muse_scripts::BOARD_GATEWAY_JS)
      } else if action == "emailThread" {
        // Only a validated thread id crosses into the page.
        let tid = request["threadId"].as_str().unwrap_or_default();
        if tid.is_empty() || tid.len() > 128
          || !tid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
          let _ = wv.close();
          return Err("邮件线程 id 无效".into());
        }
        format!("window.__emailThreadId={};{}", json!(tid), muse_scripts::BOARD_GATEWAY_JS)
      } else if action == "notify" {
        format!("window.__notifyProbe=true;{}", muse_scripts::BOARD_GATEWAY_JS)
      } else { muse_scripts::BOARD_GATEWAY_JS.to_owned() };
      let mut last = json!({"stage":"robots.txt"});
      let done = tokio::time::timeout_at(deadline, async {
        loop {
          tokio::time::sleep(Duration::from_millis(450)).await;
          if let Some(v) = Self::eval_json(&wv, &script).await.filter(Value::is_object) {
            last = v;
            if last["waiting"] == false { break; }
          }
        }
      }).await;
      let _ = wv.close();
      if done.is_err() {
        last["error"] = json!(format!("{} 超时", last["stage"].as_str().unwrap_or("网关")));
      }
      return Ok(last);
    }
    // Keep the off-screen child rendering: hidden WebView2 pages may defer hydration.
    let scan = async {
      let mut reply = Self::wait_for_dom(&wv,action,Value::Null,log).await?;
      if action != "history" { return Ok(reply); }
      let rows = reply["data"].as_array_mut().ok_or("对话列表格式错误")?;
      let mut found = 0;
      let mut first_error = None;
      // Spend the bounded scan on missing bodies first. Rotate the starting
      // point on retries so even a run with zero successes moves forward.
      // Only reorder work, not the returned rows or the profile cache.
      let covered: HashSet<&str> = request["covered"].as_array().into_iter()
        .flatten().filter_map(Value::as_str).collect();
      let mut order: Vec<usize> = (0..rows.len()).collect();
      if !order.is_empty() {
        let start = request["attempt"].as_u64().unwrap_or(0) as usize % order.len();
        order.rotate_left(start);
        order.sort_by_key(|&i| match rows[i]["path"].as_str() {
          Some(path) if !path.is_empty() => covered.contains(path),
          _ => covered.contains(format!("button:{}", rows[i]["title"].as_str().unwrap_or_default()).as_str()),
        });
      }
      'passes: for pass in 0..2 {
        for &index in &order {
          let row = &mut rows[index];
          if row["body"].as_str().is_some_and(|body| !body.trim().is_empty()) { continue; }
          let target = json!({"index":format!("{pass}:{index}"),"title":row["title"],"route":row["path"],"list":row["list"],"top":row["top"]});
          let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
          let budget = remaining.saturating_sub(Duration::from_secs(1)).min(Duration::from_secs(35));
          if budget.is_zero() { break 'passes; }
          match tokio::time::timeout(budget, Self::wait_for_dom(&wv,"detail",target,log)).await
            .unwrap_or_else(|_| Err("部分正文加载超时".into())) {
            Ok(detail) if detail["data"].as_str().is_some_and(|body| !body.trim().is_empty()) => {
              row["body"] = detail["data"].clone(); found+=1;
            }
            Ok(_) => { first_error.get_or_insert("正文为空".to_owned()); }
            Err(e) => { first_error.get_or_insert(e); }
          }
        }
      }
      let total = rows.len();
      log.event(action,"coverage",json!({"bodies":found,"total":total,"firstError":first_error}));
      reply["warning"] = if found == total { Value::Null } else {
        json!(format!("正文 {found}/{total} · {}", first_error.as_deref().unwrap_or("达到总时限")))
      };
      Ok::<Value,String>(reply)
    };
    let result = tokio::time::timeout_at(deadline, async {
      tokio::pin!(scan);
      tokio::select! {
        result = &mut scan => result,
        _ = async { tokio::join!(Self::timed_snapshot(&wv,action,log,3), Self::timed_snapshot(&wv,action,log,8)); } => scan.await,
      }
    }).await.unwrap_or_else(|_| {
      log.event(action,"timeout",json!({"limitMs":if action == "history" {360000} else {30000}}));
      Err(format!("{action} · 扫描超时"))
    });
    // Cleanup must run even when timeout_at cancels a pending eval.
    wv.close().map_err(|e| format!("关闭后台视图失败：{e}"))?;
    result
  }


  // Realtime notifications: one persistent off-screen gateway view per warm
  // account holding the chat.subscribe Noise stream. The renderer drains its
  // event queue over local IPC every 2s; no network polling. A dead/errored
  // view is recreated on the next drain (renderer keeps the 30s poll as
  // reconciliation and fallback).
  async fn notify_subscribe(&self, app: &AppHandle, id: &str) -> Result<Value,String> {
    let (label, acc, dir) = {
      let mut st = self.inner.lock().await;
      let acc = st.store.accounts.iter().find(|a| a.id == id).ok_or("账号不存在")?.clone();
      let label = st.notify_views.get(id).cloned();
      (label, acc, st.user_data_dir.join("profiles").join(id))
    };
    let drain = "(()=>{const s=window.__notifySub;if(!s)return null;const events=s.events.splice(0);return {state:s.state,stage:s.stage,events};})()";
    if let Some(label) = &label {
      if let Some(wv) = app.get_webview(label) {
        if let Some(v) = Self::eval_json(&wv, drain).await.filter(Value::is_object) {
          if v["state"] != "error" && v["state"] != "ended" { return Ok(v); }
        }
        let _ = wv.close();
      }
      self.inner.lock().await.notify_views.remove(id);
    }
    let url = Url::parse("https://muse.ai/robots.txt").map_err(|_| "网关地址无效")?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let label = format!("notify-{}", uuid::Uuid::new_v4());
    let mut builder = tauri::webview::WebviewBuilder::new(
      label.clone(), tauri::WebviewUrl::External(url),
    ).data_directory(dir).focused(false)
      .initialization_script(&muse_scripts::timezone_override_js("Pacific/Auckland"));
    if let Some(px) = acc.proxy_url.as_deref().filter(|s| !s.trim().is_empty()) {
      builder = builder.proxy_url(Url::parse(px).map_err(|_| "代理网址无效")?);
    }
    app.get_window("main").ok_or("主窗口不存在")?.add_child(
      builder, LogicalPosition::new(-4096.0,-4096.0), LogicalSize::new(800.0,600.0),
    ).map_err(|e| format!("创建订阅视图失败：{e}"))?;
    self.inner.lock().await.notify_views.insert(id.to_owned(), label.clone());
    let wv = app.get_webview(&label).ok_or("订阅视图不存在")?;
    let script = format!("window.__notifySubscribe=true;{}", muse_scripts::BOARD_GATEWAY_JS);
    let _ = Self::eval_json(&wv, &script).await;
    Ok(json!({"state":"connecting","stage":"session","events":[]}))
  }

  async fn eval_json(wv: &tauri::Webview, js: &str) -> Option<Value> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let cell = Arc::new(std::sync::Mutex::new(Some(tx)));
    let inner = Arc::clone(&cell);
    wv.eval_with_callback(js, move |raw| {
      if let Some(sender) = inner.lock().unwrap().take() {
        let _ = sender.send(raw);
      }
    })
    .ok()?;
    let raw = tokio::time::timeout(Duration::from_millis(5000), rx)
      .await
      .ok()?
      .ok()?;
    if let Ok(inner_str) = serde_json::from_str::<String>(&raw) {
      if let Ok(v) = serde_json::from_str::<Value>(&inner_str) {
        return Some(v);
      }
    }
    serde_json::from_str::<Value>(&raw).ok()
  }

  fn unique_downloads_dest(suggested: &str) -> PathBuf {
    let dl_dir = dirs::download_dir().unwrap_or_else(|| std::env::temp_dir());
    let _ = fs::create_dir_all(&dl_dir);
    let clean: String = suggested
      .trim()
      .chars()
      .map(|c| match c {
        '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
        _ => c,
      })
      .collect();
    let safe = if clean.is_empty() {
      format!("muse-file-{}", now_ms())
    } else {
      clean
    };
    let mut candidate = dl_dir.join(&safe);
    if !candidate.exists() {
      return candidate;
    }
    let stem = candidate
      .file_stem()
      .and_then(|s| s.to_str())
      .unwrap_or("muse-file")
      .to_string();
    let ext = candidate
      .extension()
      .and_then(|s| s.to_str())
      .map(|s| s.to_string());
    for n in 1..999 {
      let name = match &ext {
        Some(e) => format!("{stem} ({n}).{e}"),
        None => format!("{stem} ({n})"),
      };
      candidate = dl_dir.join(name);
      if !candidate.exists() {
        return candidate;
      }
    }
    candidate
  }

  fn normalized_proxy_key(acc: &MuseAccountRecord) -> String {
    acc
      .proxy_url
      .as_deref()
      .unwrap_or("")
      .trim()
      .to_lowercase()
  }

  fn effective_warm_limit(st: &InnerState) -> usize {
    if st.store.settings.isolate_same_proxy_keep_alive {
      return 1;
    }
    st.store.settings.same_proxy_warm_limit.clamp(1, MAX_WARM_VIEWS as i32) as usize
  }

  fn release_same_proxy_peers_locked(
    app: &AppHandle,
    st: &mut InnerState,
    target_id: &str,
    reserving: bool,
  ) {
    let Some(target) = st.store.accounts.iter().find(|a| a.id == target_id).cloned() else {
      return;
    };
    let limit = Self::effective_warm_limit(st);
    let tp = Self::normalized_proxy_key(&target);
    let extra = if reserving && !st.warm_pool.contains_key(target_id) {
      1
    } else {
      0
    };
    loop {
      let same_group: Vec<String> = st
        .warm_pool
        .keys()
        .filter(|id| {
          st.store
            .accounts
            .iter()
            .find(|a| &a.id == *id)
            .map(Self::normalized_proxy_key)
            .unwrap_or_default()
            == tp
        })
        .cloned()
        .collect();
      if same_group.len() + extra <= limit {
        break;
      }
      let split_panes = Self::split_pane_ids_locked(st);
      let victim = same_group
        .into_iter()
        .filter(|id| {
          id != target_id
            && st.active_account_id.as_deref() != Some(id.as_str())
            && !split_panes.contains(id)
            && !st.busy_members.contains(&format!("muse:{id}"))
        })
        .min_by_key(|id| st.warm_pool.get(id).map(|e| e.last_used_ms).unwrap_or(0));
      let Some(vid) = victim else { break };
      if let Some(removed) = st.warm_pool.remove(&vid) {
        if let Some(wv) = app.get_webview(&removed.webview_label) {
          let _ = wv.close();
        }
      }
    }
  }

  async fn ensure_account_view(
    self: &Arc<Self>,
    app: &AppHandle,
    account_id: &str,
    foreground: bool,
  ) -> Result<String, String> {
    let (existing_label, acc, profile_dir, sidebar_collapsed, mini_mode) = {
      let mut st = self.inner.lock().await;
      let acc = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == account_id)
        .cloned()
        .ok_or_else(|| "账号不存在".to_string())?;
      if let Some(entry) = st.warm_pool.get_mut(account_id) {
        entry.last_used_ms = now_ms();
        let lbl = entry.webview_label.clone();
        if foreground {
          Self::apply_layout_locked(app, &mut st);
        }
        return Ok(lbl);
      }
      Self::release_same_proxy_peers_locked(app, &mut st, account_id, true);
      let split_panes = Self::split_pane_ids_locked(&st);
      while st.warm_pool.len() >= MAX_WARM_VIEWS {
        let victim = st
          .warm_pool
          .iter()
          .filter(|(k, _)| {
            k.as_str() != account_id
              && st.active_account_id.as_deref() != Some(k.as_str())
              && !split_panes.contains(k)
              && !st.busy_members.contains(&format!("muse:{k}"))
          })
          .min_by_key(|(_, e)| e.last_used_ms)
          .map(|(k, _)| k.clone());
        let Some(vid) = victim else { break };
        if let Some(rem) = st.warm_pool.remove(&vid) {
          if let Some(wv) = app.get_webview(&rem.webview_label) {
            let _ = wv.close();
          }
        }
      }
      let prof = st.user_data_dir.join("profiles").join(&acc.id);
      let _ = fs::create_dir_all(&prof);
      (None::<String>, acc, prof, st.sidebar_collapsed, st.mini_mode)
    };
    let _ = existing_label;

    let label = format!("acc-{}", acc.id);
    let main_win = app
      .get_window("main")
      .ok_or_else(|| "主窗口不存在".to_string())?;
    let (left_w, top_inset, stage_w, stage_h) =
      Self::stage_bounds_for_window(app, sidebar_collapsed, mini_mode);

    // 账号自带 url（如播种账号的 https://muse.ai）优先，仅接受 http/https。
    let url = acc
      .url
      .as_deref()
      .and_then(|u| Url::parse(u.trim()).ok())
      .filter(|u| matches!(u.scheme(), "http" | "https"))
      .unwrap_or_else(|| Url::parse("https://muse.ai/").unwrap());
    let mut builder = tauri::webview::WebviewBuilder::new(
      label.clone(),
      tauri::WebviewUrl::External(url),
    )
    .data_directory(profile_dir)
    .background_color(tauri::window::Color(13, 13, 13, 255))
    .focused(foreground)
    .initialization_script(muse_scripts::BACKGROUND_RAF_INIT_JS)
    .initialization_script(muse_scripts::BACKGROUND_SUSPEND_INIT_JS)
    .initialization_script(muse_scripts::NET_HOOK_INIT_JS)
    .initialization_script(muse_scripts::RUNTIME_INIT_JS)
    .initialization_script(r#"(() => {
      if (!/(^|\.)muse\.ai$/i.test(location.hostname)) return;
      // A child WebView and each shadow tree have separate style scopes.
      // Adopt before hydration; avoid layout reads on every SPA mutation.
      const css = `:root,body,*{scrollbar-width:thin!important}
        @media(max-width:720px){
          nav,aside,[role=navigation]{max-height:100dvh;overflow-y:auto;scrollbar-gutter:stable}
        }
        /* The avatar layer can be portalled outside main, even in a wide pane.
           Hide only the floating decoration in a conversation, not message icons. */
        :is(body:has([data-message-id],[data-message-author-role],[data-testid="message-bubble"],
          [data-testid="message-list"],main .markdown),:host-context(body:has([data-message-id])))
          :is([data-hatch-avatar-host],[data-avatar-parity-side],[data-hatch-media-owner="avatar-layer"],
              [data-hatch-avatar-media-static]):not([data-message-id] *,[data-message-author-role] *) {
          visibility:hidden!important;pointer-events:none!important
        }`;
      const seen = new WeakSet();
      let sheet;
      try {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
      } catch { sheet = null; }
      function install(root) {
        if (seen.has(root)) return;
        seen.add(root);
        try {
          if (sheet && root.adoptedStyleSheets) {
            root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
            return;
          }
        } catch { /* Older WebView: use a style node. */ }
        const style = document.createElement('style');
        style.textContent = css;
        const attach = () => (root.head || root.documentElement || root).append(style);
        if (root === document && !document.documentElement)
          document.addEventListener('DOMContentLoaded',attach,{once:true});
        else attach();
      }
      install(document);
      // WebView2 split panes can be narrower than the SPA shell's min-width.
      // Measure the live layout chain, not the manager window or inner code rails.
      function fitStage() {
        const main = document.querySelector('main,[role=main]');
        if (!main) return;
        for (let box = main; box; box = box.parentElement) {
          const parent = box.parentElement;
          if (!parent || !parent.clientWidth || parent.scrollWidth <= parent.clientWidth + 1) continue;
          const style = getComputedStyle(box);
          if (!['static','relative'].includes(style.position) || style.transform !== 'none') continue;
          const layout = getComputedStyle(parent);
          const available = parent.clientWidth - parseFloat(layout.paddingLeft) - parseFloat(layout.paddingRight);
          if (box.offsetWidth <= available + 1 && !/flex|grid/.test(layout.display)) continue;
          box.style.setProperty('min-width','0','important');
          box.style.setProperty('max-width','100%','important');
          box.style.setProperty('box-sizing','border-box','important');
          if (/flex/.test(layout.display)) box.style.setProperty('flex-shrink','1','important');
        }
      }
      let pending = false;
      function scheduleFit() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; fitStage(); });
      }
      addEventListener('resize',scheduleFit);
      addEventListener('load',scheduleFit,{once:true});
      const mount = new MutationObserver(() => {
        if (!document.querySelector('main,[role=main]')) return;
        mount.disconnect();
        scheduleFit();
      });
      mount.observe(document,{childList:true,subtree:true});
      const attachShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(...args) {
        const root = attachShadow.apply(this,args);
        install(root);
        return root;
      };
      function visit(root) {
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) {
          install(el.shadowRoot);
          visit(el.shadowRoot);
        }
      }
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',()=>visit(document),{once:true});
      else visit(document);
    })()"#);

    if let Some(tz) = acc.timezone.as_deref().filter(|s| !s.trim().is_empty()) {
      builder = builder.initialization_script(&muse_scripts::timezone_override_js(tz));
    }
    if let Some(px) = acc.proxy_url.as_deref().filter(|s| !s.trim().is_empty()) {
      if let Ok(parsed_px) = Url::parse(px) {
        builder = builder.proxy_url(parsed_px);
      }
    }

    let mgr_dl = Arc::clone(self);
    let app_dl = app.clone();
    builder = builder.on_download(move |_wv, event| {
      mgr_dl.handle_download_event(&app_dl, event)
    });

    builder = builder.on_new_window(|url, _features| handle_new_window_request(url));

    let mgr_load = Arc::clone(self);
    let app_load = app.clone();
    let acc_id_load = acc.id.clone();
    builder = builder.on_page_load(move |_wv, payload| {
      if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
        let mgr_c = Arc::clone(&mgr_load);
        let app_c = app_load.clone();
        let aid = acc_id_load.clone();
        tauri::async_runtime::spawn(async move {
          {
            let mut st = mgr_c.inner.lock().await;
            if let Some(e) = st.warm_pool.get_mut(&aid) {
              e.ready = true;
            }
          }
          mgr_c.sync_plugins_to_account(&app_c, &aid).await;
          mgr_c.probe_account_view(&app_c, &aid).await;
        });
      }
    });

    let wv = main_win
      .add_child(
        builder,
        LogicalPosition::new(left_w, top_inset),
        LogicalSize::new(stage_w, stage_h),
      )
      .map_err(|e| format!("创建账号视图失败：{e}"))?;

    if !foreground {
      let _ = wv.hide();
    }

    {
      let mut st = self.inner.lock().await;
      st.warm_pool.insert(
        acc.id.clone(),
        WarmEntry {
          account_id: acc.id.clone(),
          webview_label: label.clone(),
          ready: false,
          is_foreground: foreground,
          avatar_verified: false,
          pending_usage: None,
          last_used_ms: now_ms(),
        },
      );
      Self::apply_layout_locked(app, &mut st);
    }
    self.emit_snapshot(app).await;
    Ok(label)
  }

  // Done pill auto-dismisses: clear finished downloads 10s after completion.
  fn schedule_clear_finished(self: &Arc<Self>, app: &AppHandle) {
    let mgr = Arc::clone(self);
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(Duration::from_secs(10)).await;
      let cutoff = now_ms() - 9000;
      {
        let mut st = mgr.inner.lock().await;
        st.downloads.retain(|d| d.status == "downloading" || d.updated_at_ms > cutoff);
      }
      mgr.emit_snapshot(&app_c).await;
    });
  }

  fn handle_download_event(
    self: &Arc<Self>,
    app: &AppHandle,
    event: tauri::webview::DownloadEvent<'_>,
  ) -> bool {
    match event {
      tauri::webview::DownloadEvent::Requested { url, destination } => {
        let suggested = destination
          .file_name()
          .and_then(|n| n.to_str())
          .map(|s| s.to_string())
          .or_else(|| {
            url
              .path_segments()
              .and_then(|s| s.last())
              .filter(|s| !s.is_empty())
              .map(|s| s.to_string())
          })
          .unwrap_or_else(|| format!("muse-file-{}", now_ms()));
        let dest = Self::unique_downloads_dest(&suggested);
        *destination = dest.clone();
        let dl_id = uuid::Uuid::new_v4().to_string();
        let url_key = url.as_str().to_string();
        let fname = dest
          .file_name()
          .and_then(|n| n.to_str())
          .unwrap_or("file")
          .to_string();
        let path_str = dest.to_string_lossy().to_string();

        let mgr = Arc::clone(self);
        let app_c = app.clone();
        tauri::async_runtime::spawn(async move {
          {
            let mut st = mgr.inner.lock().await;
            st.pending_dl_by_url
              .entry(url_key)
              .or_default()
              .push_back((dl_id.clone(), dest.clone()));
            st.downloads.insert(
              0,
              DownloadItemRecord {
                id: dl_id.clone(),
                filename: fname,
                path: path_str,
                received_bytes: 0,
                total_bytes: 0,
                status: "downloading".into(),
                error: None,
                updated_at_ms: now_ms(),
              },
            );
            if st.downloads.len() > 12 {
              st.downloads.truncate(12);
            }
          }
          mgr.emit_snapshot(&app_c).await;
          // Poll on-disk file growth every 180ms while downloading so Telegram-style pill updates live!
          // v1.8.42: Finished can miss (blob/redirect URL mismatch), leaving
          // the pill spinning forever. Size stable 3s after growth = done.
          let mut last_size: i64 = 0;
          let mut stable_since = tokio::time::Instant::now();
          loop {
            tokio::time::sleep(Duration::from_millis(180)).await;
            let mut changed = false;
            let still_active = {
              let mut st = mgr.inner.lock().await;
              if let Some(item) = st.downloads.iter_mut().find(|d| d.id == dl_id) {
                if item.status != "downloading" {
                  false
                } else {
                  if let Ok(meta) = fs::metadata(&item.path) {
                    let sz = meta.len() as i64;
                    if sz != item.received_bytes {
                      item.received_bytes = sz;
                      item.updated_at_ms = now_ms();
                      changed = true;
                    }
                    if sz != last_size { last_size = sz; stable_since = tokio::time::Instant::now(); }
                    if sz > 0 && stable_since.elapsed() >= Duration::from_secs(3) {
                      item.status = "done".into();
                      item.total_bytes = sz.max(item.total_bytes);
                      item.updated_at_ms = now_ms();
                      changed = true;
                      mgr.schedule_clear_finished(&app_c);
                      false
                    } else { true }
                  } else { true }
                }
              } else {
                false
              }
            };
            if changed {
              mgr.emit_snapshot(&app_c).await;
            }
            if !still_active {
              break;
            }
          }
        });
        true
      }
      tauri::webview::DownloadEvent::Finished { url, path, success } => {
        let url_key = url.as_str().to_string();
        let mgr = Arc::clone(self);
        let app_c = app.clone();
        tauri::async_runtime::spawn(async move {
          {
            let mut st = mgr.inner.lock().await;
            let popped = st
              .pending_dl_by_url
              .get_mut(&url_key)
              .and_then(VecDeque::pop_front)
              // URL mismatch (blob/redirect): fall back to oldest active.
              .or_else(|| st.downloads.iter().rev()
                .find(|d| d.status == "downloading")
                .map(|d| (d.id.clone(), PathBuf::from(&d.path))));
            if let Some((dl_id, planned)) = popped {
              let final_path = path.unwrap_or(planned);
              let final_size = fs::metadata(&final_path).map(|m| m.len() as i64).unwrap_or(0);
              if let Some(item) = st.downloads.iter_mut().find(|d| d.id == dl_id) {
                item.path = final_path.to_string_lossy().to_string();
                if success {
                  item.status = "done".into();
                  item.received_bytes = final_size.max(item.received_bytes);
                  item.total_bytes = final_size.max(item.total_bytes);
                  item.error = None;
                } else if item.status != "canceled" {
                  item.status = "error".into();
                  item.error = Some("下载未完成".into());
                }
                item.updated_at_ms = now_ms();
              }
            }
          }
          mgr.emit_snapshot(&app_c).await;
          mgr.schedule_clear_finished(&app_c);
        });
        true
      }
      _ => true,
    }
  }

  async fn sync_plugins_to_account(&self, app: &AppHandle, account_id: &str) {
    let (label, js) = {
      let st = self.inner.lock().await;
      let Some(entry) = st.warm_pool.get(account_id) else {
        return;
      };
      let auto_pl = st.store.plugins.iter().find(|p| p.id == "builtin-auto-approve");
      let auto_enabled =
        st.store.settings.auto_approve || auto_pl.map(|p| p.enabled).unwrap_or(false);
      let cooldown_ms = auto_pl
        .and_then(|p| p.config.get("cooldownMs"))
        .and_then(|v| v.as_i64())
        .unwrap_or(4000);
      let extra_danger = auto_pl
        .and_then(|p| p.config.get("extraDangerKeywords"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
      let slash_enabled = st
        .store
        .plugins
        .iter()
        .find(|p| p.id == "builtin-quick-skill-palette")
        .map(|p| p.enabled)
        .unwrap_or(true);
      let mut slash_items: Vec<PluginSlashCommand> = Vec::new();
      if slash_enabled {
        for sk in &st.store.skills {
          if sk.enabled && sk.scope != "group_chat" {
            slash_items.push(PluginSlashCommand {
              command: sk.slug.clone(),
              title: sk.name.clone(),
              description: sk.description.clone(),
              template: sk.content.clone(),
            });
          }
        }
        for pl in &st.store.plugins {
          if pl.enabled {
            if let Some(cmds) = &pl.slash_commands {
              slash_items.extend(cmds.clone());
            }
          }
        }
      }
      let css_blocks: String = st
        .store
        .plugins
        .iter()
        .filter(|p| p.enabled)
        .filter_map(|p| p.custom_css.as_deref())
        .filter(|c| !c.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n");
      let js = format!(
        "(() => {{ window.__museAutoApprove = {}; window.__museAutoApproveCooldownMs = {}; window.__museAutoApproveExtraDanger = {}; window.__museSlashEnabled = {}; window.__museSlashItems = {}; let st = document.getElementById('__muse_plugin_css__'); if (!st) {{ st = document.createElement('style'); st.id = '__muse_plugin_css__'; (document.head || document.documentElement).appendChild(st); }} st.textContent = {}; }})();",
        if auto_enabled { "true" } else { "false" },
        cooldown_ms,
        serde_json::to_string(extra_danger).unwrap_or_else(|_| "\"\"".into()),
        if slash_enabled { "true" } else { "false" },
        serde_json::to_string(&slash_items).unwrap_or_else(|_| "[]".into()),
        serde_json::to_string(&css_blocks).unwrap_or_else(|_| "\"\"".into()),
      );
      (entry.webview_label.clone(), js)
    };
    if let Some(wv) = app.get_webview(&label) {
      let _ = wv.eval(&js);
    }
  }

  async fn sync_plugins_to_all(&self, app: &AppHandle) {
    let ids: Vec<String> = self.inner.lock().await.warm_pool.keys().cloned().collect();
    for id in ids {
      self.sync_plugins_to_account(app, &id).await;
    }
  }

  fn validated_avatar(probe: &Value) -> Option<&str> {
    let data = probe["avatar"].as_str()?;
    (probe["auth"] == true && (128..60000).contains(&data.len()) &&
      (data.starts_with("data:image/webp;base64,UklGR") || data.starts_with("data:image/png;base64,iVBORw0KGgo"))).then_some(data)
  }

  pub async fn probe_account_view(&self, app: &AppHandle, account_id: &str) {
    let (label, cached) = {
      let st = self.inner.lock().await;
      let Some(entry) = st.warm_pool.get(account_id) else { return };
      (entry.webview_label.clone(), entry.avatar_verified)
    };
    let Some(wv) = app.get_webview(&label) else { return };
    let probe = if cached {
      muse_scripts::IDENTITY_PROBE_JS.replace("const avatar = extractLiveAvatar();", "const avatar = '';" )
    } else { muse_scripts::IDENTITY_PROBE_JS.to_owned() };
    let Some(obj) = Self::eval_json(&wv, &probe).await else {
      return;
    };

    let mut changed = false;
    {
      let mut st = self.inner.lock().await;
      let Some(idx) = st.store.accounts.iter().position(|a| a.id == account_id) else {
        return;
      };
      if let Some(typed) = obj.get("typed").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        st.typed_email_hints.insert(account_id.into(), typed.into());
      }
      if let Some(pe) = obj.get("pageError").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        if st.account_errors.get(account_id).map(String::as_str) != Some(pe) {
          st.account_errors.insert(account_id.into(), pe.into());
          changed = true;
        }
      } else if st.account_errors.remove(account_id).is_some() {
        changed = true;
      }

      let bot_status = obj
        .get("botStatus")
        .and_then(|v| v.as_str())
        .unwrap_or("idle");
      if st.account_bot_states.get(account_id).map(String::as_str) != Some(bot_status) {
        st.account_bot_states.insert(account_id.into(), bot_status.into());
        changed = true;
      }

      if obj.get("loggedOut").and_then(|v| v.as_bool()) == Some(true) {
        if st.store.accounts[idx].auth_state != "logged_out" {
          st.store.accounts[idx].auth_state = "logged_out".into();
          changed = true;
        }
      } else if obj.get("auth").and_then(|v| v.as_bool()) == Some(true) {
        if st.store.accounts[idx].auth_state != "authenticated" {
          st.store.accounts[idx].auth_state = "authenticated".into();
          changed = true;
        }
      }

      let email_auth = obj.get("emailAuthoritative").and_then(|v| v.as_bool()) == Some(true);
      let typed = if obj.get("auth").and_then(|v| v.as_bool()) == Some(true) {
        st.typed_email_hints.get(account_id).cloned()
      } else {
        None
      };
      let detected_email = obj
        .get("email")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| typed.clone());
      if let Some(email) = detected_email {
        let is_authoritative = email_auth || (typed.as_deref() == Some(email.as_str()));
        let can_update = st.store.accounts[idx].email.is_none()
          || (is_authoritative && !st.store.accounts[idx].email_locked);
        if can_update && st.store.accounts[idx].email.as_deref() != Some(email.as_str()) {
          st.store.accounts[idx].email = Some(email.clone());
          if st.store.accounts[idx].auto_alias
            || st.store.accounts[idx].alias.starts_with("待登录账号")
            || st.store.accounts[idx].alias.starts_with("Muse 账号")
          {
            st.store.accounts[idx].alias = email;
            st.store.accounts[idx].auto_alias = true;
          }
          changed = true;
        }
      }

      if let Some(dn) = obj.get("displayName").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        if st.store.accounts[idx].display_name.as_deref() != Some(dn) {
          st.store.accounts[idx].display_name = Some(dn.into());
          changed = true;
        }
      }
      if let Some(av) = Self::validated_avatar(&obj) {
        if let Some(entry) = st.warm_pool.get_mut(account_id).filter(|e| e.webview_label == label && !e.avatar_verified) {
          entry.avatar_verified = true;
          if st.store.accounts[idx].avatar_url.as_deref() != Some(av) {
            st.store.accounts[idx].avatar_url = Some(av.into());
            changed = true;
          }
        }
      }
      if let Some(qd_val) = obj.get("quotaDetail").filter(|v| !v.is_null()) {
        if let Ok(qd) = serde_json::from_value::<QuotaDetail>(qd_val.clone()) {
          // A transient partial response must not erase a valid reading. Require
          // confirmation for large jumps (including a genuine period reset).
          let old = st.store.accounts[idx].quota_detail.as_ref().and_then(|q| q.plan_used_percent);
          let sample = qd.plan_used_percent;
          let stable = if let Some(entry) = st.warm_pool.get_mut(account_id).filter(|e| e.webview_label == label) {
            let pending = entry.pending_usage.take();
            match (old, sample) {
              (Some(_), None) => false,
              (_, Some(n)) if !(0..=100).contains(&n) => false,
              (Some(prev), Some(n)) if prev.abs_diff(n) >= 8 && !pending.is_some_and(|v| v.abs_diff(n) <= 2) => {
                entry.pending_usage = Some(n);
                false
              }
              _ => true,
            }
          } else { false };
          if stable && st.store.accounts[idx].quota_detail.as_ref() != Some(&qd) {
            st.store.accounts[idx].quota_text = obj
              .get("quotaText")
              .and_then(|v| v.as_str())
              .map(String::from)
              .or_else(|| Some(qd.plan_value.clone()));
            st.store.accounts[idx].quota_percent =
              sample.map(|n| 100 - n).or_else(|| obj.get("quotaPct").and_then(|v| v.as_i64()).filter(|n| (0..=100).contains(n)).map(|n| n as i32));
            st.store.accounts[idx].quota_detail = Some(qd);
            st.store.accounts[idx].last_synced_at_ms = Some(now_ms());
            changed = true;
          }
        }
      }
    }
    if changed {
      self.persist_and_emit(app).await;
    }
  }

  pub async fn probe_background_bot_status(&self, app: &AppHandle, account_id: &str) {
    let label = {
      let st = self.inner.lock().await;
      match st.warm_pool.get(account_id) {
        Some(e) if e.ready => e.webview_label.clone(),
        _ => return,
      }
    };
    let Some(wv) = app.get_webview(&label) else {
      return;
    };
    let Some(val) = Self::eval_json(&wv, muse_scripts::LIGHT_BOT_STATUS_PROBE_JS).await else {
      return;
    };
    let Some(status) = val.as_str() else { return };
    let changed = {
      let mut st = self.inner.lock().await;
      if st.account_bot_states.get(account_id).map(String::as_str) != Some(status) {
        st.account_bot_states.insert(account_id.into(), status.into());
        true
      } else {
        false
      }
    };
    if changed {
      self.emit_snapshot(app).await;
    }
  }

  pub async fn run_startup_tasks(self: &Arc<Self>, app: &AppHandle) {
    if self.read_only {
      tauri::async_runtime::spawn_blocking(|| {
        rfd::MessageDialog::new().set_title("Muse Space").set_description(LOCKED)
          .set_level(rfd::MessageLevel::Warning).show();
      });
      return;
    }
    let active = {
      let st = self.inner.lock().await;
      st.active_account_id.clone()
    };
    if let Some(aid) = active {
      let _ = self.ensure_account_view(app, &aid, true).await;
    }
    // 恢复上次的分屏：第二账号视图也要建出来，布局才会左右各半。
    self.ensure_split_second_view(app).await;
    // 15s live probe loop (foreground + lightweight background needs_auth check)
    let mgr_probe = Arc::clone(self);
    let app_probe = app.clone();
    tauri::async_runtime::spawn(async move {
      loop {
        tokio::time::sleep(Duration::from_secs(15)).await;
        let (fg_ids, bg_ids) = {
          let st = mgr_probe.inner.lock().await;
          // 分屏副屏账号与主账号一样是前台，按前台探活。
          let mut fg: Vec<String> = Vec::new();
          if let Some(id) = st.active_account_id.clone() {
            fg.push(id);
          }
          fg.extend(Self::split_pane_ids_locked(&st));
          let bgs: Vec<String> = st
            .warm_pool
            .iter()
            .filter(|(k, e)| !fg.contains(k) && e.ready)
            .map(|(k, _)| k.clone())
            .collect();
          (fg, bgs)
        };
        for id in fg_ids {
          mgr_probe.probe_account_view(&app_probe, &id).await;
        }
        for bg in bg_ids {
          mgr_probe.probe_background_bot_status(&app_probe, &bg).await;
        }
      }
    });

    // Startup 3.5s silent update check + 30-minute background polling
    let mgr_upd = Arc::clone(self);
    let app_upd = app.clone();
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(Duration::from_millis(3500)).await;
      loop {
        let enabled = mgr_upd.inner.lock().await.store.settings.auto_check_updates;
        if enabled {
          let _ = mgr_upd.perform_update_check(&app_upd, true).await;
        }
        tokio::time::sleep(Duration::from_secs(1800)).await;
      }
    });
  }

  pub async fn perform_update_check(&self, app: &AppHandle, silent: bool) -> ManagerSnapshot {
    let ver = {
      let mut st = self.inner.lock().await;
      if st.update_state.status == "downloading" || st.update_state.status == "installing" {
        return Self::make_snapshot_locked(&st);
      }
      st.update_state.status = "checking".into();
      st.update_state.message = Some("正在检查 GitHub 最新版本…".into());
      st.update_state.current_version.clone()
    };
    self.emit_snapshot(app).await;
    let res = fetch_latest_github_release(&ver).await;
    {
      let mut st = self.inner.lock().await;
      st.update_state = res.clone();
      if !silent {
        if res.has_update {
          st.notice = Some(format!(
            "发现新版本 v{}，点击右上角「更新」即可自动安装",
            res.latest_version.as_deref().unwrap_or("")
          ));
        } else if let Some(msg) = &res.message {
          st.notice = Some(msg.clone());
        }
      }
    }
    self.emit_snapshot(app).await
  }

  pub async fn dispatch(
    self: &Arc<Self>,
    app: &AppHandle,
    method: &str,
    args: Vec<Value>,
  ) -> Result<Value, String> {
    let arg0 = args.first().cloned().unwrap_or(Value::Null);
    let arg1 = args.get(1).cloned().unwrap_or(Value::Null);
    let arg2 = args.get(2).cloned().unwrap_or(Value::Null);

    match method {
      "refreshAvatar" => {
        let id = arg0.as_str().ok_or("缺少账号")?;
        let label = self.ensure_account_view(app, id, false).await?;
        let wv = app.get_webview(&label).ok_or("账号未打开")?;
        Self::eval_json(&wv, "(() => { window.__museAvatarAttempt = null; return true; })()")
          .await.filter(|v| v.as_bool() == Some(true)).ok_or("清除头像缓存失败，请等待账号加载后重试")?;
        // Keep the previous still until a loaded, usable replacement is available.
        for _ in 0..24 {
          tokio::time::sleep(Duration::from_millis(500)).await;
          if let Some(probe) = Self::eval_json(&wv, muse_scripts::IDENTITY_PROBE_JS).await {
            if let Some(image) = Self::validated_avatar(&probe) {
              let mut st = self.inner.lock().await;
              let account = st.store.accounts.iter_mut().find(|a| a.id == id).ok_or("账号不存在")?;
              account.avatar_url = Some(image.to_owned());
              if let Some(entry) = st.warm_pool.get_mut(id) { entry.avatar_verified = true; }
              drop(st);
              self.persist_and_emit(app).await;
              return Ok(json!(true));
            }
          }
        }
        Err("未获取到清晰头像，请打开账号并等待加载后重试".into())
      }
      "museHistory" => {
        let id = arg0["id"].as_str().ok_or("缺少账号")?;
        let action = arg0["action"].as_str().ok_or("缺少操作")?;
        if matches!(action, "history" | "detail") { return Err("聊天页面索引已关闭".into()); }
        if matches!(action, "spaces" | "tasks" | "gateway" | "spaceExport" | "spaceProxy" | "mailbox" | "emailThread" | "notify") {
          return self.scan_account(app, id, action, &arg0).await;
        }
        if action == "notifySubscribe" {
          return self.notify_subscribe(app, id).await;
        }
        let label = self.ensure_account_view(app, id, false).await?;
        let wv = app.get_webview(&label).ok_or("账号未打开")?;
        let js = format!("({})({})", include_str!("history.js"), arg0);
        Self::eval_json(&wv, &js).await.ok_or_else(|| "账号页面未响应".into())
      }
      "pageSearch" => {
        let id = arg0["id"].as_str().ok_or("缺少来源")?;
        let (label, base) = {
          let st = self.inner.lock().await;
          let acc = st.store.accounts.iter().find(|a| a.id == id).ok_or("账号不存在")?;
          (st.warm_pool.get(id).map(|e| e.webview_label.clone()), acc.url.clone())
        };
        // Searching must never evict an active session from the bounded warm pool.
        let Some(wv) = label.and_then(|l| app.get_webview(&l)) else { return Ok(Value::Null) };
        let base = Url::parse(base.as_deref().unwrap_or("https://muse.ai").trim()).map_err(|_| "网址无效")?;
        if base.scheme() != "https" { return Err("仅支持 HTTPS 来源".into()); }
        let mut request = arg0;
        request["origin"] = json!(base.origin().ascii_serialization());
        let js = format!("({})({})", include_str!("page_search.js"), request);
        Self::eval_json(&wv, &js).await.ok_or_else(|| "页面未响应".into())
      }

      "getSnapshot" => {
        let st = self.inner.lock().await;
        Ok(serde_json::to_value(Self::make_snapshot_locked(&st)).unwrap_or(Value::Null))
      }

      "setSection" => {
        let sec = arg0.as_str().unwrap_or("accounts").to_string();
        let active_to_open = {
          let mut st = self.inner.lock().await;
          st.active_section = sec.clone();
          if sec == "accounts" {
            st.active_account_id.clone()
          } else {
            None
          }
        };
        if let Some(aid) = active_to_open {
          let _ = self.ensure_account_view(app, &aid, true).await;
          self.ensure_split_second_view(app).await;
        }
        {
          let mut st = self.inner.lock().await;
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "openSpaceView" => {
        // Dynamic Space in a dedicated child WebView sharing the account
        // profile (same proven pattern as scan views): loads the Space UI
        // route with the account login, bundle tunnel served by the
        // official page itself. The account chat view is never navigated.
        let id = arg0["id"].as_str().ok_or("缺少账号")?.to_owned();
        let slug = arg0["slug"].as_str().unwrap_or_default().to_owned();
        if slug.is_empty() || slug.len() > 128
          || !slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
          return Err("Space slug 无效".into());
        }
        // /spaces/cvm/... is a gateway resource, not a browser route.
        let path = arg0["path"].as_str().unwrap_or_default().trim_end_matches('/');
        let key = ["/library/artifacts/", "/spaces/", "/space/"].iter()
          .find_map(|prefix| path.strip_prefix(*prefix)).unwrap_or_default();
        if key.is_empty() || key.len() > 128
          || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
          return Err("Space 页面路径无效".into());
        }
        let space_id = arg0["spaceId"].as_str().filter(|v| !v.is_empty() && v.len() <= 128
          && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'));
        let num = |k: &str| arg0[k].as_f64().filter(|v| v.is_finite()).unwrap_or(0.0);
        let (x, y, w, h) = (num("x"), num("y"), num("w").max(200.0), num("h").max(200.0));
        let zoom = arg0["zoom"].as_f64().filter(|v| v.is_finite()).unwrap_or(1.0).clamp(0.6, 1.8);
        let (acc, dir, old_view, log) = {
          let mut st = self.inner.lock().await;
          let acc = st.store.accounts.iter().find(|a| a.id == id)
            .ok_or("账号不存在")?.clone();
          let old = st.space_view.take();
          (acc, st.user_data_dir.join("profiles").join(&id), old, ScanLog::open(&st.user_data_dir, &id).ok().map(Arc::new))
        };
        // Keep the login origin and profile together. Never use an arbitrary
        // configured host, or redirect an authentication page to another route.
        let origin = acc.url.as_deref().and_then(|u| Url::parse(u.trim()).ok())
          .filter(|u| u.scheme() == "https" && u.port().is_none()
            && matches!(u.host_str(), Some("muse.ai" | "www.muse.ai" | "app.muse.ai")))
          .map(|u| u.origin().ascii_serialization()).unwrap_or_else(|| "https://muse.ai".into());
        let mut target = format!("{origin}{path}");
        let url = Url::parse(&target).map_err(|_| "Space 地址无效")?;
        let cache_key = (id.clone(), slug.clone(), target.clone(), acc.proxy_url.clone());
        let warm_candidate = {
          let st = self.inner.lock().await;
          st.warm_space.as_ref().and_then(|entry| {
            let wv = app.get_webview(&entry.label)?;
            if entry.key == cache_key && entry.parked.is_some_and(|at| at.elapsed() < Duration::from_secs(600))
              && st.modal_open && old_view.is_none()
              && wv.url().is_ok_and(|url| url.as_str().trim_end_matches('/') == entry.resolved) {
              Some((wv, entry.label.clone(), entry.parked))
            } else {
              None
            }
          })
        };
        let warm_probe = if let Some((wv, _, _)) = &warm_candidate {
          Some(
            tokio::time::timeout(
              Duration::from_millis(1500),
              Self::eval_json(wv, Self::SPACE_PROBE_JS),
            )
            .await
            .ok()
            .flatten()
            .unwrap_or(Value::Null),
          )
        } else {
          None
        };
        let warm_probe_ready = warm_probe.as_ref().is_some_and(|p| p["frameReady"].as_bool() == Some(true));
        if let Some(probe) = &warm_probe {
          if !warm_probe_ready {
            if let Some(log) = &log {
              log.event("spaceView", "warmHitInvalid", json!({
                "slug": slug,
                "frames": probe["frames"],
                "frameReady": probe["frameReady"].as_bool().unwrap_or(false)
              }));
            }
          }
        }
        let stale_warm = {
          let mut st = self.inner.lock().await;
          if let Some(entry) = st.warm_space.take() {
            if let Some(wv) = app.get_webview(&entry.label) {
              if warm_probe_ready
                && entry.label == warm_candidate.as_ref().map(|c| c.1.as_str()).unwrap_or("")
                && entry.parked == warm_candidate.as_ref().and_then(|c| c.2)
                && entry.key == cache_key && entry.parked.is_some_and(|at| at.elapsed() < Duration::from_secs(600))
                && st.modal_open && old_view.is_none() && st.space_view.is_none()
                && wv.url().is_ok_and(|url| url.as_str().trim_end_matches('/') == entry.resolved) {
                st.space_view_seq = st.space_view_seq.wrapping_add(1);
                let view_seq = st.space_view_seq;
                let watch_label = entry.label.clone();
                let watch_target = if entry.resolved.is_empty() { target.clone() } else { entry.resolved.clone() };
                st.space_view = Some(SpaceViewState {
                  label: entry.label.clone(),
                  dir: entry.dir.clone(),
                  slug: slug.clone(),
                  x, y, w, h,
                  zoom,
                  revealed: true,
                  seq: view_seq,
                });
                st.warm_space = Some(WarmSpace { parked: None, ..entry });
                // Zoom first, while still parked off-screen, so the reveal
                // never shows a 100% -> zoom jump.
                let _ = wv.eval(&format!("document.documentElement.style.zoom = '{zoom:.2}';"));
                let _ = wv.eval(muse_scripts::FOREGROUND_RESUME_REFLOW_JS);
                Self::apply_layout_locked(app, &mut st);
                if let Some(log) = &log { log.event("spaceView", "warmHit", json!({"slug":slug,"zoom":zoom})); }
                Self::spawn_space_watchdog(Arc::clone(self), app.clone(), watch_label, slug, view_seq, true, watch_target, log);
                return Ok(Value::Bool(true));
              }
              Some((wv, entry.dir, entry.key.1))
            } else {
              None
            }
          } else {
            None
          }
        };
        if let Some((wv, wdir, wslug)) = stale_warm {
          let mut rev = 0u64;
          Self::sync_space_storage(&wv, &wdir, &wslug, &mut rev).await;
          let _ = wv.close();
        }
        let mut alternatives = Vec::new();
        for route in [format!("{origin}/library/artifacts/{}", space_id.unwrap_or(&slug)), format!("{origin}/spaces/{slug}")] {
          if route != target { alternatives.push(route); }
        }
        let mut alternatives = alternatives.into_iter();
        if let Some(old) = old_view {
          if let Some(wv) = app.get_webview(&old.label) {
            let mut rev = 0u64;
            Self::sync_space_storage(&wv, &old.dir, &old.slug, &mut rev).await;
            let _ = wv.close();
          }
        }
        if let Some(log) = &log {
          log.event("spaceView", "navigate", json!({"slug":slug,"target":target}));
        }
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let (seed_ts, seed_storage) = Self::load_space_storage(&dir, &slug);
        let init_script = Self::build_space_init_script(&slug, seed_ts, &seed_storage);
        let label = format!("space-{}", uuid::Uuid::new_v4());
        let mut builder = tauri::webview::WebviewBuilder::new(
          label.clone(), tauri::WebviewUrl::External(url),
        ).data_directory(dir.clone())
          .background_color(tauri::window::Color(13, 13, 13, 255))
          .focused(false)
          .initialization_script_for_all_frames(init_script)
          .initialization_script(&muse_scripts::timezone_override_js("Pacific/Auckland"));
        if let Some(px) = acc.proxy_url.as_deref().filter(|s| !s.trim().is_empty()) {
          builder = builder.proxy_url(Url::parse(px).map_err(|_| "代理网址无效")?);
        }
        let mgr_dl = Arc::clone(self);
        let app_dl = app.clone();
        builder = builder.on_download(move |_wv, event| {
          mgr_dl.handle_download_event(&app_dl, event)
        });
        builder = builder.on_new_window(|url, _features| {
          if matches!(url.scheme(), "https" | "http") {
            let _ = open::that_detached(url.as_str());
          }
          tauri::webview::NewWindowResponse::Deny
        });
        // Create off-screen at the target viewport size to prevent flashing the
        // Muse icon rail / unstyled background before space-view.js settles.
        app.get_window("main").ok_or("主窗口不存在")?.add_child(
          builder, LogicalPosition::new(-10000.0, -10000.0), LogicalSize::new(w, h),
        ).map_err(|e| format!("创建 Space 视图失败：{e}"))?;
        let view_seq = {
          let mut st = self.inner.lock().await;
          st.space_view_seq = st.space_view_seq.wrapping_add(1);
          let seq = st.space_view_seq;
          st.space_view = Some(SpaceViewState {
            label: label.clone(),
            dir: dir.clone(),
            slug: slug.clone(),
            x, y, w, h,
            zoom,
            revealed: false,
            seq,
          });
          Self::apply_layout_locked(app, &mut st);
          seq
        };
        // Periodically persist sandboxed Space localStorage changes to DPAPI file.
        {
          let app_sync = app.clone();
          let label_sync = label.clone();
          let dir_sync = dir.clone();
          let slug_sync = slug.clone();
          tauri::async_runtime::spawn(async move {
            let mut last_rev = 0u64;
            loop {
              tokio::time::sleep(Duration::from_secs(2)).await;
              let Some(wv) = app_sync.get_webview(&label_sync) else { break };
              Self::sync_space_storage(&wv, &dir_sync, &slug_sync, &mut last_rev).await;
            }
          });
        }
        // Fast reveal + error probe: poll every ~300ms while off-screen until the
        // Space iframe is marked & sized, rail is hidden, and dark bg is filled;
        // fallback-reveal at 10s so slow/non-iframe Spaces never stall, while
        // preserving concrete error reporting for redirects/404/blank pages.
        let mgr_probe = Arc::clone(self);
        let app_probe = app.clone();
        let dir_probe = dir;
        let slug_probe = slug;
        tauri::async_runtime::spawn(async move {
          let mut revealed = false;
          let mut route_started = std::time::Instant::now();
          let mut last_log_at: Option<std::time::Instant> = None;
          let mut last_problem = String::new();
          let mut route_switches = 0u8;

          loop {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let Some(wv) = app_probe.get_webview(&label) else { return };
            let probe = tokio::time::timeout(
              Duration::from_millis(1500),
              Self::eval_json(&wv, Self::SPACE_PROBE_JS),
            ).await.ok().flatten().unwrap_or(Value::Null);
            {
              let st = mgr_probe.inner.lock().await;
              if !st.space_view.as_ref().is_some_and(|sv| sv.label == label && sv.seq == view_seq) { return; }
            }
            let elapsed = route_started.elapsed();
            let href = probe["href"].as_str().unwrap_or("").trim_end_matches('/');
            let status = probe["status"].as_u64().unwrap_or(0);
            let missing = probe["missing"].as_bool().unwrap_or(false);
            let blank = probe["blank"].as_bool().unwrap_or(true);
            let frame_ready = probe["frameReady"].as_bool().unwrap_or(false);
            let rail_hidden = probe["railHidden"].as_bool().unwrap_or(false);
            let bg_filled = probe["bgFilled"].as_bool().unwrap_or(false);
            let onboarding = probe["onboarding"].as_bool().unwrap_or(false);
            let problem = if missing { "Page not found" }
              else if status >= 400 { "页面请求失败" }
              else if href.is_empty() { "无法读取页面状态" }
              else if href != target { "页面被重定向" }
              else if blank { "页面无内容" }
              else { "" };

            if let Some(log) = &log {
              if problem != last_problem || last_log_at.map_or(true, |t| t.elapsed() >= Duration::from_secs(2)) {
                // Never persist arbitrary redirect paths or authentication parameters.
                let actual = if href == target { href } else { "other/unknown" };
                log.event("spaceView", "probe", json!({
                  "target": target, "actual": actual, "status": status, "error": problem,
                  "frameReady": frame_ready, "railHidden": rail_hidden, "bgFilled": bg_filled,
                  "onboarding": onboarding,
                  "revealed": revealed, "elapsedMs": elapsed.as_millis() as u64,
                  "frames": probe["frames"], "shadow": probe["shadow"], "textLen": probe["textLen"]
                }));
                last_problem = problem.to_owned();
                last_log_at = Some(std::time::Instant::now());
              }
            }

            if !revealed {
              // Keep the off-screen view at final zoom while it loads.
              let z = {
                let st = mgr_probe.inner.lock().await;
                st.space_view.as_ref()
                  .filter(|sv| sv.label == label && sv.seq == view_seq)
                  .map(|sv| sv.zoom)
              };
              if let Some(z) = z {
                let _ = wv.eval(&format!("document.documentElement.style.zoom = '{z:.2}';"));
              }
            }
            let ready_to_reveal = problem.is_empty() && frame_ready && rail_hidden && bg_filled && !onboarding;
            let reveal_cap = if onboarding { 60 } else { 10 };
            let reveal_timeout = !revealed && elapsed >= Duration::from_secs(reveal_cap)
              && !missing && status < 400 && (href == target || href.is_empty());

            if !revealed && (ready_to_reveal || reveal_timeout) {
              // Apply zoom while still off-screen, then reveal: the user
              // must never see the 100% -> zoom magnification step.
              let zoom_to_apply = {
                let st = mgr_probe.inner.lock().await;
                st.space_view.as_ref()
                  .filter(|sv| sv.label == label && sv.seq == view_seq)
                  .map(|sv| sv.zoom)
              };
              let Some(z) = zoom_to_apply else { return };
              let _ = wv.eval(&format!("document.documentElement.style.zoom = '{z:.2}';"));
              {
                let mut st = mgr_probe.inner.lock().await;
                if let Some(sv) = st.space_view.as_mut().filter(|sv| sv.label == label && sv.seq == view_seq) {
                  sv.revealed = true;
                  Self::apply_layout_locked(&app_probe, &mut st);
                } else {
                  return;
                }
              }
              revealed = true;
              if let Some(log) = &log {
                log.event("spaceView", "reveal", json!({
                  "slug": slug_probe,
                  "reason": if ready_to_reveal { "ready" } else { "timeout" },
                  "elapsedMs": elapsed.as_millis() as u64,
                  "zoom": z,
                  "frameReady": frame_ready, "railHidden": rail_hidden, "bgFilled": bg_filled,
                  "onboarding": onboarding
                }));
              }
              Self::spawn_space_watchdog(
                Arc::clone(&mgr_probe),
                app_probe.clone(),
                label.clone(),
                slug_probe.clone(),
                view_seq,
                false,
                target.clone(),
                log.clone(),
              );
            }

            if revealed && problem.is_empty() && (ready_to_reveal || elapsed >= Duration::from_secs(10)) {
              let mut st = mgr_probe.inner.lock().await;
              if st.space_view.as_ref().is_some_and(|sv| sv.label == label && sv.seq == view_seq) {
                st.warm_space = Some(WarmSpace { label, dir: dir_probe, key: cache_key, resolved: target, parked: None });
              }
              return;
            }

            let can_try_alt = (href == target && (missing || status == 404))
              || (elapsed >= Duration::from_secs(2) && href == origin);
            if can_try_alt && route_switches < 3 {
              if let Some(next) = alternatives.next() {
                if let Ok(next_url) = Url::parse(&next) {
                  if wv.navigate(next_url).is_ok() {
                    target = next;
                    route_started = std::time::Instant::now();
                    route_switches += 1;
                    last_problem.clear();
                    continue;
                  }
                }
              }
            }

            let hard_error = (missing || status >= 400) && (href == target || elapsed >= Duration::from_secs(2));
            if !hard_error && elapsed < Duration::from_secs(18) {
              continue;
            }
            if !revealed && onboarding && problem.is_empty() && elapsed < Duration::from_secs(65) {
              continue;
            }
            if problem.is_empty() {
              let mut st = mgr_probe.inner.lock().await;
              if st.space_view.as_ref().is_some_and(|sv| sv.label == label && sv.seq == view_seq) {
                st.warm_space = Some(WarmSpace { label, dir: dir_probe, key: cache_key, resolved: target, parked: None });
              }
              return;
            }
            let http = if status > 0 { format!("HTTP {status}") } else { "HTTP 状态未知".to_owned() };
            let redirect = if href.is_empty() || href == target { String::new() }
              else { format!(" → {href}") };
            let msg = format!("{target}{redirect}：{problem}（{http}）");
            if let Some(mgr_wv) = app_probe.get_webview("manager") {
              let js = format!("window.__museSpaceViewStatus && window.__museSpaceViewStatus({});",
                json!(msg));
              let _ = mgr_wv.eval(&js);
            }
            return;
          }
        });
        Ok(Value::Bool(true))
      }
      "spaceViewBounds" => {
        let num = |k: &str| arg0[k].as_f64().filter(|v| v.is_finite()).unwrap_or(0.0);
        let (x, y, w, h) = (num("x"), num("y"), num("w").max(200.0), num("h").max(200.0));
        let mut st = self.inner.lock().await;
        if let Some(sv) = &mut st.space_view {
          sv.x = x; sv.y = y; sv.w = w; sv.h = h;
        }
        Self::apply_layout_locked(app, &mut st);
        Ok(Value::Bool(true))
      }
      "spaceViewZoom" => {
        let zoom = arg0.as_f64().filter(|v| v.is_finite()).unwrap_or(1.0).clamp(0.6, 1.8);
        let label = {
          let mut st = self.inner.lock().await;
          if let Some(sv) = &mut st.space_view {
            sv.zoom = zoom;
            if sv.revealed { Some(sv.label.clone()) } else { None }
          } else {
            None
          }
        };
        if let Some(wv) = label.and_then(|l| app.get_webview(&l)) {
          let _ = wv.eval(&format!("document.documentElement.style.zoom = '{zoom:.2}';"));
        }
        Ok(Value::Bool(true))
      }
      "closeSpaceView" => {
        let flush = {
          let st = self.inner.lock().await;
          st.space_view.as_ref().and_then(|sv| {
            app.get_webview(&sv.label).map(|wv| (wv, sv.dir.clone(), sv.slug.clone()))
          })
        };
        if let Some((wv, dir, slug)) = flush {
          let mut rev = 0u64;
          Self::sync_space_storage(&wv, &dir, &slug, &mut rev).await;
        }
        let mut st = self.inner.lock().await;
        if let Some(sv) = st.space_view.take() {
          if let Some(wv) = app.get_webview(&sv.label) {
            if arg0["park"].as_bool() == Some(true)
              && st.warm_space.as_ref().is_some_and(|e| e.label == sv.label) && wv.hide().is_ok() {
              let at = std::time::Instant::now();
              if let Some(e) = &mut st.warm_space { e.parked = Some(at); }
              let mgr = Arc::clone(self);
              let parked_label = sv.label;
              let parked_dir = sv.dir;
              let parked_slug = sv.slug;
              tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(600)).await;
                let should_close = {
                  let mut st = mgr.inner.lock().await;
                  if st.warm_space.as_ref().is_some_and(|e| e.label == parked_label && e.parked == Some(at)) {
                    st.warm_space = None;
                    true
                  } else {
                    false
                  }
                };
                if should_close {
                  let mut rev = 0u64;
                  Self::sync_space_storage(&wv, &parked_dir, &parked_slug, &mut rev).await;
                  let _ = wv.close();
                }
              });
            } else {
              st.warm_space = None;
              let _ = wv.close();
            }
          }
        }
        Self::apply_layout_locked(app, &mut st);
        Ok(Value::Bool(true))
      }
      "setModalOpen" => {
        let open = arg0.as_bool().unwrap_or(false);
        let old_space = {
          let mut st = self.inner.lock().await;
          st.modal_open = open;
          // Safety net: no modal, no floating Space view.
          let old = if open { None } else { st.space_view.take() };
          Self::apply_layout_locked(app, &mut st);
          old
        };
        if let Some(old) = old_space {
          if let Some(wv) = app.get_webview(&old.label) {
            let mut rev = 0u64;
            Self::sync_space_storage(&wv, &old.dir, &old.slug, &mut rev).await;
            let _ = wv.close();
          }
        }
        Ok(Value::Bool(true))
      }

      "setSidebarCollapsed" => {
        let collapsed = arg0.as_bool().unwrap_or(false);
        {
          let mut st = self.inner.lock().await;
          st.sidebar_collapsed = collapsed;
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(Value::Bool(true))
      }

      "startWindowDrag" => {
        if let Some(win) = app.get_window("main") {
          let _ = win.start_dragging();
        }
        Ok(Value::Bool(true))
      }

      "toggleWindowZoom" => {
        if let Some(win) = app.get_window("main") {
          if win.is_maximized().unwrap_or(false) {
            let _ = win.unmaximize();
          } else {
            let _ = win.maximize();
          }
        }
        Ok(Value::Bool(true))
      }

      "setMiniMode" => {
        let next = arg0.as_bool().unwrap_or(false);
        let mut st = self.inner.lock().await;
        if next != st.mini_mode {
          st.mini_mode = next;
          if let Some(win) = app.get_window("main") {
            if next {
              if let (Ok(sz), Ok(sf)) = (win.inner_size(), win.scale_factor()) {
                let sf = sf.max(0.5);
                st.pre_mini_size = Some(((sz.width as f64) / sf, (sz.height as f64) / sf));
              }
              let _ = win.unmaximize();
              let _ = win.set_min_size(Some(tauri::Size::Logical(LogicalSize::new(360.0, 500.0))));
              let _ = win.set_size(tauri::Size::Logical(LogicalSize::new(420.0, 680.0)));
              let _ = win.set_always_on_top(true);
            } else {
              let _ = win.set_always_on_top(false);
              let _ = win.set_min_size(Some(tauri::Size::Logical(LogicalSize::new(760.0, 400.0))));
              let (rw, rh) = st.pre_mini_size.unwrap_or((1360.0, 880.0));
              let _ = win.set_size(tauri::Size::Logical(LogicalSize::new(rw, rh)));
            }
          }
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(json!({ "mini": st.mini_mode }))
      }

      "setActiveMuseZoom" => {
        let delta = arg0.as_f64().unwrap_or(0.0);
        let (acc_id, next_zoom) = {
          let mut st = self.inner.lock().await;
          let Some(id) = st.active_account_id.clone() else {
            return Ok(json!({ "zoomPercent": 100 }));
          };
          let cur = st.active_zoom.get(&id).copied().unwrap_or(1.0);
          let next = if delta == 0.0 { 1.0 } else { (cur + delta).clamp(0.6, 1.8) };
          st.active_zoom.insert(id.clone(), next);
          (id, next)
        };
        if let Some(wv) = self.active_muse_webview(app).await {
          let _ = wv.eval(&format!("document.documentElement.style.zoom = '{next_zoom:.2}';"));
        }
        let _ = acc_id;
        Ok(json!({ "zoomPercent": (next_zoom * 100.0).round() as i64 }))
      }

      "scanScheduledTasks" => {
        let targets: Vec<(String, String, String)> = {
          let st = self.inner.lock().await;
          st.store
            .accounts
            .iter()
            .filter_map(|acc| {
              let entry = st.warm_pool.get(&acc.id)?;
              if !entry.ready {
                return None;
              }
              Some((acc.id.clone(), acc.alias.clone(), entry.webview_label.clone()))
            })
            .collect()
        };
        let mut results: Vec<Value> = Vec::new();
        for (acc_id, alias, label) in targets {
          let Some(wv) = app.get_webview(&label) else { continue };
          let val = Self::eval_json(&wv, muse_scripts::SCAN_SCHEDULED_TASKS_JS)
            .await
            .unwrap_or(Value::Null);
          let Some(arr) = val.get("tasks").and_then(|v| v.as_array()) else { continue };
          for (idx, item) in arr.iter().enumerate() {
            results.push(json!({
              "id": format!("{acc_id}_{idx}"),
              "accountId": acc_id,
              "accountAlias": alias,
              "title": item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
              "schedule": item.get("schedule").and_then(|v| v.as_str()).unwrap_or(""),
              "status": item.get("status").and_then(|v| v.as_str()).unwrap_or(""),
            }));
          }
        }
        Ok(Value::Array(results))
      }

      "createAccount" => {
        let raw_alias = arg0.get("alias").and_then(|v| v.as_str()).unwrap_or("").trim();
        let note = arg0.get("note").and_then(|v| v.as_str()).unwrap_or("").chars().take(120).collect::<String>();
        let proxy_url = normalize_account_proxy(arg0.get("proxyUrl").and_then(|v| v.as_str()))?;
        let chrome_profile = normalize_chrome_profile(arg0.get("chromeProfile").and_then(|v| v.as_str()))?;
        let timezone = arg0
          .get("timezone")
          .and_then(|v| v.as_str())
          .map(str::trim)
          .filter(|s| !s.is_empty())
          .map(String::from);
        let tags: Vec<String> = arg0
          .get("tags")
          .and_then(|v| v.as_array())
          .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).collect())
          .unwrap_or_default();
        let pinned = arg0.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);
        let ck_raw = arg0.get("cookieText").and_then(|v| v.as_str()).unwrap_or("").trim();
        let cookies = if ck_raw.is_empty() { vec![] } else { parse_cookie_input(ck_raw)? };
        let email_hint = if cookies.is_empty() { None } else { extract_email_hint_from_cookies(&cookies) };
        let (exp_ms, sess_only) = summarize_cookie_expiry(&cookies);

        let id = uuid::Uuid::new_v4().to_string();
        let new_id = {
          let mut st = self.inner.lock().await;
          let count = st.store.accounts.len() + 1;
          let alias = if !raw_alias.is_empty() {
            raw_alias.chars().take(48).collect()
          } else if let Some(em) = &email_hint {
            em.clone()
          } else if cookies.is_empty() {
            format!("待登录账号 {count}")
          } else {
            format!("Muse 账号 {count}")
          };
          st.store.accounts.push(MuseAccountRecord {
            id: id.clone(),
            alias,
            email: email_hint,
            display_name: None,
            note,
            created_at_ms: now_ms(),
            auto_alias: raw_alias.is_empty(),
            proxy_url,
            chrome_profile,
            timezone,
            avatar_url: None,
            quota_text: None,
            quota_percent: None,
            quota_detail: None,
            auth_state: if cookies.is_empty() { "unknown".into() } else { "authenticated".into() },
            cookie_expires_at_ms: exp_ms,
            cookie_session_only: sess_only,
            last_synced_at_ms: None,
            pinned,
            tags,
            email_locked: false,
            color: arg0
              .get("color")
              .and_then(|v| v.as_str())
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .map(String::from),
            url: arg0
              .get("url")
              .and_then(|v| v.as_str())
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .map(String::from)
              .or_else(|| Some("https://muse.ai".into())),
          });
          st.active_account_id = Some(id.clone());
          st.active_external_web_id = None;
          st.store.last_active_account_id = Some(id.clone());
          st.active_section = "accounts".into();
          st.notice = Some("已创建独立隔离 Muse 账号容器".into());
          id
        };
        let _ = self.ensure_account_view(app, &new_id, true).await;
        if !cookies.is_empty() {
          self.inject_cookies_via_js(app, &new_id, &cookies).await;
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "selectAccount" => {
        let id = arg0.as_str().ok_or("缺少账号 ID")?.to_string();
        {
          let mut st = self.inner.lock().await;
          if !st.store.accounts.iter().any(|a| a.id == id) {
            return Err("账号不存在".into());
          }
          // 分屏时点选副屏账号：与主账号换位而不是关闭分屏。
          if st.store.split_view_enabled {
            if st.store.split_second_account_id.as_deref() == Some(id.as_str()) {
              st.store.split_second_account_id = st.active_account_id.clone();
            } else if st.store.split_pane_count >= 3
              && st.store.split_third_account_id.as_deref() == Some(id.as_str())
            {
              st.store.split_third_account_id = st.active_account_id.clone();
            }
          }
          st.active_account_id = Some(id.clone());
          st.store.last_active_account_id = Some(id.clone());
          st.active_section = "accounts".into();
          // 切回 Muse 账号时退出外部 web 视图。
          st.active_external_web_id = None;
        }
        let _ = self.ensure_account_view(app, &id, true).await;
        self.ensure_split_second_view(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      // ---- 分屏 / 外部 web / 能力包同步 ----
      "setSplitView" => {
        let enabled = arg0.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
        // secondAccountId / thirdAccountId 缺省 = 保持原记录；显式 null = 清除；字符串 = 指定。
        // paneCount 缺省 = 保持原列数；2 = 双屏，3 = 三屏。
        let second_arg_present = arg0.get("secondAccountId").is_some();
        let second_arg = arg0
          .get("secondAccountId")
          .and_then(|v| v.as_str())
          .map(String::from);
        let third_arg_present = arg0.get("thirdAccountId").is_some();
        let third_arg = arg0
          .get("thirdAccountId")
          .and_then(|v| v.as_str())
          .map(String::from);
        let pane_count_arg = arg0.get("paneCount").and_then(|v| v.as_i64());
        let (primary_id, pane_ids) = {
          let mut st = self.inner.lock().await;
          if second_arg_present {
            st.store.split_second_account_id = second_arg;
          }
          if third_arg_present {
            st.store.split_third_account_id = third_arg;
          }
          if let Some(pc) = pane_count_arg {
            st.store.split_pane_count = if pc >= 3 { 3 } else { 2 };
          }
          let second_valid = st.store.split_second_account_id.as_deref().is_some_and(|sid| {
            Some(sid) != st.active_account_id.as_deref()
              && st.store.accounts.iter().any(|a| a.id == sid)
          });
          if enabled && second_valid && st.active_account_id.is_some() {
            st.store.split_view_enabled = true;
            st.active_section = "accounts".into();
            st.active_external_web_id = None;
            // 三屏第三账号无效时 normalize 降为双屏，不关分屏。
            let active_id = st.active_account_id.clone();
            Self::normalize_split_store(&mut st.store, active_id.as_deref());
            if pane_count_arg.is_some_and(|pc| pc >= 3) && st.store.split_pane_count < 3 {
              st.notice = Some("三屏第三账号无效，已保持双屏".into());
            }
          } else {
            // 关闭分屏；若是因第二账号无效而开不了，一并清掉无效记录。
            st.store.split_view_enabled = false;
            if enabled && !second_valid {
              st.store.split_second_account_id = None;
              st.store.split_third_account_id = None;
              st.store.split_pane_count = 2;
              st.notice = Some("分屏第二账号无效，已关闭分屏".into());
            }
          }
          (
            st.active_account_id.clone(),
            Self::split_pane_ids_locked(&st),
          )
        };
        if let Some(pid) = primary_id {
          let _ = self.ensure_account_view(app, &pid, true).await;
        }
        for sid in &pane_ids {
          let _ = self.ensure_account_view(app, sid, false).await;
        }
        {
          let mut st = self.inner.lock().await;
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openExternalWeb" => {
        let id = arg0
          .get("id")
          .and_then(|v| v.as_str())
          .or_else(|| arg0.as_str())
          .ok_or("缺少外部预设 ID")?
          .to_string();
        // 先建视图（内部校验 kind=web 与 baseUrl），成功后才切状态。
        self.ensure_external_web_view(app, &id).await?;
        {
          let mut st = self.inner.lock().await;
          st.active_external_web_id = Some(id);
          st.active_section = "accounts".into();
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "closeExternalWeb" => {
        {
          let mut st = self.inner.lock().await;
          st.active_external_web_id = None;
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "scanCapabilitySource" => {
        let dir_raw = arg0
          .get("dir")
          .and_then(|v| v.as_str())
          .or_else(|| arg0.as_str())
          .map(str::trim)
          .filter(|s| !s.is_empty())
          .ok_or("请选择能力包源目录")?
          .to_string();
        let dir_path = PathBuf::from(&dir_raw);
        let packages = tokio::task::spawn_blocking(move || {
          scan_capability_source_directory(&dir_path)
        })
        .await
        .map_err(|_| "扫描能力包源目录失败".to_string())??;
        let count = packages.len();
        {
          let mut st = self.inner.lock().await;
          st.store.scanned_capabilities = packages;
          st.store.settings.capability_source_dir = dir_raw;
          st.notice = Some(format!("已扫描到 {count} 个本地能力包"));
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "sendCapabilityToAccount" => {
        let package_id = arg0
          .get("packageId")
          .and_then(|v| v.as_str())
          .ok_or("缺少 packageId")?
          .to_string();
        let account_id = arg0
          .get("accountId")
          .and_then(|v| v.as_str())
          .ok_or("缺少 accountId")?
          .to_string();
        let pkg = {
          let st = self.inner.lock().await;
          if !st.store.accounts.iter().any(|a| a.id == account_id) {
            return Err("账号不存在".into());
          }
          st.store
            .scanned_capabilities
            .iter()
            .find(|p| p.id == package_id)
            .cloned()
            .ok_or("能力包不存在，请先重新扫描源目录")?
        };
        let message = Self::build_capability_install_message(&pkg);
        // 确保目标账号视图存在；不切走当前主账号（分屏第二账号 / 后台账号也能收）。
        let label = self.ensure_account_view(app, &account_id, false).await?;
        let wv = app
          .get_webview(&label)
          .ok_or("目标账号视图不可用，请稍后重试")?;
        let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
        // 等页面加载完成（新视图 ready 前输入框还不存在）。
        for _ in 0..40 {
          let ready = self
            .inner
            .lock()
            .await
            .warm_pool
            .get(&account_id)
            .map(|e| e.ready)
            .unwrap_or(false);
          if ready {
            break;
          }
          tokio::time::sleep(Duration::from_millis(350)).await;
        }
        let _ = Self::eval_json(&wv, muse_scripts::WAKE_GROUP_WEBVIEW_JS).await;
        tokio::time::sleep(Duration::from_millis(380)).await;
        let host = wv
          .url()
          .ok()
          .and_then(|u| u.host_str().map(String::from))
          .unwrap_or_else(|| "muse.ai".into());
        let adapter = {
          let st = self.inner.lock().await;
          resolve_adapter_for_host(&st.store.site_adapter_overrides, &host)
        };
        let job_id = format!("cap_{}", &uuid::Uuid::new_v4().to_string()[..8]);
        let send_js = muse_scripts::build_group_send_js(&adapter, &job_id, &message);
        let mut send_obj = Value::Null;
        for attempt in 0..20 {
          if let Some(v) = Self::eval_json(&wv, &send_js).await {
            let ok = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false);
            let status = v
              .get("status")
              .and_then(|s| s.as_str())
              .unwrap_or("error")
              .to_string();
            send_obj = v;
            if ok || (status != "no_composer" && status != "retry_soon") || attempt == 19 {
              break;
            }
          }
          tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if send_obj.get("ok").and_then(|b| b.as_bool()) != Some(true) {
          // 注入失败：不标任何同步状态，直接报错。
          let err = send_obj
            .get("error")
            .and_then(|s| s.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("发送能力包安装消息失败，请检查该账号登录状态后重试")
            .to_string();
          // 恢复布局挂起状态（刚才临时解除过后台挂起）。
          let mut st = self.inner.lock().await;
          Self::apply_layout_locked(app, &mut st);
          return Err(err);
        }
        // 注入并发送成功后才记 sent_pending。
        {
          let mut st = self.inner.lock().await;
          st.store
            .capability_sync_records
            .entry(package_id.clone())
            .or_default()
            .insert(
              account_id.clone(),
              CapabilityAccountSyncRecord {
                status: "sent_pending".into(),
                synced_hash: Some(pkg.content_hash.clone()),
                sent_at_ms: Some(now_ms()),
                confirmed_at_ms: None,
              },
            );
          st.notice = Some(format!("已把「{}」发送到目标账号，等待确认安装", pkg.name));
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "markCapabilitySync" => {
        let package_id = arg0
          .get("packageId")
          .and_then(|v| v.as_str())
          .ok_or("缺少 packageId")?
          .to_string();
        let account_id = arg0
          .get("accountId")
          .and_then(|v| v.as_str())
          .ok_or("缺少 accountId")?
          .to_string();
        let status = arg0
          .get("status")
          .and_then(|v| v.as_str())
          .ok_or("缺少 status")?
          .to_string();
        if status != "confirmed" && status != "unsynced" {
          return Err("status 只能是 confirmed 或 unsynced".into());
        }
        {
          let mut st = self.inner.lock().await;
          if !st.store.accounts.iter().any(|a| a.id == account_id) {
            return Err("账号不存在".into());
          }
          if status == "confirmed" {
            let pkg_hash = st
              .store
              .scanned_capabilities
              .iter()
              .find(|p| p.id == package_id)
              .map(|p| p.content_hash.clone());
            let has_record = st
              .store
              .capability_sync_records
              .get(&package_id)
              .is_some_and(|m| m.contains_key(&account_id));
            if !has_record && pkg_hash.is_none() {
              return Err("能力包不存在，请先重新扫描源目录".into());
            }
            let rec = st
              .store
              .capability_sync_records
              .entry(package_id.clone())
              .or_default()
              .entry(account_id.clone())
              .or_insert(CapabilityAccountSyncRecord {
                status: "unsynced".into(),
                synced_hash: None,
                sent_at_ms: None,
                confirmed_at_ms: None,
              });
            rec.status = "confirmed".into();
            if rec.synced_hash.is_none() {
              rec.synced_hash = pkg_hash;
            }
            rec.confirmed_at_ms = Some(now_ms());
          } else {
            let now_empty = match st.store.capability_sync_records.get_mut(&package_id) {
              Some(per_account) => {
                per_account.remove(&account_id);
                per_account.is_empty()
              }
              None => false,
            };
            if now_empty {
              st.store.capability_sync_records.remove(&package_id);
            }
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateAccount" => {
        let id = arg0.get("accountId").and_then(|v| v.as_str()).ok_or("缺少 accountId")?.to_string();
        let mut needs_recreate = false;
        let mut imported_cookies: Vec<CookieSpec> = vec![];
        {
          let mut st = self.inner.lock().await;
          let idx = st.store.accounts.iter().position(|a| a.id == id).ok_or("账号不存在")?;
          if let Some(a) = arg0.get("alias").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            let next: String = a.chars().take(48).collect();
            if next != st.store.accounts[idx].alias && !next.starts_with("待登录账号") {
              st.store.accounts[idx].alias = next;
              st.store.accounts[idx].auto_alias = false;
            }
          }
          if let Some(n) = arg0.get("note").and_then(|v| v.as_str()) {
            st.store.accounts[idx].note = n.chars().take(120).collect();
          }
          if arg0.get("email").is_some() {
            let raw_em = arg0.get("email").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
            if raw_em.is_empty() {
              st.store.accounts[idx].email = None;
              st.store.accounts[idx].email_locked = false;
            } else if st.store.accounts[idx].email.as_deref() != Some(raw_em.as_str()) {
              st.store.accounts[idx].email = Some(raw_em.chars().take(120).collect());
              st.store.accounts[idx].email_locked = true;
            }
          }
          if let Some(tags_arr) = arg0.get("tags").and_then(|v| v.as_array()) {
            st.store.accounts[idx].tags = tags_arr
              .iter()
              .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
              .filter(|s| !s.is_empty())
              .collect();
          }
          if let Some(pin) = arg0.get("pinned").and_then(|v| v.as_bool()) {
            st.store.accounts[idx].pinned = pin;
          }
          if arg0.get("color").is_some() {
            st.store.accounts[idx].color = arg0
              .get("color")
              .and_then(|v| v.as_str())
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .map(String::from);
          }
          if arg0.get("url").is_some() {
            st.store.accounts[idx].url = arg0
              .get("url")
              .and_then(|v| v.as_str())
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .map(String::from);
          }
          if arg0.get("proxyUrl").is_some() {
            let np = normalize_account_proxy(arg0.get("proxyUrl").and_then(|v| v.as_str()))?;
            if st.store.accounts[idx].proxy_url != np {
              st.store.accounts[idx].proxy_url = np;
              needs_recreate = true;
            }
          }
          if arg0.get("chromeProfile").is_some() {
            let ncp = normalize_chrome_profile(arg0.get("chromeProfile").and_then(|v| v.as_str()))?;
            st.store.accounts[idx].chrome_profile = ncp;
          }
          if arg0.get("timezone").is_some() {
            let ntz = arg0
              .get("timezone")
              .and_then(|v| v.as_str())
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .map(String::from);
            if st.store.accounts[idx].timezone != ntz {
              st.store.accounts[idx].timezone = ntz;
              needs_recreate = true;
            }
          }
          if let Some(ck) = arg0.get("cookieText").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            let parsed = parse_cookie_input(ck)?;
            let (exp, sess) = summarize_cookie_expiry(&parsed);
            st.store.accounts[idx].cookie_expires_at_ms = exp;
            st.store.accounts[idx].cookie_session_only = sess;
            st.store.accounts[idx].auth_state = "authenticated".into();
            if st.store.accounts[idx].email.is_none() {
              st.store.accounts[idx].email = extract_email_hint_from_cookies(&parsed);
            }
            imported_cookies = parsed;
          }
          if needs_recreate || !imported_cookies.is_empty() {
            Self::discard_warm_space(app, &mut st, &id);
          }
          if needs_recreate {
            if let Some(rem) = st.warm_pool.remove(&id) {
              if let Some(wv) = app.get_webview(&rem.webview_label) {
                let _ = wv.close();
              }
            }
          }
          st.notice = Some("已保存账号配置".into());
        }
        if needs_recreate || !imported_cookies.is_empty() {
          let is_fg = self.inner.lock().await.active_account_id.as_deref() == Some(id.as_str());
          let _ = self.ensure_account_view(app, &id, is_fg).await;
          if !imported_cookies.is_empty() {
            self.inject_cookies_via_js(app, &id, &imported_cookies).await;
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "togglePinAccount" => {
        let id = arg0.as_str().ok_or("缺少账号 ID")?;
        {
          let mut st = self.inner.lock().await;
          if let Some(a) = st.store.accounts.iter_mut().find(|a| a.id == id) {
            a.pinned = !a.pinned;
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteAccount" => {
        let id = arg0.as_str().ok_or("缺少账号 ID")?.to_string();
        let prof_dir = {
          let mut st = self.inner.lock().await;
          Self::discard_warm_space(app, &mut st, &id);
          if let Some(rem) = st.warm_pool.remove(&id) {
            if let Some(wv) = app.get_webview(&rem.webview_label) {
              let _ = wv.close();
            }
          }
          st.store.accounts.retain(|a| a.id != id);
          for g in &mut st.store.group_chats {
            g.members.retain(|m| !(m.kind == "muse" && m.id == id));
          }
          if st.active_account_id.as_deref() == Some(id.as_str()) {
            st.active_account_id = st.store.accounts.first().map(|a| a.id.clone());
            st.store.last_active_account_id = st.active_account_id.clone();
          }
          // 被删账号若在分屏里：第二被删则第三顶上降双屏，第三被删只降双屏，
          // 主账号被删后新主账号与副屏重复也由 normalize 修正。其能力包同步记录一并清掉。
          if st.store.split_second_account_id.as_deref() == Some(id.as_str()) {
            st.store.split_second_account_id = None;
          }
          if st.store.split_third_account_id.as_deref() == Some(id.as_str()) {
            st.store.split_third_account_id = None;
          }
          {
            let active_id = st.active_account_id.clone();
            Self::normalize_split_store(&mut st.store, active_id.as_deref());
          }
          for per_account in st.store.capability_sync_records.values_mut() {
            per_account.remove(&id);
          }
          st.store
            .capability_sync_records
            .retain(|_, per_account| !per_account.is_empty());
          st.account_errors.remove(&id);
          st.account_bot_states.remove(&id);
          st.notice = Some("已删除账号及其隔离数据目录".into());
          st.user_data_dir.join("profiles").join(&id)
        };
        let _ = fs::remove_dir_all(prof_dir);
        {
          let mut st = self.inner.lock().await;
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "reorderAccounts" => {
        if let Some(ids) = arg0.as_array() {
          let order: Vec<String> = ids.iter().filter_map(|v| v.as_str().map(String::from)).collect();
          let mut st = self.inner.lock().await;
          let mut map: HashMap<String, MuseAccountRecord> = st
            .store
            .accounts
            .drain(..)
            .map(|a| (a.id.clone(), a))
            .collect();
          for id in order {
            if let Some(a) = map.remove(&id) {
              st.store.accounts.push(a);
            }
          }
          for (_, rem) in map {
            st.store.accounts.push(rem);
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "clearAccountSession" => {
        let id = arg0.as_str().ok_or("缺少账号 ID")?.to_string();
        let prof_dir = {
          let mut st = self.inner.lock().await;
          Self::discard_warm_space(app, &mut st, &id);
          if let Some(rem) = st.warm_pool.remove(&id) {
            if let Some(wv) = app.get_webview(&rem.webview_label) {
              let _ = wv.close();
            }
          }
          if let Some(a) = st.store.accounts.iter_mut().find(|a| a.id == id) {
            a.email = None;
            a.email_locked = false;
            a.avatar_url = None;
            a.quota_text = None;
            a.quota_percent = None;
            a.quota_detail = None;
            a.auth_state = "logged_out".into();
            a.cookie_expires_at_ms = None;
            a.cookie_session_only = false;
          }
          st.notice = Some("已清理该账号会话，请重新登录".into());
          st.user_data_dir.join("profiles").join(&id)
        };
        let _ = fs::remove_dir_all(&prof_dir);
        let is_fg = self.inner.lock().await.active_account_id.as_deref() == Some(id.as_str());
        let _ = self.ensure_account_view(app, &id, is_fg).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "refreshAccountQuota" => {
        let target_id = arg0.as_str().filter(|s| !s.is_empty()).map(String::from);
        let ids: Vec<String> = {
          let st = self.inner.lock().await;
          if let Some(t) = target_id {
            vec![t]
          } else {
            st.warm_pool.keys().cloned().collect()
          }
        };
        for id in ids {
          if let Some(lbl) = self.inner.lock().await.warm_pool.get(&id).map(|e| e.webview_label.clone()) {
            if let Some(wv) = app.get_webview(&lbl) {
              let _ = wv.eval("window.__museRefreshBackendQuota && window.__museRefreshBackendQuota(true);");
            }
          }
          tokio::time::sleep(Duration::from_millis(400)).await;
          self.probe_account_view(app, &id).await;
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "copyAccountCookies" => {
        let id = arg0.as_str().ok_or("缺少账号 ID")?;
        let fmt = arg1.as_str().unwrap_or("netscape");
        let label = self.ensure_account_view(app, id, false).await?;
        let mut specs: Vec<CookieSpec> = Vec::new();
        if let Some(wv) = app.get_webview(&label) {
          if let Some(val) = Self::eval_json(&wv, "JSON.stringify(document.cookie || '')").await {
            if let Some(raw) = val.as_str() {
              if let Ok(parsed) = parse_cookie_input(raw) {
                specs = parsed;
              }
            }
          }
        }
        let formatted = format_cookies_export(&specs, fmt);
        if let Ok(mut cb) = arboard::Clipboard::new() {
          let _ = cb.set_text(formatted);
        }
        {
          let mut st = self.inner.lock().await;
          st.notice = Some(format!("已复制 {} 条 Cookie（{fmt}）", specs.len()));
        }
        self.emit_snapshot(app).await;
        Ok(json!({ "count": specs.len(), "format": fmt }))
      }

      "testProxy" => {
        let raw = arg0.as_str().unwrap_or("");
        let res = test_proxy_connection(raw).await;
        Ok(serde_json::to_value(res).unwrap())
      }

      "reloadActiveMuse" => {
        if let Some(wv) = self.active_muse_webview(app).await {
          let _ = wv.eval("location.reload();");
        }
        Ok(Value::Bool(true))
      }

      "navigateActiveMuse" => {
        let action = arg0.as_str().unwrap_or("home");
        if let Some(wv) = self.active_muse_webview(app).await {
          match action {
            "back" => { let _ = wv.eval("history.back();"); }
            "forward" => { let _ = wv.eval("history.forward();"); }
            _ => { let _ = wv.eval("location.href = 'https://muse.ai/';"); }
          }
        }
        Ok(Value::Bool(true))
      }

      "copyActiveMuseUrl" => {
        let url_str = self
          .active_muse_webview(app)
          .await
          .and_then(|wv| wv.url().ok())
          .map(|u| u.to_string())
          .unwrap_or_else(|| "https://muse.ai/".into());
        if let Ok(mut cb) = arboard::Clipboard::new() {
          let _ = cb.set_text(url_str.clone());
        }
        {
          let mut st = self.inner.lock().await;
          st.notice = Some("已复制当前 Muse 页面链接".into());
        }
        self.emit_snapshot(app).await;
        Ok(json!({ "url": url_str }))
      }

      "switchToBestQuotaAccount" => {
        let best_id = {
          let st = self.inner.lock().await;
          self.pick_best_quota_locked(&st, st.active_account_id.as_deref())
        };
        let Some(target) = best_id else {
          return Err("暂无其他可用账号".into());
        };
        {
          let mut st = self.inner.lock().await;
          st.active_account_id = Some(target.clone());
          st.store.last_active_account_id = Some(target.clone());
          st.active_section = "accounts".into();
          st.notice = Some("已自动切换到额度最充裕的账号".into());
        }
        let _ = self.ensure_account_view(app, &target, true).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "continueConversationOnBestAccount" => {
        let mut excerpt = String::new();
        if let Some(wv) = self.active_muse_webview(app).await {
          if let Some(val) = Self::eval_json(&wv, muse_scripts::EXPORT_CONVERSATION_JS).await {
            if let Some(msgs) = val.get("messages").and_then(|m| m.as_array()) {
              let recent: Vec<String> = msgs
                .iter()
                .rev()
                .take(8)
                .rev()
                .filter_map(|m| {
                  let role = m.get("role").and_then(|r| r.as_str()).unwrap_or("消息");
                  let txt = m.get("text").and_then(|t| t.as_str()).unwrap_or("");
                  if txt.is_empty() { None } else { Some(format!("【{role}】{}", txt.chars().take(600).collect::<String>())) }
                })
                .collect();
              excerpt = recent.join("\n\n");
            }
          }
        }
        let best_id = {
          let st = self.inner.lock().await;
          self.pick_best_quota_locked(&st, st.active_account_id.as_deref())
        }
        .ok_or("暂无其他可用账号可接力续聊")?;
        let handoff = format!(
          "请承接以下上文继续帮我处理（这是刚从另一个 Muse 账号交接过来的对话上下文）：\n\n{excerpt}\n\n请简要确认已理解上下文，然后等待我的下一步指令。"
        );
        if let Ok(mut cb) = arboard::Clipboard::new() {
          let _ = cb.set_text(handoff.clone());
        }
        {
          let mut st = self.inner.lock().await;
          st.active_account_id = Some(best_id.clone());
          st.store.last_active_account_id = Some(best_id.clone());
          st.active_section = "accounts".into();
          st.notice = Some("已切换至最充裕账号并填入交接上下文".into());
        }
        let lbl = self.ensure_account_view(app, &best_id, true).await?;
        tokio::time::sleep(Duration::from_millis(600)).await;
        if let Some(wv) = app.get_webview(&lbl) {
          let _ = wv.eval(&muse_scripts::build_inject_composer_js(&handoff, false));
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "upsertQuickPrompt" => {
        let id = arg0.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
        let label = arg0.get("label").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let content = arg0.get("content").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if label.is_empty() || content.is_empty() {
          return Err("标题和内容不能为空".into());
        }
        {
          let mut st = self.inner.lock().await;
          if let Some(eid) = id {
            if let Some(p) = st.store.quick_prompts.iter_mut().find(|x| x.id == eid) {
              p.label = label;
              p.content = content;
            }
          } else {
            st.store.quick_prompts.push(QuickPromptRecord {
              id: uuid::Uuid::new_v4().to_string(),
              label,
              content,
            });
          }
          st.notice = Some("已保存常用指令".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteQuickPrompt" => {
        let id = arg0.as_str().ok_or("缺少指令 ID")?;
        {
          let mut st = self.inner.lock().await;
          st.store.quick_prompts.retain(|p| p.id != id);
          st.notice = Some("已删除常用指令".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openMetaAccountCenter" => {
        let id = arg0.as_str().ok_or("缺少账号 ID")?.to_string();
        {
          let mut st = self.inner.lock().await;
          if let Some(a) = st.store.accounts.iter_mut().find(|a| a.id == id) {
            a.email_locked = false;
          }
          st.active_account_id = Some(id.clone());
          st.active_section = "accounts".into();
          st.notice = Some("已打开 Meta 账户中心（将自动同步真实登录邮箱）".into());
        }
        let lbl = self.ensure_account_view(app, &id, true).await?;
        if let Some(wv) = app.get_webview(&lbl) {
          let _ = wv.eval("location.href = 'https://accountscenter.meta.com/';");
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openMuseSpaces" => {
        let id = arg0.as_str().ok_or("缺少账号 ID")?.to_string();
        {
          let mut st = self.inner.lock().await;
          st.active_account_id = Some(id.clone());
          st.active_section = "accounts".into();
        }
        let lbl = self.ensure_account_view(app, &id, true).await?;
        if let Some(wv) = app.get_webview(&lbl) {
          let _ = wv.eval("location.href = 'https://muse.ai/spaces';");
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openChromeProfile" => {
        let id = arg0
          .as_str()
          .or_else(|| arg0.get("accountId").and_then(|v| v.as_str()))
          .map(str::trim)
          .filter(|s| !s.is_empty())
          .ok_or("缺少账号 ID")?
          .to_string();
        let raw_profile = {
          let st = self.inner.lock().await;
          let acc = st.store.accounts.iter().find(|a| a.id == id).ok_or("账号不存在")?;
          acc.chrome_profile.clone()
        };
        let Some(raw) = raw_profile.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
          return Err("该账号尚未设置 Chrome Profile，请先在账号设置里填写（如 Default 或 Profile 1）".into());
        };
        let profile = validate_chrome_profile(raw)?;
        let chrome_exe = find_chrome_executable()?;
        std::process::Command::new(&chrome_exe)
          .arg(format!("--profile-directory={profile}"))
          .arg("https://muse.ai")
          .spawn()
          .map_err(|e| format!("启动 Chrome 失败：{e}"))?;
        Ok(json!({ "ok": true, "profile": profile }))
      }

      "openExternalUrl" => {
        // Detached so the call returns at once; surface failure instead
        // of silently reporting success (Space links appeared dead).
        let ok = arg0.as_str()
          .filter(|s| (s.starts_with("https://") || s.starts_with("http://")) && s.len() <= 2048)
          .map(|u| open::that_detached(u).is_ok())
          .unwrap_or(false);
        Ok(Value::Bool(ok))
      }

      "revealDownload" => {
        let p = arg0.as_str().unwrap_or("").trim();
        if !p.is_empty() && PathBuf::from(p).exists() {
          #[cfg(windows)]
          {
            let _ = std::process::Command::new("explorer")
              .arg(format!("/select,{p}"))
              .spawn();
          }
          #[cfg(not(windows))]
          {
            let _ = open::that(PathBuf::from(p).parent().unwrap_or(std::path::Path::new(".")));
          }
        } else {
          let dl = dirs::download_dir().unwrap_or_else(|| PathBuf::from("."));
          let _ = open::that(dl);
        }
        Ok(Value::Bool(true))
      }

      "cancelDownload" => {
        let id = arg0.as_str().unwrap_or("");
        {
          let mut st = self.inner.lock().await;
          if let Some(d) = st.downloads.iter_mut().find(|x| x.id == id) {
            d.status = "canceled".into();
            d.updated_at_ms = now_ms();
          }
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "clearFinishedDownloads" => {
        {
          let mut st = self.inner.lock().await;
          st.downloads.retain(|d| d.status == "downloading");
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "injectTextToActiveMuse" => {
        let text = arg0.as_str().unwrap_or("");
        let auto_sub = arg1.as_bool().unwrap_or(false);
        let Some(wv) = self.active_muse_webview(app).await else {
          return Ok(json!({ "ok": false, "error": "当前未选中 Muse 账号" }));
        };
        let js = muse_scripts::build_inject_composer_js(text, auto_sub);
        let res = Self::eval_json(&wv, &js)
          .await
          .unwrap_or_else(|| json!({ "ok": false, "error": "注入失败" }));
        Ok(res)
      }

      "readActiveMuseLatestReply" => {
        let active_id = { self.inner.lock().await.active_account_id.clone() };
        let Some(wv) = self.active_muse_webview(app).await else {
          return Ok(json!({ "ok": false, "text": "", "error": "当前未选中 Muse 账号" }));
        };
        let val = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or(Value::Null);
        let msgs = val.get("messages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let latest = msgs
          .iter()
          .rev()
          .find(|m| m.get("role").and_then(|v| v.as_str()) == Some("assistant"))
          .or_else(|| msgs.last());
        let text = latest
          .and_then(|m| m.get("content").and_then(|v| v.as_str()))
          .unwrap_or("")
          .trim()
          .to_string();
        Ok(json!({ "ok": !text.is_empty(), "text": text, "accountId": active_id }))
      }

      "exportActiveConversation" => {
        let Some(wv) = self.active_muse_webview(app).await else {
          return Err("请先打开一个 Muse 账号会话".into());
        };
        let val = Self::eval_json(&wv, muse_scripts::EXPORT_CONVERSATION_JS)
          .await
          .unwrap_or(Value::Null);
        let msgs = val.get("messages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        if msgs.is_empty() {
          return Err("当前页面未检测到可导出的对话消息".into());
        }
        let mut md = format!("# Muse 对话导出\n\n");
        for m in &msgs {
          let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("消息");
          let txt = m.get("text").and_then(|v| v.as_str()).unwrap_or("");
          md.push_str(&format!("## {role}\n\n{txt}\n\n"));
        }
        if let Some(save_path) = rfd::FileDialog::new()
          .set_file_name("muse-conversation.md")
          .add_filter("Markdown", &["md"])
          .save_file()
        {
          fs::write(&save_path, md).map_err(|e| format!("保存失败：{e}"))?;
          {
            let mut st = self.inner.lock().await;
            st.notice = Some(format!("已导出 {} 条对话", msgs.len()));
          }
          self.emit_snapshot(app).await;
          return Ok(json!({ "savedPath": save_path.to_string_lossy(), "messageCount": msgs.len() }));
        }
        Ok(json!({ "savedPath": Value::Null, "messageCount": msgs.len() }))
      }

      // ---- Group Chat ----
      "selectGroupChat" => {
        let gid = arg0.as_str().map(String::from);
        {
          let mut st = self.inner.lock().await;
          st.active_group_id = gid;
          st.active_section = "groups".into();
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "createGroupChat" => {
        let name = arg0.as_str().unwrap_or("").trim().to_string();
        let members: Vec<MemberKey> = serde_json::from_value(arg1).unwrap_or_default();
        if name.is_empty() || members.is_empty() {
          return Err("群聊名称和成员不能为空".into());
        }
        {
          let mut st = self.inner.lock().await;
          let gid = uuid::Uuid::new_v4().to_string();
          st.store.group_chats.insert(
            0,
            GroupChatRecord {
              id: gid.clone(),
              name,
              members,
              created_at_ms: now_ms(),
              messages: vec![],
              shared_context: String::new(),
              shared_skills: vec![],
              member_roles: vec![],
              workflow_mode: "parallel".into(),
              max_relay_hops: 2,
              thread_bindings: HashMap::new(),
            },
          );
          st.active_group_id = Some(gid);
          st.active_section = "groups".into();
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateGroupChat" => {
        let gid = arg0.as_str().ok_or("缺少群聊 ID")?;
        let name = arg1.as_str().unwrap_or("").trim().to_string();
        let members: Vec<MemberKey> = serde_json::from_value(arg2).unwrap_or_default();
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("群聊不存在")?;
          if !name.is_empty() { g.name = name; }
          if !members.is_empty() { g.members = members; }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteGroupChat" => {
        let gid = arg0.as_str().ok_or("缺少群聊 ID")?;
        {
          let mut st = self.inner.lock().await;
          st.store.group_chats.retain(|g| g.id != gid);
          if st.active_group_id.as_deref() == Some(gid) {
            st.active_group_id = st.store.group_chats.first().map(|g| g.id.clone());
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateGroupKnowledge" => {
        let gid = arg0.get("groupId").and_then(|v| v.as_str()).ok_or("缺少 groupId")?;
        let ctx = arg0.get("sharedContext").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let skills: Vec<GroupSharedSkill> = serde_json::from_value(arg0.get("sharedSkills").cloned().unwrap_or(json!([]))).unwrap_or_default();
        let roles: Vec<GroupMemberRole> = serde_json::from_value(arg0.get("memberRoles").cloned().unwrap_or(json!([]))).unwrap_or_default();
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("群聊不存在")?;
          g.shared_context = ctx;
          g.shared_skills = skills;
          g.member_roles = roles;
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "appendGroupSharedContext" => {
        let gid = arg0.as_str().ok_or("缺少群聊 ID")?;
        let snippet = arg1.as_str().unwrap_or("").trim();
        if !snippet.is_empty() {
          let mut st = self.inner.lock().await;
          if let Some(g) = st.store.group_chats.iter_mut().find(|x| x.id == gid) {
            if !g.shared_context.trim().is_empty() {
              g.shared_context.push_str("\n\n");
            }
            g.shared_context.push_str(snippet);
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "pinLatestRoundConclusion" => {
        let gid = arg0.as_str().ok_or("缺少群聊 ID")?;
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("群聊不存在")?;
          let summary = summarize_latest_round(g).ok_or("当前没有可沉淀的完整回复")?;
          if !g.shared_context.trim().is_empty() {
            g.shared_context.push_str("\n\n");
          }
          g.shared_context.push_str(&summary);
          st.notice = Some("已将本轮结论沉淀至群聊共享上下文".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateGroupWorkflow" => {
        let gid = arg0.as_str().ok_or("缺少群聊 ID")?;
        let mode = arg1.as_str().unwrap_or("parallel").to_string();
        let hops = arg2.as_i64().unwrap_or(2).clamp(1, 5) as i32;
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("群聊不存在")?;
          g.workflow_mode = mode;
          g.max_relay_hops = hops;
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "startGroupNewTopic" => {
        let gid = arg0.as_str().ok_or("缺少群聊 ID")?;
        let keep_ctx = arg1.as_bool().unwrap_or(true);
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("群聊不存在")?;
          g.messages.clear();
          g.thread_bindings.clear();
          if !keep_ctx {
            g.shared_context.clear();
          }
          st.group_context_synced.retain(|k, _| !k.starts_with(&format!("{gid}|")));
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "sendGroupMessage" => {
        let gid = arg0.get("groupId").and_then(|v| v.as_str()).ok_or("缺少 groupId")?.to_string();
        let content = arg0.get("content").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let targets: Option<Vec<MemberKey>> = arg0.get("targetMembers").and_then(|v| serde_json::from_value(v.clone()).ok());
        let auto_ch: Option<Vec<String>> = arg0.get("autoChannels").and_then(|v| serde_json::from_value(v.clone()).ok());
        let request_id = uuid::Uuid::parse_str(arg0["requestId"].as_str().unwrap_or_default())
          .map_err(|_| "缺少投递 ID")?.to_string();
        let snap = self.send_group_message(app, gid, content, targets, auto_ch, request_id).await?;
        Ok(serde_json::to_value(snap).unwrap())
      }

      "retryGroupMessage" => {
        let gid = arg0.as_str().ok_or("缺少 groupId")?.to_string();
        let mid = arg1.as_str().ok_or("缺少 messageId")?.to_string();
        let snap = self.retry_group_message(app, gid, mid).await?;
        Ok(serde_json::to_value(snap).unwrap())
      }

      // ---- External Agents ----
      "upsertExternalAgent" => {
        let id = arg0.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
        let kind = arg0.get("kind").and_then(|v| v.as_str()).unwrap_or("openai_api").to_string();
        let name = arg0.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if name.is_empty() { return Err("名称不能为空".into()); }
        if kind == "openai_api" {
          if let Some(base) = arg0["baseUrl"].as_str().filter(|s| !s.is_empty()) {
            crate::vault::validate_endpoint(base)?;
          }
        }
        let replace = arg0["replaceKey"] == true && kind == "openai_api";
        let mut rec = ExternalAgentRecord {
          id: id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
          kind,
          name,
          created_at_ms: now_ms(),
          base_url: arg0.get("baseUrl").and_then(|v| v.as_str()).map(String::from),
          api_key: if replace { Some(crate::vault::prompt("Muse Space API Key")?) } else { None },
          model: arg0.get("model").and_then(|v| v.as_str()).map(String::from),
          command: arg0.get("command").and_then(|v| v.as_str()).map(String::from),
          args: arg0.get("args").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default(),
          workdir: arg0.get("workdir").and_then(|v| v.as_str()).map(String::from),
        };
        {
          let mut st = self.inner.lock().await;
          let before = st.store.external_agents.clone();
          if let Some(idx) = before.iter().position(|e| e.id == rec.id) {
            if !replace && before[idx].kind == rec.kind && before[idx].base_url == rec.base_url {
              rec.api_key = before[idx].api_key.clone();
            }
            st.store.external_agents[idx] = rec;
          } else {
            st.store.external_agents.insert(0, rec);
          }
          if let Err(e) = st.save() {
            st.store.external_agents = before;
            return Err(e);
          }
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "deleteExternalAgent" => {
        let id = arg0.as_str().ok_or("缺少外部成员 ID")?.to_string();
        {
          let mut st = self.inner.lock().await;
          st.store.external_agents.retain(|e| e.id != id);
          for g in &mut st.store.group_chats {
            g.members.retain(|m| m.id != id);
          }
          if st.active_external_web_id.as_deref() == Some(id.as_str()) {
            st.active_external_web_id = None;
          }
          if let Some(label) = st.external_web_labels.remove(&id) {
            if let Some(wv) = app.get_webview(&label) {
              let _ = wv.close();
            }
          }
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      // ---- Skills & Plugins ----
      "upsertSkill" => {
        let id = arg0.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
        let name = arg0.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if name.is_empty() { return Err("Skill 名称不能为空".into()); }
        let raw_slug = arg0.get("slug").and_then(|v| v.as_str()).unwrap_or("").trim();
        let slug = if raw_slug.is_empty() { slugify_skill_name(&name) } else { slugify_skill_name(raw_slug) };
        let rec = SkillRecord {
          id: id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
          name,
          slug,
          description: arg0.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string(),
          category: arg0.get("category").and_then(|v| v.as_str()).unwrap_or("自定义").to_string(),
          content: arg0.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string(),
          enabled: arg0.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
          scope: arg0.get("scope").and_then(|v| v.as_str()).unwrap_or("global").to_string(),
          source_path: None,
          plugin_id: None,
          updated_at_ms: now_ms(),
        };
        {
          let mut st = self.inner.lock().await;
          if let Some(idx) = st.store.skills.iter().position(|s| s.id == rec.id) {
            st.store.skills[idx] = rec;
          } else {
            st.store.skills.insert(0, rec);
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "toggleSkill" => {
        let id = arg0.as_str().ok_or("缺少 Skill ID")?;
        let en = arg1.as_bool().unwrap_or(true);
        {
          let mut st = self.inner.lock().await;
          if let Some(s) = st.store.skills.iter_mut().find(|x| x.id == id) {
            s.enabled = en;
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteSkill" => {
        let id = arg0.as_str().ok_or("缺少 Skill ID")?;
        {
          let mut st = self.inner.lock().await;
          st.store.skills.retain(|s| s.id != id);
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "importSkillMarkdownFiles" => {
        let mut imported = 0usize;
        if let Some(files) = rfd::FileDialog::new()
          .add_filter("Markdown", &["md", "markdown"])
          .pick_files()
        {
          let mut st = self.inner.lock().await;
          for f in files {
            if let Ok(raw) = fs::read_to_string(&f) {
              let fb = f.file_stem().and_then(|s| s.to_str()).unwrap_or("skill");
              let rec = parse_skill_markdown(&raw, fb, Some(f.to_string_lossy().to_string()));
              if let Some(idx) = st.store.skills.iter().position(|s| s.slug == rec.slug) {
                st.store.skills[idx] = rec;
              } else {
                st.store.skills.insert(0, rec);
              }
              imported += 1;
            }
          }
          st.notice = Some(format!("已导入 {imported} 个 SKILL.md"));
        }
        self.sync_plugins_to_all(app).await;
        let snap = self.persist_and_emit(app).await;
        Ok(json!({ "snapshot": snap, "imported": imported }))
      }

      "scanLocalSkillsFolder" => {
        let target_dir = arg0
          .as_str()
          .filter(|s| !s.is_empty())
          .map(PathBuf::from)
          .or_else(|| rfd::FileDialog::new().pick_folder());
        let Some(dir) = target_dir else {
          let snap = self.emit_snapshot(app).await;
          return Ok(json!({ "snapshot": snap, "imported": 0, "dirPath": Value::Null }));
        };
        let found = scan_local_skills_directory(&dir);
        let count = found.len();
        {
          let mut st = self.inner.lock().await;
          for rec in found {
            if let Some(idx) = st.store.skills.iter().position(|s| s.slug == rec.slug) {
              st.store.skills[idx] = rec;
            } else {
              st.store.skills.insert(0, rec);
            }
          }
          st.store.settings.skills_watch_dir = dir.to_string_lossy().to_string();
          st.notice = Some(format!("已从目录扫描导入 {count} 个 Skill"));
        }
        self.sync_plugins_to_all(app).await;
        let snap = self.persist_and_emit(app).await;
        Ok(json!({ "snapshot": snap, "imported": count, "dirPath": dir.to_string_lossy() }))
      }

      "exportSkillMarkdown" => {
        let id = arg0.as_str().ok_or("缺少 Skill ID")?;
        let sk = self
          .inner
          .lock()
          .await
          .store
          .skills
          .iter()
          .find(|s| s.id == id)
          .cloned()
          .ok_or("技能不存在")?;
        if let Some(path) = rfd::FileDialog::new()
          .set_file_name(&format!("{}-SKILL.md", sk.slug))
          .save_file()
        {
          fs::write(&path, serialize_skill_markdown(&sk)).map_err(|e| e.to_string())?;
          return Ok(json!({ "savedPath": path.to_string_lossy() }));
        }
        Ok(json!({ "savedPath": Value::Null }))
      }

      "attachSkillToGroup" => {
        let sid = arg0.as_str().ok_or("缺少 skillId")?;
        let gid = arg1.as_str().ok_or("缺少 groupId")?;
        {
          let mut st = self.inner.lock().await;
          let sk = st.store.skills.iter().find(|s| s.id == sid).cloned().ok_or("技能不存在")?;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("群聊不存在")?;
          if let Some(existing) = g.shared_skills.iter_mut().find(|x| x.name == sk.name) {
            existing.content = sk.content;
            existing.enabled = true;
          } else {
            g.shared_skills.push(GroupSharedSkill {
              id: uuid::Uuid::new_v4().to_string(),
              name: sk.name.clone(),
              description: sk.description,
              content: sk.content,
              enabled: true,
              global_skill_id: Some(sk.id),
            });
          }
          st.notice = Some(format!("已将「{}」挂载到群聊", sk.name));
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "togglePlugin" => {
        let pid = arg0.as_str().ok_or("缺少 pluginId")?;
        let en = arg1.as_bool().unwrap_or(true);
        {
          let mut st = self.inner.lock().await;
          let pl = st.store.plugins.iter_mut().find(|p| p.id == pid).ok_or("插件不存在")?;
          pl.enabled = en;
          if pid == "builtin-auto-approve" {
            st.store.settings.auto_approve = en;
          }
          for sk in &mut st.store.skills {
            if sk.plugin_id.as_deref() == Some(pid) {
              sk.enabled = en;
            }
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updatePluginConfig" => {
        let pid = arg0.as_str().ok_or("缺少 pluginId")?;
        {
          let mut st = self.inner.lock().await;
          let pl = st.store.plugins.iter_mut().find(|p| p.id == pid).ok_or("插件不存在")?;
          if let Some(obj) = arg1.as_object() {
            for (k, v) in obj {
              pl.config.insert(k.clone(), v.clone());
            }
          }
          if let Some(css) = arg2.as_str() {
            pl.custom_css = Some(css.to_string());
          }
          if pid == "builtin-quota-keepalive" {
            if let Some(iv) = pl.config.get("intervalMins").and_then(|v| v.as_i64()) {
              st.store.settings.silent_sync_interval_mins = iv.clamp(0, 120) as i32;
            }
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "installCustomPlugin" => {
        let raw = arg0.as_str().unwrap_or("");
        let pl = validate_custom_plugin_manifest(raw)?;
        {
          let mut st = self.inner.lock().await;
          if let Some(idx) = st.store.plugins.iter().position(|p| p.id == pl.id) {
            st.store.plugins[idx] = pl.clone();
          } else {
            st.store.plugins.push(pl.clone());
          }
          if let Some(bundled) = &pl.bundled_skills {
            st.store.skills.retain(|s| s.plugin_id.as_deref() != Some(pl.id.as_str()));
            for bs in bundled {
              st.store.skills.insert(
                0,
                SkillRecord {
                  id: uuid::Uuid::new_v4().to_string(),
                  name: bs.name.clone(),
                  slug: bs.slug.clone().unwrap_or_else(|| slugify_skill_name(&bs.name)),
                  description: bs.description.clone(),
                  category: bs.category.clone().unwrap_or_else(|| pl.name.clone()),
                  content: bs.content.clone(),
                  enabled: pl.enabled,
                  scope: "global".into(),
                  source_path: None,
                  plugin_id: Some(pl.id.clone()),
                  updated_at_ms: now_ms(),
                },
              );
            }
          }
          st.notice = Some(format!("已安装插件「{}」", pl.name));
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "importPluginJsonFile" => {
        if let Some(path) = rfd::FileDialog::new().add_filter("JSON", &["json"]).pick_file() {
          let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
          let pl = validate_custom_plugin_manifest(&raw)?;
          let snap = Box::pin(self.dispatch(app, "installCustomPlugin", vec![Value::String(raw)])).await?;
          return Ok(json!({ "snapshot": snap, "pluginName": pl.name }));
        }
        let snap = self.emit_snapshot(app).await;
        Ok(json!({ "snapshot": snap, "pluginName": Value::Null }))
      }

      "exportPluginJson" => {
        let pid = arg0.as_str().ok_or("缺少 pluginId")?;
        let pl = self.inner.lock().await.store.plugins.iter().find(|p| p.id == pid).cloned().ok_or("插件不存在")?;
        if !pl.config.is_empty() || pl.webhooks.as_ref().is_some_and(|w| !w.is_empty()) {
          return Err("含配置或 Webhook 的插件请使用加密备份".into());
        }
        if let Some(path) = rfd::FileDialog::new().set_file_name(&format!("{}.muse-plugin.json", pl.id)).save_file() {
          fs::write(&path, serde_json::to_string_pretty(&pl).unwrap()).map_err(|e| e.to_string())?;
          return Ok(json!({ "savedPath": path.to_string_lossy() }));
        }
        Ok(json!({ "savedPath": Value::Null }))
      }

      "deletePlugin" => {
        let pid = arg0.as_str().ok_or("缺少 pluginId")?;
        {
          let mut st = self.inner.lock().await;
          let idx = st.store.plugins.iter().position(|p| p.id == pid).ok_or("插件不存在")?;
          if st.store.plugins[idx].builtin {
            return Err("内置插件不支持删除".into());
          }
          st.store.plugins.remove(idx);
          st.store.skills.retain(|s| s.plugin_id.as_deref() != Some(pid));
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "runPluginWebhook" => {
        let pid = arg0.as_str().ok_or("缺少 pluginId")?;
        let wid = arg1.as_str().ok_or("缺少 webhookId")?;
        let input = arg2.as_str().unwrap_or("");
        let (action, acc_name) = {
          let st = self.inner.lock().await;
          let pl = st.store.plugins.iter().find(|p| p.id == pid && p.enabled).ok_or("插件未启用")?;
          let act = pl
            .webhooks
            .as_ref()
            .and_then(|w| w.iter().find(|x| x.id == wid))
            .cloned()
            .ok_or("Webhook 不存在")?;
          let acc = st
            .store
            .accounts
            .iter()
            .find(|a| Some(a.id.as_str()) == st.active_account_id.as_deref())
            .map(|a| a.alias.clone())
            .unwrap_or_default();
          (act, acc)
        };
        let out = execute_plugin_webhook(&action, input, &acc_name, "https://muse.ai/").await?;
        if action.insert_mode.as_deref() == Some("copy") {
          if let Ok(mut cb) = arboard::Clipboard::new() {
            let _ = cb.set_text(out.clone());
          }
        }
        Ok(json!({ "output": out }))
      }

      // ---- Settings & Adapters ----
      "saveSiteAdapterOverrides" => {
        let raw = arg0.as_str().unwrap_or("").trim();
        let arr: Vec<SiteAdapterConfig> = if raw.is_empty() {
          vec![]
        } else {
          serde_json::from_str(raw).map_err(|_| "站点适配 JSON 格式无效".to_string())?
        };
        {
          let mut st = self.inner.lock().await;
          st.store.site_adapter_overrides = arr;
          st.notice = Some("已更新站点适配规则".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "resetSiteAdapterOverrides" => {
        {
          let mut st = self.inner.lock().await;
          st.store.site_adapter_overrides.clear();
          st.notice = Some("已恢复默认 Muse 站点适配规则".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateSettings" => {
        {
          let mut st = self.inner.lock().await;
          if let Some(t) = arg0.get("theme").and_then(|v| v.as_str()) {
            st.store.settings.theme = t.into();
          }
          if let Some(m) = arg0.get("minimizeToTray").and_then(|v| v.as_bool()) {
            st.store.settings.minimize_to_tray = m;
          }
          if let Some(a) = arg0.get("autoApprove").and_then(|v| v.as_bool()) {
            st.store.settings.auto_approve = a;
            if let Some(p) = st.store.plugins.iter_mut().find(|p| p.id == "builtin-auto-approve") {
              p.enabled = a;
            }
          }
          if let Some(lim) = arg0.get("sameProxyWarmLimit").and_then(|v| v.as_i64()) {
            let c = lim.clamp(1, MAX_WARM_VIEWS as i64) as i32;
            st.store.settings.same_proxy_warm_limit = c;
            st.store.settings.isolate_same_proxy_keep_alive = c <= 1;
          } else if let Some(iso) = arg0.get("isolateSameProxyKeepAlive").and_then(|v| v.as_bool()) {
            st.store.settings.isolate_same_proxy_keep_alive = iso;
            st.store.settings.same_proxy_warm_limit = if iso { 1 } else { st.store.settings.same_proxy_warm_limit.max(2) };
          }
          if let Some(pbg) = arg0.get("pauseBackgroundConnections").and_then(|v| v.as_bool()) {
            st.store.settings.pause_background_connections = pbg;
          }
          if let Some(dn) = arg0.get("desktopNotifications").and_then(|v| v.as_bool()) {
            st.store.settings.desktop_notifications = dn;
          }
          if let Some(iv) = arg0.get("silentSyncIntervalMins").and_then(|v| v.as_i64()) {
            st.store.settings.silent_sync_interval_mins = iv.clamp(0, 120) as i32;
          }
          if let Some(acu) = arg0.get("autoCheckUpdates").and_then(|v| v.as_bool()) {
            st.store.settings.auto_check_updates = acu;
          }
          if let Some(dir) = arg0.get("capabilitySourceDir").and_then(|v| v.as_str()) {
            st.store.settings.capability_source_dir = dir.trim().to_string();
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "checkForUpdates" => {
        let silent = arg0.as_bool().unwrap_or(false);
        Ok(serde_json::to_value(self.perform_update_check(app, silent).await).unwrap())
      }

      "installUpdate" => {
        let (dl_url, sha256_url, asset_name, exp_size) = {
          let mut st = self.inner.lock().await;
          let url = st
            .update_state
            .download_url
            .clone()
            .filter(|u| !u.is_empty())
            .ok_or("当前 Release 暂未包含 Windows 安装包，请点「前往 GitHub」手动下载")?;
          let sha = st.update_state.sha256_url.clone();
          let name = st.update_state.asset_name.clone();
          let sz = st.update_state.asset_size;
          st.update_state.status = "downloading".into();
          st.update_state.progress = 0.05;
          st.update_state.message = Some("正在下载 Windows 安装包…".into());
          (url, sha, name, sz)
        };
        self.emit_snapshot(app).await;
        let mgr_prog = Arc::clone(self);
        let app_prog = app.clone();
        let res = download_and_launch_windows_installer(
          &dl_url,
          sha256_url.as_deref(),
          asset_name.as_deref(),
          exp_size,
          move |prog, msg| {
          let m = Arc::clone(&mgr_prog);
          let a = app_prog.clone();
          tauri::async_runtime::spawn(async move {
            {
              let mut st = m.inner.lock().await;
              st.update_state.status = if prog >= 1.0 { "installing".into() } else { "downloading".into() };
              st.update_state.progress = prog;
              st.update_state.message = Some(msg);
            }
            m.emit_snapshot(&a).await;
          });
          },
        )
        .await;
        match res {
          Ok(_) => {
            let snap = self.emit_snapshot(app).await;
            let app_exit = app.clone();
            tauri::async_runtime::spawn(async move {
              tokio::time::sleep(Duration::from_millis(800)).await;
              app_exit.exit(0);
            });
            Ok(serde_json::to_value(snap).unwrap())
          }
          Err(e) => {
            {
              let mut st = self.inner.lock().await;
              st.update_state.status = "error".into();
              st.update_state.message = Some(e.clone());
            }
            self.emit_snapshot(app).await;
            Err(e)
          }
        }
      }

      // ---- Backup & WebDAV ----
      "exportEncryptedBackup" => {
        let pass = arg0.as_str().unwrap_or("");
        let payload = self.build_backup_payload().await;
        let env = encrypt_backup_payload(&payload, pass)?;
        if let Some(path) = rfd::FileDialog::new()
          .set_file_name("muse-switcher-backup.musebackup")
          .save_file()
        {
          fs::write(&path, serde_json::to_string_pretty(&env).unwrap()).map_err(|e| e.to_string())?;
          {
            let mut st = self.inner.lock().await;
            st.notice = Some(format!("已加密导出 {} 个账号", env.summary.account_count));
          }
          self.emit_snapshot(app).await;
          return Ok(json!({
            "savedPath": path.to_string_lossy(),
            "accountCount": env.summary.account_count,
            "cookieAccountCount": env.summary.cookie_account_count
          }));
        }
        Ok(json!({ "savedPath": Value::Null, "accountCount": env.summary.account_count, "cookieAccountCount": env.summary.cookie_account_count }))
      }

      "importEncryptedBackup" => {
        let pass = arg0.as_str().unwrap_or("");
        if let Some(path) = rfd::FileDialog::new().pick_file() {
          let raw = fs::read(&path).map_err(|e| e.to_string())?;
          let payload = decrypt_backup_envelope(&raw, pass)?;
          let summary = self.merge_backup_payload(app, payload).await;
          let snap = self.persist_and_emit(app).await;
          return Ok(json!({ "snapshot": snap, "summary": summary }));
        }
        let snap = self.emit_snapshot(app).await;
        Ok(json!({ "snapshot": snap, "summary": Value::Null }))
      }

      "importLegacyChromeExport" => {
        if let Some(path) = rfd::FileDialog::new().add_filter("JSON", &["json"]).pick_file() {
          let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
          let accounts = parse_legacy_chrome_export(&raw)?;
          let count = accounts.len();
          {
            let mut st = self.inner.lock().await;
            for item in accounts {
              let (exp, sess) = summarize_cookie_expiry(&item.cookies);
              st.store.accounts.push(MuseAccountRecord {
                id: uuid::Uuid::new_v4().to_string(),
                alias: item.alias,
                email: extract_email_hint_from_cookies(&item.cookies),
                display_name: None,
                note: item.note,
                created_at_ms: item.saved_at,
                auto_alias: false,
                proxy_url: None,
                chrome_profile: None,
                timezone: None,
                avatar_url: None,
                quota_text: None,
                quota_percent: None,
                quota_detail: None,
                auth_state: if item.cookies.is_empty() { "unknown".into() } else { "authenticated".into() },
                cookie_expires_at_ms: exp,
                cookie_session_only: sess,
                last_synced_at_ms: None,
                pinned: false,
                tags: vec![],
                email_locked: false,
                color: None,
                url: Some("https://muse.ai".into()),
              });
            }
            if st.active_account_id.is_none() {
              st.active_account_id = st.store.accounts.first().map(|a| a.id.clone());
            }
            st.notice = Some(format!("已导入 {count} 个旧版账号"));
          }
          let snap = self.persist_and_emit(app).await;
          return Ok(json!({ "snapshot": snap, "imported": count }));
        }
        let snap = self.emit_snapshot(app).await;
        Ok(json!({ "snapshot": snap, "imported": 0 }))
      }

      "testWebDav" => {
        let cfg = self.save_webdav(arg0).await?;
        Ok(serde_json::to_value(test_webdav_connection(&cfg).await?).unwrap())
      }

      "pushWebDav" => {
        let cfg = self.save_webdav(arg0).await?;
        let pass = arg1.as_str().unwrap_or("");
        let payload = self.build_backup_payload().await;
        let res = push_encrypted_webdav(&cfg, &payload, pass).await?;
        {
          let mut st = self.inner.lock().await;
          st.notice = Some(format!("已加密上传 {} 个账号至 WebDAV", res.account_count));
        }
        self.emit_snapshot(app).await;
        Ok(serde_json::to_value(res).unwrap())
      }

      "pullWebDav" => {
        let cfg = self.save_webdav(arg0).await?;
        let pass = arg1.as_str().unwrap_or("");
        let payload = pull_encrypted_webdav(&cfg, pass).await?;
        let summary = self.merge_backup_payload(app, payload).await;
        let snap = self.persist_and_emit(app).await;
        Ok(json!({ "snapshot": snap, "summary": summary }))
      }

      _ => Err(format!("未知方法: {method}")),
    }
  }

  async fn active_muse_webview(&self, app: &AppHandle) -> Option<tauri::Webview> {
    let label = {
      let st = self.inner.lock().await;
      let id = st.active_account_id.as_ref()?;
      st.warm_pool.get(id)?.webview_label.clone()
    };
    app.get_webview(&label)
  }

  async fn inject_cookies_via_js(&self, app: &AppHandle, account_id: &str, cookies: &[CookieSpec]) {
    let label = {
      let st = self.inner.lock().await;
      match st.warm_pool.get(account_id) {
        Some(e) => e.webview_label.clone(),
        None => return,
      }
    };
    if let Some(wv) = app.get_webview(&label) {
      let mut stmts = String::new();
      for c in cookies {
        if !c.http_only && is_muse_allowed_cookie_domain(&c.domain) {
          let line = format!("{}={}; path={}; secure", c.name, c.value, c.path);
          if let Ok(js_str) = serde_json::to_string(&line) {
            stmts.push_str(&format!("try{{document.cookie={js_str};}}catch(_){{}}"));
          }
        }
      }
      if !stmts.is_empty() {
        let _ = wv.eval(&format!("(() => {{{stmts}}})();"));
      }
    }
  }

  fn pick_best_quota_locked(&self, st: &InnerState, excluding: Option<&str>) -> Option<String> {
    let mut cands: Vec<(MuseAccountRecord, AccountQuotaEval)> = st
      .store
      .accounts
      .iter()
      .filter(|a| {
        Some(a.id.as_str()) != excluding
          && a.auth_state != "logged_out"
          && !st.account_errors.contains_key(&a.id)
      })
      .map(|a| (a.clone(), evaluate_account_quota(a)))
      .collect();
    cands.sort_by_key(|(_, e)| (e.tier, e.effective_used_percent));
    cands.first().map(|(a, _)| a.id.clone())
  }

  async fn save_webdav(&self, input: Value) -> Result<WebDavConfig, String> {
    let replace = input["replacePassword"] == true;
    let mut cfg: WebDavConfig = serde_json::from_value(input).map_err(|_| "WebDAV 配置无效")?;
    crate::vault::validate_endpoint(&cfg.url)?;
    cfg.password = if replace { crate::vault::prompt("Muse Space WebDAV")? } else { String::new() };
    let mut st = self.inner.lock().await;
    let old = st.store.settings.webdav.clone();
    if !replace && old.url == cfg.url && old.username == cfg.username { cfg.password = old.password.clone(); }
    st.store.settings.webdav = cfg.clone();
    if let Err(e) = st.save() {
      st.store.settings.webdav = old;
      return Err(e);
    }
    Ok(cfg)
  }

  async fn build_backup_payload(&self) -> BackupPayload {
    let st = self.inner.lock().await;
    BackupPayload {
      version: 1,
      exported_at_ms: now_ms(),
      accounts: st.store.accounts.clone(),
      account_cookies: HashMap::new(),
      group_chats: st.store.group_chats.clone(),
      external_agents: st.store.external_agents.clone(),
      skills: st.store.skills.clone(),
      plugins: st.store.plugins.clone(),
      site_adapter_overrides: st.store.site_adapter_overrides.clone(),
    }
  }

  async fn merge_backup_payload(&self, app: &AppHandle, payload: BackupPayload) -> SyncImportSummary {
    let mut s = SyncImportSummary {
      added_accounts: 0,
      updated_accounts: 0,
      imported_cookie_accounts: 0,
      merged_groups: 0,
      merged_external_agents: 0,
      merged_skills: 0,
      merged_plugins: 0,
    };
    {
      let mut st = self.inner.lock().await;
      for acc in payload.accounts {
        if let Some(ex) = st.store.accounts.iter_mut().find(|a| a.id == acc.id) {
          if ex.email.is_none() { ex.email = acc.email; }
          if ex.proxy_url.is_none() { ex.proxy_url = acc.proxy_url; }
          if ex.chrome_profile.is_none() { ex.chrome_profile = acc.chrome_profile; }
          if ex.timezone.is_none() { ex.timezone = acc.timezone; }
          s.updated_accounts += 1;
        } else {
          st.store.accounts.push(acc);
          s.added_accounts += 1;
        }
      }
      for e in payload.external_agents {
        if !st.store.external_agents.iter().any(|x| x.id == e.id) {
          st.store.external_agents.push(e);
          s.merged_external_agents += 1;
        }
      }
      for g in payload.group_chats {
        if !st.store.group_chats.iter().any(|x| x.id == g.id) {
          st.store.group_chats.push(g);
          s.merged_groups += 1;
        }
      }
      for sk in payload.skills {
        if !st.store.skills.iter().any(|x| x.slug == sk.slug) {
          st.store.skills.push(sk);
          s.merged_skills += 1;
        }
      }
      for pl in payload.plugins {
        if !pl.builtin && !st.store.plugins.iter().any(|x| x.id == pl.id) {
          st.store.plugins.push(pl);
          s.merged_plugins += 1;
        }
      }
      st.store.plugins = ensure_builtin_plugins(st.store.plugins.clone());
      if st.active_account_id.is_none() {
        st.active_account_id = st.store.accounts.first().map(|a| a.id.clone());
      }
    }
    self.sync_plugins_to_all(app).await;
    s
  }

  // ---- Group Chat Engine ----
  fn eligible_members_locked(st: &InnerState, group: &GroupChatRecord) -> Vec<EligibleMember> {
    let mut out = Vec::new();
    for m in &group.members {
      if m.kind == "muse" {
        if let Some(acc) = st.store.accounts.iter().find(|a| a.id == m.id) {
          if acc.auth_state != "logged_out" && !st.account_errors.contains_key(&acc.id) {
            out.push(EligibleMember {
              key: m.clone(),
              alias: acc.alias.clone(),
            });
          }
        }
      } else if let Some(ext) = st.store.external_agents.iter().find(|e| e.id == m.id) {
        out.push(EligibleMember {
          key: m.clone(),
          alias: ext.name.clone(),
        });
      }
    }
    out
  }

  fn pick_auto_channel_locked(
    st: &InnerState,
    group: &GroupChatRecord,
    channel: &str,
    eligible: &[EligibleMember],
    excluded: &[MemberKey],
  ) -> Result<EligibleMember, String> {
    let now = now_ms();
    let mut usable: Vec<(EligibleMember, bool, bool, AccountQuotaEval, i64)> = Vec::new();
    for m in eligible.iter().filter(|m| m.key.kind == channel && !excluded.contains(&m.key)) {
      let ev = if m.key.kind == "muse" {
        let Some(acc) = st.store.accounts.iter().find(|a| a.id == m.key.id) else { continue };
        evaluate_account_quota(acc)
      } else {
        AccountQuotaEval { depleted: false, sticky_ok: true, tier: 3, effective_used_percent: 50 }
      };
      if ev.depleted { continue; }
      let k = m.key.key_id();
      usable.push((
        m.clone(),
        st.cooldown_until_ms.get(&k).copied().unwrap_or(0) > now,
        st.busy_members.contains(&k),
        ev,
        st.last_assigned_ms.get(&k).copied().unwrap_or(0),
      ));
    }
    if usable.is_empty() {
      return Err(format!("渠道「{channel}」下暂无可用成员"));
    }
    let sticky_k = format!("{}:{channel}", group.id);
    if let Some(sk) = st.sticky_channel_account.get(&sticky_k) {
      if let Some(hit) = usable.iter().find(|u| &u.0.key == sk && !u.1 && !u.2 && u.3.sticky_ok) {
        return Ok(hit.0.clone());
      }
    }
    usable.sort_by_key(|u| (u.1, u.2, u.3.tier, u.3.effective_used_percent, u.4));
    Ok(usable[0].0.clone())
  }

  async fn send_group_message(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    content: String,
    target_members: Option<Vec<MemberKey>>,
    auto_channels: Option<Vec<String>>,
    request_id: String,
  ) -> Result<ManagerSnapshot, String> {
    if content.is_empty() {
      return Err("发送内容不能为空".into());
    }
    let (workflow_mode, jobs) = {
      let mut st = self.inner.lock().await;
      let g_idx = st.store.group_chats.iter().position(|g| g.id == group_id).ok_or("未找到群聊")?;
      if let Some(prev) = st.store.group_chats[g_idx].messages.iter().find(|m| m.id == request_id) {
        if prev.role != "user" || prev.content != content { return Err("投递 ID 冲突".into()); }
        return Ok(Self::make_snapshot_locked(&st));
      }
      let g_clone = st.store.group_chats[g_idx].clone();
      let eligible = Self::eligible_members_locked(&st, &g_clone);
      if eligible.is_empty() {
        return Err("当前群聊没有可用的在线成员".into());
      }
      let parsed = parse_at_mentions(&content, &eligible);
      let mut dispatch_list: Vec<(EligibleMember, Option<String>)> = Vec::new();
      if parsed.mention_all {
        dispatch_list = eligible.iter().cloned().map(|m| (m, None)).collect();
      } else {
        let explicit = if !parsed.keys.is_empty() { parsed.keys } else { target_members.unwrap_or_default() };
        for k in explicit {
          if let Some(hit) = eligible.iter().find(|m| m.key == k) {
            if !dispatch_list.iter().any(|(d, _)| d.key == k) {
              dispatch_list.push((hit.clone(), None));
            }
          }
        }
        let mut all_ch = auto_channels.unwrap_or_default();
        for ch in parsed.channels {
          if !all_ch.contains(&ch) { all_ch.push(ch); }
        }
        for ch in all_ch {
          if !dispatch_list.iter().any(|(d, _)| d.key.kind == ch) {
            let excl: Vec<MemberKey> = dispatch_list.iter().map(|(d, _)| d.key.clone()).collect();
            let picked = Self::pick_auto_channel_locked(&st, &g_clone, &ch, &eligible, &excl)?;
            st.last_assigned_ms.insert(picked.key.key_id(), now_ms());
            dispatch_list.push((picked, Some(ch)));
          }
        }
        if dispatch_list.is_empty() {
          dispatch_list = eligible.iter().cloned().map(|m| (m, None)).collect();
        }
      }

      let ts = now_ms();
      let targets: Vec<MemberKey> = dispatch_list.iter().map(|(m, _)| m.key.clone()).collect();
      st.store.group_chats[g_idx].messages.push(GroupChatMessage {
        id: request_id,
        delivery: Some("accepted".into()),
        role: "user".into(),
        sender: None,
        sender_name: "我".into(),
        content: content.clone(),
        created_at_ms: ts,
        status: "done".into(),
        targets,
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
      });

      let total = dispatch_list.len();
      let mut jobs: Vec<(EligibleMember, String, Option<String>)> = Vec::new();
      for (idx, (m, auto_ch)) in dispatch_list.into_iter().enumerate() {
        let stage = if g_clone.workflow_mode == "review" && total >= 2 {
          if idx == 0 { Some("方案初稿".into()) }
          else if idx == total - 1 && total >= 3 { Some("综合定稿".into()) }
          else { Some("交叉评审".into()) }
        } else {
          None
        };
        let mid = uuid::Uuid::new_v4().to_string();
        st.store.group_chats[g_idx].messages.push(GroupChatMessage {
          id: mid.clone(),
          delivery: None,
          role: "assistant".into(),
          sender: Some(m.key.clone()),
          sender_name: m.alias.clone(),
          content: String::new(),
          created_at_ms: ts + (idx as i64) + 1,
          status: "queued".into(),
          targets: vec![],
          error: None,
          stage_label: stage,
          hop_depth: 0,
          auto_routed_channel: auto_ch.clone(),
        });
        jobs.push((m, mid, auto_ch));
      }
      // Acknowledge the queue only once the request ID is durable.
      if let Err(e) = st.save() {
        st.store.group_chats[g_idx].messages.truncate(g_clone.messages.len());
        return Err(e);
      }
      (g_clone.workflow_mode, jobs)
    };
    let snap = self.emit_snapshot(app).await;

    let mgr = Arc::clone(self);
    let app_c = app.clone();
    if workflow_mode == "review" && jobs.len() >= 2 {
      tauri::async_runtime::spawn(async move {
        mgr.run_review_pipeline(&app_c, &group_id, &content, jobs).await;
      });
    } else {
      for (member, msg_id, auto_ch) in jobs {
        let m_c = Arc::clone(&mgr);
        let a_c = app_c.clone();
        let gid_c = group_id.clone();
        let raw_c = content.clone();
        tauri::async_runtime::spawn(async move {
          let _ = m_c
            .run_member_turn_with_failover(&a_c, &gid_c, member, &msg_id, &raw_c, None, 0, auto_ch)
            .await;
        });
      }
    }
    Ok(snap)
  }

  async fn retry_group_message(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    message_id: String,
  ) -> Result<ManagerSnapshot, String> {
    let (member, raw_content, auto_ch) = {
      let mut st = self.inner.lock().await;
      let g_idx = st.store.group_chats.iter().position(|g| g.id == group_id).ok_or("未找到群聊")?;
      let m_idx = st.store.group_chats[g_idx]
        .messages
        .iter()
        .position(|m| m.id == message_id && m.role == "assistant")
        .ok_or("未找到可重试消息")?;
      let current = &st.store.group_chats[g_idx].messages[m_idx];
      if current.delivery.as_deref() != Some("failed") || current.status == "queued" {
        return Err("消息已受理或投递结果未确认，拒绝重复发送".into());
      }
      let sender = st.store.group_chats[g_idx].messages[m_idx].sender.clone().ok_or("缺少发送者")?;
      let alias = st.store.group_chats[g_idx].messages[m_idx].sender_name.clone();
      let auto_ch = st.store.group_chats[g_idx].messages[m_idx].auto_routed_channel.clone();
      let user_content = st.store.group_chats[g_idx].messages[..m_idx]
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.clone())
        .unwrap_or_default();
      if user_content.is_empty() {
        return Err("缺少原始提问".into());
      }
      st.store.group_chats[g_idx].messages[m_idx].delivery = None;
      st.store.group_chats[g_idx].messages[m_idx].status = "queued".into();
      st.store.group_chats[g_idx].messages[m_idx].content.clear();
      st.store.group_chats[g_idx].messages[m_idx].error = None;
      (EligibleMember { key: sender, alias }, user_content, auto_ch)
    };
    let snap = self.persist_and_emit(app).await;
    let mgr = Arc::clone(self);
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
      let _ = mgr
        .run_member_turn_with_failover(&app_c, &group_id, member, &message_id, &raw_content, None, 0, auto_ch)
        .await;
    });
    Ok(snap)
  }

  async fn update_msg(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: Option<&str>,
    content: Option<String>,
    error: Option<Option<String>>,
    persist: bool,
  ) {
    {
      let mut st = self.inner.lock().await;
      if let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
        if let Some(m) = g.messages.iter_mut().find(|m| m.id == msg_id) {
          if let Some(s) = status {
            m.status = s.into();
            match s {
              "streaming" | "done" => m.delivery = Some("accepted".into()),
              "error" | "needs_auth" if m.delivery.is_none() => m.delivery = Some("failed".into()),
              _ => {}
            }
          }
          if let Some(c) = content { m.content = c; }
          if let Some(e) = error { m.error = e; }
        }
      }
    }
    if persist {
      self.persist_and_emit(app).await;
    } else {
      self.emit_snapshot(app).await;
    }
  }

  async fn run_review_pipeline(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    raw_content: &str,
    jobs: Vec<(EligibleMember, String, Option<String>)>,
  ) {
    let draft_job = &jobs[0];
    let draft_instr = build_review_stage_instruction("draft", "", &draft_job.0.alias, &[]);
    let Some((draft_m, draft_reply)) = self
      .run_member_turn_with_failover(
        app,
        group_id,
        draft_job.0.clone(),
        &draft_job.1,
        raw_content,
        Some(&draft_instr),
        0,
        draft_job.2.clone(),
      )
      .await
    else {
      for rest in jobs.iter().skip(1) {
        self.update_msg(app, group_id, &rest.1, Some("error"), None, Some(Some("初稿失败，评审已跳过".into())), true).await;
      }
      return;
    };
    let has_synth = jobs.len() >= 3;
    let crit_slice = if has_synth { &jobs[1..jobs.len() - 1] } else { &jobs[1..] };
    let crit_instr = build_review_stage_instruction("critique", &draft_reply, &draft_m.alias, &[]);
    let mut critiques = Vec::new();
    for cj in crit_slice {
      if let Some((cm, cr)) = self
        .run_member_turn_with_failover(app, group_id, cj.0.clone(), &cj.1, raw_content, Some(&crit_instr), 0, cj.2.clone())
        .await
      {
        critiques.push((cm.alias, cr));
      }
    }
    if has_synth {
      if let Some(synth_job) = jobs.last() {
        let synth_instr = build_review_stage_instruction("synthesis", &draft_reply, &draft_m.alias, &critiques);
        let _ = self
          .run_member_turn_with_failover(app, group_id, synth_job.0.clone(), &synth_job.1, raw_content, Some(&synth_instr), 0, synth_job.2.clone())
          .await;
      }
    }
  }

  #[allow(clippy::too_many_arguments)]
  async fn run_member_turn_with_failover(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member: EligibleMember,
    msg_id: &str,
    raw_content: &str,
    stage_instr: Option<&str>,
    hop_depth: i32,
    auto_ch: Option<String>,
  ) -> Option<(EligibleMember, String)> {
    if let Some(reply) = self
      .run_single_member_turn(app, group_id, &member, msg_id, raw_content, stage_instr, hop_depth)
      .await
    {
      let mut st = self.inner.lock().await;
      st.sticky_channel_account.insert(format!("{group_id}:{}", member.key.kind), member.key.clone());
      st.cooldown_until_ms.remove(&member.key.key_id());
      return Some((member, reply));
    }
    {
      let mut st = self.inner.lock().await;
      st.cooldown_until_ms.insert(member.key.key_id(), now_ms() + AUTO_ROUTE_COOLDOWN_MS);
    }
    let ch = auto_ch?;
    let next_m = {
      let mut st = self.inner.lock().await;
      let g = st.store.group_chats.iter().find(|g| g.id == group_id)?.clone();
      let eligible = Self::eligible_members_locked(&st, &g);
      let failed = g.messages.iter().find(|m| m.id == msg_id)?;
      if failed.delivery.as_deref() != Some("failed") { return None; }
      let picked = Self::pick_auto_channel_locked(&st, &g, &ch, &eligible, &[member.key.clone()]).ok()?;
      st.last_assigned_ms.insert(picked.key.key_id(), now_ms());
      if let Some(gr) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
        if let Some(m) = gr.messages.iter_mut().find(|m| m.id == msg_id) {
          m.sender = Some(picked.key.clone());
          m.sender_name = picked.alias.clone();
          m.status = "queued".into();
          m.delivery = None;
          m.content.clear();
          m.error = None;
        }
      }
      picked
    };
    self.persist_and_emit(app).await;
    if let Some(reply2) = self
      .run_single_member_turn(app, group_id, &next_m, msg_id, raw_content, stage_instr, hop_depth)
      .await
    {
      return Some((next_m, reply2));
    }
    None
  }

  #[allow(clippy::too_many_arguments)]
  async fn run_single_member_turn(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member: &EligibleMember,
    msg_id: &str,
    raw_content: &str,
    stage_instr: Option<&str>,
    hop_depth: i32,
  ) -> Option<String> {
    let busy_key = member.key.key_id();
    {
      let mut st = self.inner.lock().await;
      *st.in_flight_group_counts.entry(busy_key.clone()).or_insert(0) += 1;
      st.busy_members.insert(busy_key.clone());
    }
    loop {
      let acquired = {
        let mut st = self.inner.lock().await;
        if !st.active_member_turns.contains(&busy_key) {
          st.active_member_turns.insert(busy_key.clone());
          true
        } else {
          false
        }
      };
      if acquired { break; }
      tokio::time::sleep(Duration::from_millis(250)).await;
    }

    let result = self
      .execute_member_turn_inner(app, group_id, member, msg_id, raw_content, stage_instr, hop_depth)
      .await;

    {
      let mut st = self.inner.lock().await;
      st.active_member_turns.remove(&busy_key);
      if let Some(c) = st.in_flight_group_counts.get_mut(&busy_key) {
        *c = c.saturating_sub(1);
        if *c == 0 {
          st.in_flight_group_counts.remove(&busy_key);
          st.busy_members.remove(&busy_key);
        }
      }
      Self::apply_layout_locked(app, &mut st);
    }
    result
  }

  async fn claim_delivery(&self, app: &AppHandle, gid: &str, mid: &str) -> Option<()> {
    let mut st = self.inner.lock().await;
    let m = st.store.group_chats.iter_mut().find(|g| g.id == gid)?.messages.iter_mut().find(|m| m.id == mid)?;
    if m.delivery.is_some() { return None; }
    m.delivery = Some("sending".into());
    // Persist before the first irreversible action. Unknown outcomes stay locked.
    if let Err(e) = st.save() {
      let m = st.store.group_chats.iter_mut().find(|g| g.id == gid)?.messages.iter_mut().find(|m| m.id == mid)?;
      m.delivery = Some("failed".into());
      m.status = "error".into();
      m.error = Some(e);
      drop(st);
      self.emit_snapshot(app).await;
      return None;
    }
    Some(())
  }

  #[allow(clippy::too_many_arguments)]
  async fn execute_member_turn_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member: &EligibleMember,
    msg_id: &str,
    raw_content: &str,
    stage_instr: Option<&str>,
    hop_depth: i32,
  ) -> Option<String> {
    let (prompts, fp, sync_key, ext_agent, adapter_overrides) = {
      let st = self.inner.lock().await;
      let g = st.store.group_chats.iter().find(|g| g.id == group_id)?.clone();
      let eligible = Self::eligible_members_locked(&st, &g);
      let role = g.member_roles.iter().find(|r| r.member == member.key).map(|r| r.role.as_str()).unwrap_or("");
      let skills_fp = g.shared_skills.iter().filter(|s| s.enabled).map(|s| s.name.as_str()).collect::<Vec<_>>().join(",");
      let fp = format!("{}|{skills_fp}|{role}", g.shared_context);
      let sync_key = format!("{group_id}|{}", member.key.key_id());
      let include_k = member.key.kind != "muse" || st.group_context_synced.get(&sync_key).map(String::as_str) != Some(fp.as_str());
      let prompts = build_group_member_prompt(&g, &member.key, &member.alias, &eligible, raw_content, stage_instr, include_k, hop_depth);
      let ext = st.store.external_agents.iter().find(|e| e.id == member.key.id).cloned();
      (prompts, fp, sync_key, ext, st.store.site_adapter_overrides.clone())
    };

    self.update_msg(app, group_id, msg_id, Some("sending"), None, Some(None), false).await;

    if member.key.kind == "api" || member.key.kind == "cli" {
      let Some(ext) = ext_agent else {
        self.update_msg(app, group_id, msg_id, Some("error"), None, Some(Some("外部成员已被删除".into())), true).await;
        return None;
      };
      self.claim_delivery(app, group_id, msg_id).await?;
      let res = if ext.kind == "openai_api" {
        execute_openai_api_turn(&ext, &prompts.system_prompt, &prompts.user_prompt, |_| {}).await
      } else {
        execute_local_cli_turn(&ext, &prompts.combined_web_prompt, |_| {}).await
      };
      match res {
        Ok(reply) => {
          self.update_msg(app, group_id, msg_id, Some("done"), Some(reply.clone()), Some(None), true).await;
          return Some(reply);
        }
        Err(e) => {
          self.update_msg(app, group_id, msg_id, Some("error"), None, Some(Some(e)), true).await;
          return None;
        }
      }
    }

    let label = match self.ensure_account_view(app, &member.key.id, false).await {
      Ok(l) => l,
      Err(e) => {
        self.update_msg(app, group_id, msg_id, Some("error"), None, Some(Some(e)), true).await;
        return None;
      }
    };
    let Some(wv) = app.get_webview(&label) else {
      self.update_msg(app, group_id, msg_id, Some("error"), None, Some(Some("账号页不可用".into())), true).await;
      return None;
    };
    let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
    for _ in 0..40 {
      if self.inner.lock().await.warm_pool.get(&member.key.id).map(|e| e.ready).unwrap_or(false) {
        break;
      }
      tokio::time::sleep(Duration::from_millis(350)).await;
    }

    let _ = Self::eval_json(&wv, muse_scripts::WAKE_GROUP_WEBVIEW_JS).await;
    tokio::time::sleep(Duration::from_millis(380)).await;
    let host = wv.url().ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_else(|| "muse.ai".into());
    let adapter = resolve_adapter_for_host(&adapter_overrides, &host);
    self.claim_delivery(app, group_id, msg_id).await?;
    let job_id = format!("job_{msg_id}");
    let send_js = muse_scripts::build_group_send_js(&adapter, &job_id, &prompts.combined_web_prompt);

    let mut send_obj = Value::Null;
    for attempt in 0..20 {
      if let Some(v) = Self::eval_json(&wv, &send_js).await {
        let ok = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false);
        let st = v.get("status").and_then(|s| s.as_str()).unwrap_or("error").to_string();
        send_obj = v;
        if ok || (st != "no_composer" && st != "retry_soon") || attempt == 19 {
          break;
        }
      } else {
        send_obj = Value::Null;
        break; // Lost evaluation result: the page might already have submitted.
      }
      tokio::time::sleep(Duration::from_millis(500)).await;
    }

    if send_obj.get("ok").and_then(|b| b.as_bool()) != Some(true) {
      let st = send_obj.get("status").and_then(|s| s.as_str()).unwrap_or("error");
      if matches!(st, "no_composer" | "retry_soon" | "needs_auth" | "logged_out") {
        let mut state = self.inner.lock().await;
        let g = state.store.group_chats.iter_mut().find(|g| g.id == group_id)?;
        g.messages.iter_mut().find(|m| m.id == msg_id)?.delivery = None;
      }
      let final_st = if st == "needs_auth" || st == "logged_out" { "needs_auth" } else { "error" };
      let err = send_obj.get("error").and_then(|s| s.as_str()).unwrap_or("发送失败").to_string();
      self.update_msg(app, group_id, msg_id, Some(final_st), None, Some(Some(err)), true).await;
      return None;
    }

    {
      self.inner.lock().await.group_context_synced.insert(sync_key, fp);
    }
    self.update_msg(app, group_id, msg_id, Some("streaming"), Some(String::new()), Some(None), true).await;

    let poll_js = muse_scripts::build_group_poll_js(&adapter, &job_id, &member.alias);
    let mut last_real = String::new();
    let mut last_disp = String::new();
    for _ in 0..400 {
      tokio::time::sleep(Duration::from_millis(450)).await;
      let Some(p) = Self::eval_json(&wv, &poll_js).await else { continue };
      let state = p.get("state").and_then(|s| s.as_str()).unwrap_or("streaming");
      let transient = p.get("transient").and_then(|b| b.as_bool()).unwrap_or(false);
      let txt = p.get("text").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
      if state == "streaming" {
        if !transient && !txt.is_empty() {
          last_real = txt.clone();
          if txt != last_disp {
            last_disp = txt.clone();
            self.update_msg(app, group_id, msg_id, Some("streaming"), Some(txt), None, false).await;
          }
        } else if transient && last_real.is_empty() && !txt.is_empty() && txt != last_disp {
          last_disp = txt.clone();
          self.update_msg(app, group_id, msg_id, Some("streaming"), Some(txt), None, false).await;
        }
      } else if state == "done" {
        let final_txt = if !txt.is_empty() { txt } else { last_real };
        self.update_msg(app, group_id, msg_id, Some("done"), Some(final_txt.clone()), Some(None), true).await;
        return Some(final_txt);
      } else {
        let final_st = if state == "needs_auth" { "needs_auth" } else { "error" };
        let err = p.get("error").and_then(|s| s.as_str()).unwrap_or("回复异常").to_string();
        self.update_msg(app, group_id, msg_id, Some(final_st), Some(last_real), Some(Some(err)), true).await;
        return None;
      }
    }
    if !last_real.is_empty() {
      self.update_msg(app, group_id, msg_id, Some("done"), Some(last_real.clone()), Some(None), true).await;
      return Some(last_real);
    }
    self.update_msg(app, group_id, msg_id, Some("error"), Some(String::new()), Some(Some("等待回复超时".into())), true).await;
    None
  }

}

fn validate_chrome_profile(raw: &str) -> Result<String, String> {
  let val = raw.trim();
  let err = "Chrome Profile 名称无效：仅支持 Default、Profile <数字> 或不含路径分隔符与引号的简单名称";
  if val.is_empty()
    || val.chars().count() > 64
    || val.starts_with('-')
    || val == "."
    || val == ".."
    || val.contains("..")
  {
    return Err(err.into());
  }
  if val == "Default"
    || val
      .strip_prefix("Profile ")
      .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
  {
    return Ok(val.to_string());
  }
  if val
    .chars()
    .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
  {
    return Ok(val.to_string());
  }
  Err(err.into())
}

fn normalize_chrome_profile(raw: Option<&str>) -> Result<Option<String>, String> {
  let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
    return Ok(None);
  };
  validate_chrome_profile(s).map(Some)
}

#[cfg(target_os = "windows")]
fn query_chrome_app_path(reg_key: &str) -> Option<PathBuf> {
  use std::os::windows::process::CommandExt;
  const CREATE_NO_WINDOW: u32 = 0x0800_0000;
  let out = std::process::Command::new("reg")
    .args(["query", reg_key, "/ve"])
    .creation_flags(CREATE_NO_WINDOW)
    .output()
    .ok()?;
  if !out.status.success() {
    return None;
  }
  let text = String::from_utf8_lossy(&out.stdout);
  for line in text.lines() {
    let idx = line
      .find("REG_EXPAND_SZ")
      .map(|i| (i, "REG_EXPAND_SZ".len()))
      .or_else(|| line.find("REG_SZ").map(|i| (i, "REG_SZ".len())));
    let Some((pos, kw_len)) = idx else { continue };
    let val = line[pos + kw_len..].trim().trim_matches('"').trim();
    if val.is_empty() {
      continue;
    }
    let path = PathBuf::from(val);
    if path.is_file() {
      return Some(path);
    }
  }
  None
}

#[cfg(target_os = "windows")]
fn find_chrome_executable() -> Result<PathBuf, String> {
  let reg_keys = [
    r"HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe",
    r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe",
    r"HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe",
  ];
  for key in reg_keys {
    if let Some(p) = query_chrome_app_path(key) {
      return Ok(p);
    }
  }
  let mut candidates: Vec<PathBuf> = Vec::new();
  for env_key in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
    if let Some(base) = std::env::var_os(env_key) {
      candidates.push(PathBuf::from(base).join(r"Google\Chrome\Application\chrome.exe"));
    }
  }
  candidates.push(PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe"));
  candidates.push(PathBuf::from(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"));
  for path in candidates {
    if path.is_file() {
      return Ok(path);
    }
  }
  Err("未找到 Google Chrome（chrome.exe），请确认已安装 Chrome".into())
}

#[cfg(not(target_os = "windows"))]
fn find_chrome_executable() -> Result<PathBuf, String> {
  Err("当前仅支持在 Windows 上启动 Chrome Profile".into())
}
