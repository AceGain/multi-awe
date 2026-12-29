use crate::platform::windows::ffi::*;
use crate::{
    error::{Error, Result, require},
    models::{ProxyConfig, RuntimeRecord},
};
use std::{
    net::{TcpStream, ToSocketAddrs},
    time::Duration,
};
fn manual_address(value: &str) -> Result<url::Url> {
    let url = url::Url::parse(value).map_err(|_| Error::new("手动代理须为无认证的 HTTP 地址。"))?;
    require(
        url.scheme() == "http"
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none(),
        "手动代理须为无认证的 HTTP 地址，例如 http://127.0.0.1:7890。",
    )?;
    Ok(url)
}

pub fn validate(proxy: &ProxyConfig) -> Result<()> {
    require(
        ["system", "manual", "direct"].contains(&proxy.mode.as_str()),
        "代理模式无效。",
    )?;
    if proxy.mode == "manual" {
        manual_address(&proxy.url)?;
    }
    Ok(())
}

/// A profile edit and a monitor sample must compare against the same launch.
pub(crate) fn restart_pending(
    configured: &ProxyConfig,
    source: bool,
    running: bool,
    applied: Option<&ProxyConfig>,
) -> bool {
    match applied {
        Some(applied) => {
            applied.mode != configured.mode
                || (configured.mode == "manual" && applied.url != configured.url)
        }
        None => source && running && configured.mode != "system",
    }
}

pub(crate) fn launch_status(
    configured: &ProxyConfig,
    source: bool,
    running: bool,
    record: &RuntimeRecord,
) -> (bool, Option<String>) {
    let pending = restart_pending(configured, source, running, record.applied_proxy.as_ref());
    let Some(applied) = &record.applied_proxy else {
        return (pending, None);
    };
    let mode = if record.proxy.as_deref().is_some_and(|url| !url.is_empty()) {
        "manual"
    } else if source && applied.mode == "system" {
        "system"
    } else {
        "direct"
    };
    (pending, Some(mode.into()))
}
#[repr(C)]
struct ProxyInfo {
    auto_detect: i32,
    config: *mut u16,
    proxy: *mut u16,
    bypass: *mut u16,
}
#[link(name = "winhttp")]
unsafe extern "system" {
    fn WinHttpGetIEProxyConfigForCurrentUser(info: *mut ProxyInfo) -> i32;
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GlobalFree(memory: Handle) -> Handle;
}
pub fn resolve(proxy: &ProxyConfig) -> Result<Option<String>> {
    resolve_for_app(proxy, crate::models::CHATGPT)
}

pub(crate) fn resolve_for_app(proxy: &ProxyConfig, app: &str) -> Result<Option<String>> {
    validate(proxy)?;
    match proxy.mode.as_str() {
        "direct" => Ok(None),
        "manual" => Ok(Some(proxy.url.trim_end_matches('/').into())),
        _ => unsafe {
            let mut info: ProxyInfo = std::mem::zeroed();
            require(
                WinHttpGetIEProxyConfigForCurrentUser(&mut info) != 0,
                "无法读取系统代理。",
            )?;
            let config = string(info.config);
            let server = string(info.proxy);
            let bypass = string(info.bypass);
            for p in [info.config, info.proxy, info.bypass] {
                if !p.is_null() {
                    GlobalFree(p as _);
                }
            }
            require(
                config.is_empty() && info.auto_detect == 0,
                "系统使用自动代理配置，请手动指定 HTTP 代理。",
            )?;
            if server.is_empty() {
                return Ok(None);
            }
            // Match bypass rules for the remote service without applying them to local IPC.
            if bypass.split(';').any(|s| {
                let rule = s.trim();
                rule == "*"
                    || app == crate::models::CHATGPT
                        && (rule.eq_ignore_ascii_case("chatgpt.com")
                            || rule.eq_ignore_ascii_case("*.chatgpt.com"))
                    || app == crate::models::CLAUDE
                        && (rule.eq_ignore_ascii_case("claude.ai")
                            || rule.eq_ignore_ascii_case("*.claude.ai"))
            }) {
                return Ok(None);
            }
            let address = if server.contains('=') {
                server
                    .split(';')
                    .filter_map(|s| s.split_once('='))
                    .find(|(scheme, _)| scheme.trim().eq_ignore_ascii_case("https"))
                    .map(|(_, address)| address.trim().to_string())
                    .ok_or_else(|| Error::new("系统未配置 HTTPS 固定代理，请手动指定。"))?
            } else {
                server
            };
            let address = if address.contains("://") {
                address
            } else {
                format!("http://{address}")
            };
            validate(&ProxyConfig {
                mode: "manual".into(),
                url: address.clone(),
            })?;
            Ok(Some(address.trim_end_matches('/').into()))
        },
    }
}
pub fn check(proxy: &ProxyConfig) -> Result<serde_json::Value> {
    check_for_app(proxy, crate::models::CHATGPT)
}

pub(crate) fn check_for_app(proxy: &ProxyConfig, app: &str) -> Result<serde_json::Value> {
    require(crate::models::PROFILE_APPS.contains(&app), "应用类型无效。")?;
    let address = resolve_for_app(proxy, app)?;
    if let Some(url) = &address {
        let uri = manual_address(url)?;
        let addresses = (
            uri.host_str().unwrap(),
            uri.port_or_known_default().unwrap_or(80),
        )
            .to_socket_addrs()?;
        let mut connected = false;
        for endpoint in addresses {
            if TcpStream::connect_timeout(&endpoint, Duration::from_secs(3)).is_ok() {
                connected = true;
                break;
            }
        }
        require(connected, "代理 TCP 端口不可达。")
            .map_err(|error| error.with_message_key("native.proxyUnreachable"))?;
    }
    let (key, message) = if address.is_some() {
        (
            "native.proxyReachable",
            "代理 TCP 端口可达。应用登录和业务连接需在对应实例验证。",
        )
    } else {
        (
            "native.proxyDirect",
            "当前配置为直连。应用登录和业务连接需在对应实例验证。",
        )
    };
    Ok(serde_json::json!({ "address": address, "message": message, "messageKey": key }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_proxies_keep_legacy_hosts_and_ipv6_when_resolved() {
        for address in [
            "http://proxy.example:7890",
            "http://[::1]:80",
            "http://127.0.0.1:65535",
        ] {
            let proxy = ProxyConfig {
                mode: "manual".into(),
                url: format!("{address}/"),
            };
            assert_eq!(resolve(&proxy).unwrap().as_deref(), Some(address));
        }
        for address in [
            "http://[::1]:65536",
            "http://proxy.example:80?query",
            "http://proxy.example/#fragment",
        ] {
            assert!(manual_address(address).is_err());
        }
    }

    #[test]
    fn launch_status_uses_only_the_saved_launch_and_ignores_unused_urls() {
        let mut record = RuntimeRecord::default();
        let mut configured = ProxyConfig {
            mode: "manual".into(),
            url: "http://[::1]:80".into(),
        };
        assert_eq!(
            launch_status(&configured, true, true, &record),
            (true, None)
        );
        assert_eq!(
            launch_status(&configured, true, false, &record),
            (false, None)
        );
        assert_eq!(
            launch_status(&configured, false, true, &record),
            (false, None)
        );
        record.proxy = Some(configured.url.clone());
        record.applied_proxy = Some(configured.clone());
        assert_eq!(
            launch_status(&configured, false, true, &record),
            (false, Some("manual".into()))
        );
        configured.url = "http://proxy.local".into();
        assert!(launch_status(&configured, false, true, &record).0);
        configured.mode = "system".into();
        record.proxy = None;
        record.applied_proxy = Some(configured.clone());
        configured.url.clear();
        assert_eq!(
            launch_status(&configured, true, true, &record),
            (false, Some("system".into()))
        );
        assert_eq!(
            launch_status(&configured, false, true, &record),
            (false, Some("direct".into()))
        );
    }
}
