use crate::models::{now_ms, UpdateState};
use futures_util::StreamExt;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

const GITHUB_RELEASE_API: &str =
  "https://api.github.com/repos/lucaisgrowing/muse-switcher/releases/latest";

fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
  let parse = |s: &str| -> Vec<u32> {
    s.trim()
      .trim_start_matches('v')
      .split('.')
      .map(|p| p.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0))
      .collect()
  };
  let va = parse(a);
  let vb = parse(b);
  let len = va.len().max(vb.len());
  for i in 0..len {
    let x = *va.get(i).unwrap_or(&0);
    let y = *vb.get(i).unwrap_or(&0);
    if x != y {
      return x.cmp(&y);
    }
  }
  std::cmp::Ordering::Equal
}

pub async fn fetch_latest_github_release(current_version: &str) -> UpdateState {
  let mut st = UpdateState::initial(current_version);
  st.checked_at_ms = Some(now_ms());
  let client = match reqwest::Client::builder()
    .timeout(Duration::from_secs(15))
    .user_agent("Muse-Switcher-Windows")
    .build()
  {
    Ok(c) => c,
    Err(e) => {
      st.status = "error".into();
      st.message = Some(format!("检查更新失败：{e}"));
      return st;
    }
  };

  let resp = match client
    .get(GITHUB_RELEASE_API)
    .header("Accept", "application/vnd.github+json")
    .send()
    .await
  {
    Ok(r) => r,
    Err(e) => {
      st.status = "error".into();
      st.message = Some(format!("无法连接 GitHub Releases：{e}"));
      return st;
    }
  };
  if !resp.status().is_success() {
    st.status = "error".into();
    st.message = Some(format!("检查更新返回 HTTP {}", resp.status().as_u16()));
    return st;
  }
  let Ok(val) = resp.json::<Value>().await else {
    st.status = "error".into();
    st.message = Some("解析版本信息失败".into());
    return st;
  };
  let tag = val.get("tag_name").and_then(|v| v.as_str()).unwrap_or("");
  let latest = tag.trim_start_matches('v').to_string();
  let has_update = !latest.is_empty()
    && compare_semver(&latest, current_version) == std::cmp::Ordering::Greater;

  let mut dl_url: Option<String> = None;
  let mut sha256_url: Option<String> = None;
  let mut asset_name: Option<String> = None;
  let mut asset_size: Option<i64> = None;
  if let Some(assets) = val.get("assets").and_then(|a| a.as_array()) {
    let pick = assets
      .iter()
      .find(|a| {
        let n = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        n.ends_with(".exe") && (n.contains("windows") || n.contains("setup"))
      })
      .or_else(|| {
        assets.iter().find(|a| {
          a.get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase()
            .ends_with(".exe")
        })
      });
    if let Some(a) = pick {
      dl_url = a.get("browser_download_url").and_then(|v| v.as_str()).map(String::from);
      asset_name = a.get("name").and_then(|v| v.as_str()).map(String::from);
      asset_size = a.get("size").and_then(|v| v.as_i64());
    }
    // SHA256 校验文件：优先与安装包同名的 "<asset>.sha256"，否则任一 .sha256 资产。
    let sha_pick = asset_name
      .as_deref()
      .and_then(|name| {
        let want = format!("{}.sha256", name.to_lowercase());
        assets.iter().find(|a| {
          a.get("name")
            .and_then(|v| v.as_str())
            .map(|n| n.to_lowercase() == want)
            .unwrap_or(false)
        })
      })
      .or_else(|| {
        assets.iter().find(|a| {
          a.get("name")
            .and_then(|v| v.as_str())
            .map(|n| n.to_lowercase().ends_with(".sha256"))
            .unwrap_or(false)
        })
      });
    if let Some(a) = sha_pick {
      sha256_url = a
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .map(String::from);
    }
  }

  st.latest_version = if latest.is_empty() { None } else { Some(latest.clone()) };
  st.has_update = has_update;
  st.release_title = val.get("name").and_then(|v| v.as_str()).map(String::from);
  st.release_notes = val.get("body").and_then(|v| v.as_str()).map(String::from);
  st.release_url = val.get("html_url").and_then(|v| v.as_str()).map(String::from);
  st.download_url = dl_url;
  st.sha256_url = sha256_url;
  st.asset_name = asset_name;
  st.asset_size = asset_size;
  st.published_at = val.get("published_at").and_then(|v| v.as_str()).map(String::from);
  st.status = if has_update {
    "available".into()
  } else {
    "up_to_date".into()
  };
  st.message = Some(if has_update {
    format!("发现新版本 v{latest}")
  } else {
    format!("当前已是最新版本 v{current_version}")
  });
  st
}

/// 解析 .sha256 文件内容，取出期望哈希（小写十六进制）。
/// 支持 "<hash>  <filename>" / "<hash> *<filename>" / 只有 "<hash>" 三种行格式，
/// 多行时优先取文件名与 asset_name 一致的那行；对不上或解析不出返回 None。
fn parse_expected_sha256(content: &str, asset_name: Option<&str>) -> Option<String> {
  let mut candidates: Vec<(String, Option<String>)> = Vec::new();
  for line in content.lines() {
    let mut parts = line.split_whitespace();
    let Some(hash) = parts.next() else { continue };
    let hash = hash.trim().to_lowercase();
    if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
      continue;
    }
    let file = parts.next().map(|f| {
      let f = f.trim_start_matches('*');
      // 只比 basename，容忍校验文件里写相对路径。
      f.rsplit(['/', '\\']).next().unwrap_or(f).to_string()
    });
    candidates.push((hash, file));
  }
  if let Some(name) = asset_name.filter(|n| !n.is_empty()) {
    if let Some((hash, _)) = candidates
      .iter()
      .find(|(_, f)| f.as_deref() == Some(name))
    {
      return Some(hash.clone());
    }
    // 只有一行且没写文件名时可接受；写了别的安装包名则视为对不上，拒绝。
    if candidates.len() == 1 && candidates[0].1.is_none() {
      return Some(candidates[0].0.clone());
    }
    return None;
  }
  candidates.into_iter().next().map(|(hash, _)| hash)
}

fn sha256_hex_of_file(path: &PathBuf) -> Result<String, String> {
  let mut file = File::open(path).map_err(|e| format!("读取已下载安装包失败：{e}"))?;
  let mut hasher = Sha256::new();
  let mut buf = [0u8; 64 * 1024];
  loop {
    let n = file
      .read(&mut buf)
      .map_err(|e| format!("读取已下载安装包失败：{e}"))?;
    if n == 0 {
      break;
    }
    hasher.update(&buf[..n]);
  }
  Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// 下载 .sha256 并核对已下载安装包。任何一步失败都返回 Err，
/// 调用方必须删除安装包且绝不启动安装器（不降级放行）。
async fn verify_installer_sha256(
  out_path: &PathBuf,
  sha256_url: &str,
  asset_name: Option<&str>,
) -> Result<(), String> {
  let client = reqwest::Client::builder()
    .timeout(Duration::from_secs(30))
    .user_agent("Muse-Switcher-Windows")
    .build()
    .map_err(|e| format!("下载 SHA256 校验文件失败：{e}"))?;
  let resp = client
    .get(sha256_url)
    .send()
    .await
    .map_err(|e| format!("下载 SHA256 校验文件失败：{e}"))?;
  if !resp.status().is_success() {
    return Err(format!(
      "下载 SHA256 校验文件返回 HTTP {}，已中止安装",
      resp.status().as_u16()
    ));
  }
  let content = resp
    .text()
    .await
    .map_err(|e| format!("读取 SHA256 校验文件失败：{e}"))?;
  let expected = parse_expected_sha256(&content, asset_name)
    .ok_or_else(|| "SHA256 校验文件解析失败，已中止安装".to_string())?;
  let actual = sha256_hex_of_file(out_path)?;
  if actual != expected {
    return Err(format!(
      "安装包 SHA256 校验不通过，已中止安装（期望 {expected}，实际 {actual}）"
    ));
  }
  Ok(())
}

pub async fn download_and_launch_windows_installer<F>(
  download_url: &str,
  sha256_url: Option<&str>,
  asset_name: Option<&str>,
  expected_size: Option<i64>,
  mut on_progress: F,
) -> Result<PathBuf, String>
where
  F: FnMut(f64, String),
{
  // 没有 SHA256 校验文件就绝不下载/安装，不降级放行。
  let sha256_url = sha256_url
    .map(str::trim)
    .filter(|u| !u.is_empty())
    .ok_or_else(|| {
      "当前 Release 未提供 SHA256 校验文件，为安全起见已中止自动安装，请点「前往 GitHub」手动下载"
        .to_string()
    })?;
  let out_path = std::env::temp_dir().join(format!("Muse-Switcher-Update-{}.exe", now_ms()));
  let mut last_err = String::from("下载更新包失败");
  let mut downloaded_ok = false;

  for attempt in 1..=3 {
    if attempt > 1 {
      on_progress(0.05, format!("网络波动，正在第 {attempt} 次重试下载…"));
      tokio::time::sleep(Duration::from_millis(900)).await;
    }
    let _ = std::fs::remove_file(&out_path);
    let client = match reqwest::Client::builder()
      .timeout(Duration::from_secs(300))
      .http1_only()
      .user_agent("Muse-Switcher-Windows")
      .build()
    {
      Ok(c) => c,
      Err(e) => {
        last_err = e.to_string();
        continue;
      }
    };
    let resp = match client.get(download_url).send().await {
      Ok(r) => r,
      Err(e) => {
        last_err = format!("下载更新包失败：{e}");
        continue;
      }
    };
    if !resp.status().is_success() {
      last_err = format!("下载返回 HTTP {}", resp.status().as_u16());
      continue;
    }
    let total = resp
      .content_length()
      .map(|v| v as i64)
      .or(expected_size)
      .unwrap_or(0);
    let mut file = match File::create(&out_path) {
      Ok(f) => f,
      Err(e) => return Err(format!("创建临时安装文件失败：{e}")),
    };
    let mut downloaded: i64 = 0;
    let mut stream = resp.bytes_stream();
    let mut stream_err: Option<String> = None;
    while let Some(chunk) = stream.next().await {
      match chunk {
        Ok(bytes) => {
          if let Err(e) = file.write_all(&bytes) {
            stream_err = Some(e.to_string());
            break;
          }
          downloaded += bytes.len() as i64;
          let prog = if total > 0 {
            (downloaded as f64 / total as f64).clamp(0.05, 0.98)
          } else {
            0.5
          };
          let mb = (downloaded as f64) / (1024.0 * 1024.0);
          on_progress(prog, format!("正在下载 Windows 安装包（{mb:.1} MB）…"));
        }
        Err(e) => {
          stream_err = Some(format!("下载中断：{e}"));
          break;
        }
      }
    }
    let _ = file.flush();
    if let Some(e) = stream_err {
      last_err = e;
      continue;
    }
    if downloaded >= 100_000 {
      downloaded_ok = true;
      break;
    }
    last_err = format!("下载文件不完整（仅 {downloaded} 字节）");
  }

  if !downloaded_ok {
    let _ = std::fs::remove_file(&out_path);
    return Err(last_err);
  }
  // 启动安装器前必须通过 SHA256 校验；取不到/解析失败/不匹配一律
  // 删除已下载文件并报错，绝不启动安装器。
  on_progress(0.99, "正在校验安装包 SHA256…".into());
  if let Err(e) = verify_installer_sha256(&out_path, sha256_url, asset_name).await {
    let _ = std::fs::remove_file(&out_path);
    return Err(e);
  }
  on_progress(1.0, "SHA256 校验通过，正在启动安装程序…".into());
  if let Err(e) = Command::new(&out_path).spawn() {
    let _ = std::fs::remove_file(&out_path);
    return Err(format!("无法启动安装程序：{e}"));
  }
  Ok(out_path)
}
