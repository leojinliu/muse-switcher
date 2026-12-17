//! Current-user DPAPI only. Never fall back to unprotected storage.
use std::{fs, io::Write, os::windows::ffi::OsStrExt, path::Path, ptr::{null, null_mut}};
use windows_sys::Win32::{Foundation::LocalFree, Security::{*, Authorization::*, Credentials::*}};

const ERR: &str = "无法验证 Windows 私有存储权限或保存加密数据";
const MAGIC: &[u8] = b"MuseSpace-DPAPI-1\0";
type Result<T> = std::result::Result<T, String>;
fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }

// The password never passes through the manager WebView or Credential Manager.
pub fn prompt(label: &str) -> Result<String> {
    let mut user = [0u16; 514];
    user[..5].copy_from_slice(&wide("Muse"));
    let mut password = [0u16; 257];
    let mut save = 0;
    let status = unsafe { CredUIPromptForCredentialsW(null(), wide(label).as_ptr(), null(), 0,
        user.as_mut_ptr(), user.len() as u32, password.as_mut_ptr(), password.len() as u32, &mut save,
        CREDUI_FLAGS_GENERIC_CREDENTIALS | CREDUI_FLAGS_ALWAYS_SHOW_UI | CREDUI_FLAGS_DO_NOT_PERSIST) };
    if status != 0 { return Err("未输入凭据，未保存".into()); }
    let n = password.iter().position(|c| *c == 0).ok_or(ERR)?;
    let text = String::from_utf16(&password[..n]).map_err(|_| ERR);
    password.fill(0);
    text.map_err(String::from)
}

// Elevated Windows processes may create files owned by Administrators.
// Only migrate the exact inherited per-user ACL; the caller also verifies
// the group SID against TokenUser. Never grant Administrators OWNER RIGHTS.
fn elevated_private_source(sddl: &str) -> bool {
    let Some((sid, acl)) = sddl.strip_prefix("O:BAG:").and_then(|v| v.split_once("D:")) else { return false };
    let acl = acl.strip_prefix("AI").unwrap_or(acl);
    sid.starts_with("S-1-5-21-") && acl == format!("(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;{sid})")
}

// OW = OWNER RIGHTS. Protect the DACL against inherited grants, then read
// back the canonical SDDL; refusal to apply/verify it is a hard failure.
pub fn protect(path: &Path) -> Result<()> {
    use std::os::windows::fs::MetadataExt;
    if fs::symlink_metadata(path).map_err(|_| ERR)?.file_attributes() & 0x400 != 0 { return Err(ERR.into()); }
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    const PRIVATE: &str = "D:P(A;;FA;;;OW)";
    unsafe {
        // GetCurrentProcessToken pseudo-handle. Do not grant access to an
        // unexpected file owner even if the inherited descriptor is writable.
        let mut token = [0usize; 64];
        let mut size = 0;
        if GetTokenInformation(-4isize as _, TokenUser, token.as_mut_ptr().cast(),
            std::mem::size_of_val(&token) as u32, &mut size) == 0 { return Err(ERR.into()); }
        let user = (*(token.as_ptr().cast::<TOKEN_USER>())).User.Sid;
        for repair in [true, false] {
            let mut sd = null_mut();
            let mut owner = null_mut();
            let mut group = null_mut();
            let info = DACL_SECURITY_INFORMATION | OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION;
            if GetNamedSecurityInfoW(name.as_ptr(), SE_FILE_OBJECT, info,
                &mut owner, &mut group, null_mut(), null_mut(), &mut sd) != 0 { return Err(ERR.into()); }
            let take_owner = !owner.is_null() && EqualSid(user, owner) == 0;
            if owner.is_null() || (take_owner && (!repair || group.is_null() || EqualSid(user, group) == 0)) {
                LocalFree(sd);
                return Err(ERR.into());
            }
            let mut text = null_mut();
            let mut len = 0;
            let ok = ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, SDDL_REVISION_1,
                if take_owner { info } else { DACL_SECURITY_INFORMATION }, &mut text, &mut len);
            LocalFree(sd);
            if ok == 0 { return Err(ERR.into()); }
            let actual = String::from_utf16_lossy(std::slice::from_raw_parts(text, len as usize));
            LocalFree(text.cast());
            let actual = actual.trim_end_matches('\0');
            if take_owner {
                if !elevated_private_source(actual) { return Err(ERR.into()); }
            } else if actual.replace("D:PAI(", "D:P(").replace("S-1-3-4", "OW") == PRIVATE { return Ok(()); }
            if !repair { break; }
            let mut desired = null_mut();
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(PRIVATE).as_ptr(), SDDL_REVISION_1,
                &mut desired, null_mut()) == 0 { return Err(ERR.into()); }
            let (mut present, mut acl, mut defaulted) = (0, null_mut(), 0);
            let (owner_flag, new_owner) = if take_owner { (OWNER_SECURITY_INFORMATION, user) } else { (0, null_mut()) };
            let ok = GetSecurityDescriptorDacl(desired, &mut present, &mut acl, &mut defaulted) != 0
                && present != 0 && !acl.is_null() && SetNamedSecurityInfoW(name.as_ptr(), SE_FILE_OBJECT,
                    owner_flag | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                    new_owner, null_mut(), acl, null_mut()) == 0;
            LocalFree(desired);
            if !ok { break; }
        }
    }
    Err(ERR.into())
}

pub fn read(path: &Path) -> Result<(Vec<u8>, bool)> {
    crate::manager::startup_log("store.acl");
    protect(path).map_err(|e| {
        crate::manager::startup_log("store.acl_failed");
        e
    })?;
    crate::manager::startup_log("store.read");
    let data = fs::read(path).map_err(|_| ERR)?;
    match data.strip_prefix(MAGIC) {
        Some(bytes) => {
            crate::manager::startup_log("store.decrypt");
            Ok((crate::four_way::dpapi(bytes, false)?, false))
        }
        None if data.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{') => Ok((data, true)),
        _ => Err(ERR.into()),
    }
}

pub fn write(path: &Path, data: &[u8]) -> Result<()> {
    let encrypted = crate::four_way::dpapi(data, true).map_err(|_| "DPAPI 加密失败")?;
    let tmp = path.with_extension(format!("tmp.{}", uuid::Uuid::new_v4()));
    let mut f = fs::File::create_new(&tmp).map_err(|_| ERR)?;
    let result = (|| -> Result<()> {
        protect(&tmp).map_err(|_| "无法验证临时文件权限")?;
        f.write_all(MAGIC).and_then(|_| f.write_all(&encrypted)).and_then(|_| f.sync_all()).map_err(|_| ERR)?;
        drop(f);
        fs::rename(&tmp, path).map_err(|_| "无法替换加密配置")?;
        Ok(())
    })();
    if result.is_err() { let _ = fs::remove_file(tmp); }
    result
}

pub fn validate_endpoint(raw: &str) -> Result<()> {
    let url = url::Url::parse(raw).map_err(|_| "服务地址无效")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("请使用不含凭据或查询参数的 HTTPS 或本机服务地址".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::elevated_private_source;

    #[test]
    fn elevated_owner_requires_exact_acl() {
        let acl = "O:BAG:S-1-5-21-123-1001D:(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;S-1-5-21-123-1001)";
        assert!(elevated_private_source(acl));
        assert!(elevated_private_source(&acl.replace("D:(", "D:AI(")));
        assert!(!elevated_private_source(&acl.replace("O:BA", "O:SY")));
        assert!(!elevated_private_source(&acl.replace("1001)", "1002)")));
        assert!(!elevated_private_source(&format!("{acl}(A;ID;FA;;;WD)")));
    }
}
