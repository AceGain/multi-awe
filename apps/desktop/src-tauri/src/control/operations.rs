use mawe_protocol::{Call, Result, fail, invalid};
use multi_awe_engine::{Request, models::*, storage};
use serde_json::{Value, json};
use std::path::Path;

pub enum Action {
    Engine(Box<Request>),
    Migration(&'static str),
    Open,
    Exit,
    Chats,
    Thread(Option<uuid::Uuid>),
}
pub fn target<'a>(c: &Call, cfg: &'a Config) -> Result<Option<&'a Profile>> {
    c.get("id")
        .or(c.get("profile"))
        .map(|id| {
            cfg.profiles
                .iter()
                .find(|p| p.id == id)
                .ok_or_else(|| fail("NOT_FOUND", "Unknown instance ID."))
        })
        .transpose()
}
fn list(s: &str) -> Vec<String> {
    if s == "none" {
        vec![]
    } else {
        s.split(',').map(String::from).collect()
    }
}
fn proxy(mode: &str, c: &Call) -> Result<ProxyConfig> {
    let proxy = ProxyConfig {
        mode: mode.into(),
        url: c.arg("url").into(),
    };
    if (mode == "manual") != c.get("url").is_some() {
        return Err(invalid());
    }
    multi_awe_engine::proxy::validate(&proxy).map_err(|_| invalid())?;
    Ok(proxy)
}
fn save(profile: ProfileInput, id: Option<String>) -> Result<Request> {
    storage::validate_profile(&profile).map_err(|_| invalid())?;
    Ok(Request::SaveProfile { profile, id })
}
pub fn plan(c: &Call, cfg: &Config, plan_revision: u32) -> Result<Action> {
    let p = target(c, cfg)?;
    let profile = || p.ok_or_else(invalid);
    let id = c.arg("id").to_owned();
    let app = c.arg("app").to_owned();
    let root = c.arg("root").to_owned();
    let command = c.command.as_str();
    use Request::*;
    Ok(Action::Engine(Box::new(match command {
        "instance list" | "instance get" | "status" | "process list" => Snapshot,
        "doctor" | "source list" => Bootstrap,
        "logs" => {
            if c.get("limit")
                .is_some_and(|x| !matches!(x.parse::<usize>(), Ok(1..=80)))
            {
                return Err(invalid());
            }
            Logs
        }
        "instance start" => Start { id },
        "instance stop" => Stop { id },
        "instance restart" => Restart { id },
        "instance focus" => Focus { id },
        "instance force-stop" => ForceStop { id },
        "instance appearance" => ApplyAppearance { id },
        "instance remove" => RemoveProfile { id },
        "instance reorder" => {
            let ids = list(c.arg("ids"));
            if ids.len() != cfg.profiles.len() || !cfg.profiles.iter().all(|p| ids.contains(&p.id))
            {
                return Err(invalid());
            }
            ReorderProfiles { ids }
        }
        "instance create" | "instance attach" => {
            let attach = command == "instance attach";
            if attach && !Path::new(&root).is_absolute() {
                return Err(invalid());
            }
            save(
                ProfileInput {
                    app,
                    name: c.arg("name").into(),
                    note: c.arg("note").into(),
                    color: c
                        .get("color")
                        .unwrap_or(multi_awe_engine::profiles::defaults::CLI_COLOR)
                        .into(),
                    source: if attach { "imported" } else { "managed" }.into(),
                    root,
                    proxy: cfg.settings.default_proxy.clone(),
                },
                None,
            )?
        }
        "instance edit" | "proxy set" => {
            let mut value = profile()?.input.clone();
            if c.args.len() < 2 {
                return Err(invalid());
            }
            if let Some(name) = c.get("name") {
                value.name = name.into()
            }
            if let Some(note) = c.get("note") {
                value.note = note.into()
            }
            if let Some(color) = c.get("color") {
                value.color = color.into()
            }
            if let Some(mode) = c.get("mode") {
                value.proxy = proxy(mode, c)?
            }
            save(value, Some(id))?
        }
        "proxy test" => CheckProxy {
            proxy: profile()?.proxy.clone(),
            app: Some(profile()?.app.clone()),
        },
        "proxy get" | "config get" => Bootstrap,
        "config reset" => ResetSettings,
        "config restore" => Restore,
        "config set" => {
            if c.args.is_empty() || c.get("url").is_some() && c.get("default-proxy").is_none() {
                return Err(invalid());
            }
            let mut s = cfg.settings.clone();
            if let Some(t) = c.get("theme") {
                s.theme = t.into()
            }
            if let Some(t) = c.get("close-behavior") {
                s.close_behavior = t.into()
            }
            if let Some(t) = c.get("locale") {
                s.locale = serde_json::from_value(json!(t)).map_err(|_| invalid())?
            }
            if let Some(t) = c.get("default-root") {
                s.default_root = t.into()
            }
            if let Some(t) = c.get("default-proxy") {
                s.default_proxy = proxy(t, c)?
            }
            storage::validate_settings(&s).map_err(|_| invalid())?;
            SaveSettings { settings: s }
        }
        "source discover" => DiscoverSources,
        "source review" => {
            let selected = list(c.arg("apps"));
            if selected.iter().any(|a| !PROFILE_APPS.contains(&a.as_str())) {
                return Err(invalid());
            }
            ReviewSources { selected }
        }
        "source show" | "source hide" => SetSourceVisible {
            app,
            visible: command == "source show",
        },
        "source set-root" => {
            if root != "auto" && !Path::new(&root).is_absolute() {
                return Err(invalid());
            }
            SetInstallationRoot {
                app,
                root: (root != "auto").then_some(root),
            }
        }
        "maintenance status" => GetSessionMaintenance,
        "maintenance configure" => {
            let enabled_ids = list(c.arg("ids"));
            if !matches!(
                c.arg("interval-days").parse::<u8>(),
                Ok(1..=MAINTENANCE_DAYS_MAX)
            ) {
                return Err(invalid());
            }
            if !enabled_ids
                .iter()
                .all(|id| cfg.profiles.iter().any(|p| &p.id == id))
            {
                return Err(invalid());
            }
            SetSessionMaintenance {
                plan_revision,
                interval_days: c.arg("interval-days").parse().map_err(|_| invalid())?,
                enabled_ids,
            }
        }
        "maintenance run" => RunSessionMaintenance {
            id: profile()?.id.clone(),
        },
        "shortcut create" => {
            let name = c.get("name").unwrap_or(&profile()?.name).to_owned();
            if name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
                || name.ends_with(['.', ' '])
            {
                return Err(invalid());
            }
            Shortcut {
                id,
                name,
                replace: c.arg("replace") == "true",
            }
        }
        "folder open" => {
            let target = c.arg("target");
            if !matches!(target, "profile" | "logs" | "data")
                || (target == "profile") != p.is_some()
            {
                return Err(invalid());
            }
            OpenFolder {
                target: target.into(),
                id: p.map(|p| p.id.clone()),
            }
        }
        "manager open" => return Ok(Action::Open),
        "manager exit" => return Ok(Action::Exit),
        "migration export" => return Ok(Action::Migration("export")),
        "migration import" => return Ok(Action::Migration("import")),
        "migration update-login" => return Ok(Action::Migration("updateLogin")),
        "codex list" | "codex open" | "codex new" => {
            if profile()?.app != CHATGPT || profile()?.source == "default" {
                return Err(fail(
                    "UNSUPPORTED",
                    "Requires an independent ChatGPT instance.",
                ));
            }
            return Ok(match command {
                "codex list" => Action::Chats,
                "codex new" => Action::Thread(None),
                _ => Action::Thread(Some(c.arg("thread").parse().map_err(|_| invalid())?)),
            });
        }
        _ => return Err(invalid()),
    })))
}

// Explicit projections: never forward engine results, log messages, credentials or profile roots.
pub fn project(c: &Call, cfg: &Config, v: Value) -> Result<Value> {
    let rows = |field: &str| v.get(field).and_then(Value::as_array).into_iter().flatten();
    let revision = cfg.revision;
    Ok(match c.command.as_str() {
        "instance list" | "instance get" | "status" | "process list" => {
            if v.get("configRevision").is_some_and(|r| r != revision) {
                return Err(fail("CONFLICT", "Inventory changed. Query again."));
            }
            let mut profiles = vec![];
            for p in &cfg.profiles {
                if c.get("app").is_some_and(|a| p.app != a)
                    || c.get("id")
                        .or(c.get("profile"))
                        .is_some_and(|id| p.id != id)
                {
                    continue;
                }
                let r = rows("profiles")
                    .find(|x| x["id"] == p.id)
                    .unwrap_or(&Value::Null);
                profiles.push(json!({
                    "id":p.id, "name":p.name, "app":p.app, "source":p.source, "color":p.color,
                    "state":r["state"], "mainPid":r["mainPid"], "visible":r["visible"],
                    "startedAt":r["startedAt"]
                }));
            }
            let mut data = json!({
                "revision":revision, "sampledAt":v["sampledAt"],
                "instances":profiles
            });
            if matches!(c.command.as_str(), "status" | "process list") {
                data["processes"] = Value::Array(
                    rows("processes")
                        .filter(|x| profiles.iter().any(|p| x["profileId"] == p["id"]))
                        .map(|x| {
                            json!({
                                "profileId":x["profileId"], "pid":x["pid"], "role":x["role"],
                                "memory":x["memory"], "cpu":x["cpu"]
                            })
                        })
                        .collect(),
                );
            }
            data
        }
        "source list" | "source review" | "source discover" | "source hide" | "source show"
        | "source set-root" | "doctor" => {
            let sources:Vec<_>=rows("sources").map(|x|json!({"app":x["app"],"hidden":x["hidden"],"pending":x["pending"],"issue":x["issue"]})).collect();
            json!({"revision":v["config"]["revision"],"sources":sources,"managerVersion":env!("CARGO_PKG_VERSION")})
        }
        "logs" => {
            let entries: Vec<_> = v
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| {
                    let report = x["action"] == "cli";
                    let mut data =
                        json!({"time":x["time"],"profileId":x["profileId"],"action":x["action"]});
                    if report {
                        let mut parts = x["message"].as_str()?.splitn(3, '|');
                        data["requestId"] = json!(parts.next()?);
                        data["command"] = json!(parts.next()?);
                        data["outcome"] = json!(parts.next()?);
                    }
                    if c.get("request-id")
                        .is_some_and(|id| data["requestId"] != id)
                    {
                        return None;
                    }
                    Some(data)
                })
                .take(c.arg("limit").parse().unwrap_or(20))
                .collect();
            json!({"entries":entries})
        }
        "config get" => {
            json!({"revision":revision,"theme":cfg.settings.theme,"locale":cfg.settings.locale,"closeBehavior":cfg.settings.close_behavior,"defaultProxy":cfg.settings.default_proxy.mode})
        }
        "proxy get" => json!({"mode":target(c,cfg)?.ok_or_else(invalid)?.proxy.mode}),
        "proxy test" => json!({"result":v["messageKey"]}),
        "maintenance status" | "maintenance configure" | "maintenance run" => {
            let profiles: Vec<_> = rows("profiles")
                .map(|x| json!({"id":x["id"],"status":x["status"],"lastTrigger":x["lastTrigger"],"lastAttemptAt":x["lastAttemptAt"],"nextDueAt":x["nextDueAt"]}))
                .collect();
            json!({"enabled":v["enabled"],"autoBackup":v["autoBackup"],"intervalDays":v["intervalDays"],"enabledIds":v["enabledIds"],"profiles":profiles})
        }
        "instance create" | "instance attach" | "instance edit" | "proxy set" => {
            json!({"id":v["profile"]["id"],"revision":v["config"]["revision"]})
        }
        _ => json!({"accepted":true,"id":c.get("id")}),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use mawe_protocol::{Policy, request_id};
    fn config() -> Config {
        serde_json::from_value(json!({"version":1,"revision":3,"settings":{"defaultRoot":"C:/secret","defaultProxy":{"mode":"system","url":""},"closeBehavior":"tray","theme":"auto"},
 "profiles":[{"app":"chatgpt","name":"工作","id":"a","createdAt":"","note":"private","color":"#abcd00","source":"managed","root":"C:/secret","proxy":{"mode":"direct","url":""}}]})).unwrap()
    }
    fn call(command: &str, args: &[(&str, &str)]) -> Call {
        Call {
            command: command.into(),
            request_id: request_id(),
            schema_version: 1,
            interactive: false,
            timeout: 10,
            wait: false,
            dry_run: false,
            args: args
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        }
    }
    #[test]
    fn maintenance_status_reports_trigger_and_timestamp_without_private_details() {
        let value = project(
            &call("maintenance status", &[]),
            &config(),
            json!({"profiles":[
                {"id":"a","lastTrigger":"manual","lastAttemptAt":"2026-01-01T00:00:00Z","message":"private"},
                {"id":"b","lastTrigger":"automatic"},
                {"id":"c"}
            ]}),
        ).unwrap();
        let profiles = &value["profiles"];
        assert_eq!(profiles[0]["lastTrigger"], "manual");
        assert_eq!(profiles[0]["lastAttemptAt"], "2026-01-01T00:00:00Z");
        assert_eq!(profiles[1]["lastTrigger"], "automatic");
        assert!(profiles[2]["lastTrigger"].is_null());
        assert!(profiles[0].get("message").is_none());
    }
    #[test]
    fn claude_supports_manual_and_scheduled_maintenance() {
        let mut cfg = config();
        cfg.profiles[0].app = CLAUDE.into();
        for request in [
            call("maintenance run", &[("id", "a")]),
            call(
                "maintenance configure",
                &[("interval-days", "3"), ("ids", "a")],
            ),
        ] {
            assert!(matches!(plan(&request, &cfg, 0), Ok(Action::Engine(_))));
        }
    }
    #[test]
    fn maintenance_configure_pins_the_revision_seen_before_approval() {
        let c = call(
            "maintenance configure",
            &[("interval-days", "7"), ("ids", "a")],
        );
        let Action::Engine(request) = plan(&c, &config(), 23).unwrap() else {
            panic!()
        };
        assert!(matches!(
            *request,
            Request::SetSessionMaintenance {
                plan_revision: 23,
                interval_days: 7,
                ..
            }
        ));
    }
    #[test]
    fn invalid_inputs_cannot_reach_the_engine() {
        for c in [
            call("raw", &[]),
            call("instance stop", &[]),
            call("migration export", &[("id", "a"), ("password", "unsafe")]),
            call("instance start", &[("id", "a"), ("pid", "42")]),
            call(
                "proxy set",
                &[
                    ("id", "a"),
                    ("mode", "manual"),
                    ("url", "http://user:pw@example.com"),
                ],
            ),
        ] {
            assert!(c.validate().is_err())
        }
        let cfg = config();
        for c in [
            call("instance edit", &[("id", "a"), ("color", "red")]),
            call("instance remove", &[("id", "missing")]),
            call("instance reorder", &[("ids", "a,a")]),
            call(
                "maintenance configure",
                &[("interval-days", "99"), ("ids", "a")],
            ),
            call("shortcut create", &[("id", "a"), ("name", "../shortcut")]),
        ] {
            assert!(plan(&c, &cfg, 0).is_err())
        }
    }
    #[test]
    fn edit_is_a_patch_and_migration_is_local() {
        let cfg = config();
        let c = call("instance edit", &[("id", "a"), ("name", "Renamed")]);
        assert_eq!(c.validate().unwrap().policy, Policy::Confirm);
        let Action::Engine(req) = plan(&c, &cfg, 0).unwrap() else {
            panic!()
        };
        let Request::SaveProfile { profile, .. } = *req else {
            panic!()
        };
        assert_eq!(profile.name, "Renamed");
        assert_eq!(profile.root, "C:/secret");
        assert_eq!(profile.note, "private");
        for (command, kind) in [
            ("migration export", "export"),
            ("migration update-login", "updateLogin"),
        ] {
            let c = call(command, &[("id", "a")]);
            assert_eq!(c.validate().unwrap().policy, Policy::Form);
            assert!(matches!(plan(&c, &cfg, 0), Ok(Action::Migration(actual)) if actual == kind));
        }
    }
    #[test]
    fn reports_project_only_public_fields() {
        let cfg = config();
        let snapshot = json!({
            "profiles": [{"id":"a","state":"running","error":"private","appliedProxy":"private"}],
            "processes": [
                {"pid":3,"profileId":"a","role":"main","cpu":1.5,"memory":1024,"command":"private"},
                {"pid":42,"profileId":null}
            ]
        });
        let report = project(&call("status", &[]), &cfg, snapshot.clone()).unwrap();
        assert_eq!(
            report["processes"],
            json!([{"pid":3,"profileId":"a","role":"main","cpu":1.5,"memory":1024}])
        );
        assert_eq!(report["instances"][0]["state"], "running");
        assert_eq!(
            project(&call("process list", &[]), &cfg, snapshot).unwrap(),
            report
        );
        let logs = project(
            &call("logs", &[]),
            &cfg,
            json!([{"message":"private","action":"start"}]),
        )
        .unwrap();
        for v in [
            report,
            logs,
            project(&call("config get", &[]), &cfg, Value::Null).unwrap(),
        ] {
            assert!(!v.to_string().contains("private"));
            assert!(!v.to_string().contains("secret"));
        }
    }

    #[test]
    fn public_actions_round_trip_through_the_engine_without_deleting_data() {
        let directory = tempfile::tempdir().unwrap();
        let engine = multi_awe_engine::Engine::new(
            directory.path().join("manager"),
            std::env::current_exe().unwrap(),
        )
        .unwrap();
        let root = directory.path().join("profiles");
        let run = |cmd: &str, args: &[(&str, &str)]| {
            let cfg = engine.storage.read().unwrap();
            let c = call(cmd, args);
            assert_eq!(c.validate().unwrap().policy, Policy::Confirm);
            let Action::Engine(request) = plan(&c, &cfg, 0).unwrap() else {
                panic!()
            };
            let response = engine
                .execute_checked(*request, Some(cfg.revision))
                .unwrap();
            project(&c, &cfg, response).unwrap()
        };
        run("config set", &[("default-root", root.to_str().unwrap())]);
        let created = run(
            "instance create",
            &[("app", "chatgpt"), ("name", "临时测试 A")],
        );
        let id = created["id"].as_str().unwrap();
        let marker = root.join(id).join("keep.txt");
        std::fs::write(&marker, b"preserve").unwrap();
        run("instance edit", &[("id", id), ("name", "Renamed")]);
        run("proxy set", &[("id", id), ("mode", "direct")]);
        let saved = engine.storage.read().unwrap();
        assert_eq!(saved.profiles[0].name, "Renamed");
        assert_eq!(saved.profiles[0].proxy.mode, "direct");
        run("instance remove", &[("id", id)]);
        assert!(engine.storage.read().unwrap().profiles.is_empty());
        assert_eq!(std::fs::read(marker).unwrap(), b"preserve");
    }
}
