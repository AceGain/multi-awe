use clap::{Arg, ArgAction, Command};
use mawe_protocol::{pipe::Endpoint, *};
use serde_json::{Value, json};
use std::{process::ExitCode, time::Duration};

fn parser() -> Command {
    let mut cli = Command::new("mawe")
        .about("Control local MultiAWE instances. Use schema for command fields.")
        .subcommand_required(true);
    for (flag, help) in [
        ("json", "Write one JSON document"),
        (
            "dry-run",
            "Preview without starting the manager or applying changes",
        ),
        ("interactive", "Allow confirmation in MultiAWE"),
        ("no-start", "Require a running manager"),
        ("wait", "Wait for the requested lifecycle state"),
    ] {
        cli = cli.arg(
            Arg::new(flag)
                .long(flag)
                .help(help)
                .global(true)
                .action(ArgAction::SetTrue),
        );
    }
    cli = cli.arg(
        Arg::new("timeout")
            .long("timeout")
            .global(true)
            .default_value("30")
            .value_parser(clap::value_parser!(u32).range(1..=300))
            .help("Deadline in seconds (1–300)"),
    );
    for name in ["version", "schema", "capabilities"] {
        cli = cli.subcommand(Command::new(name))
    }
    cli = cli.subcommand(
        Command::new("skill")
            .subcommand_required(true)
            .subcommand(Command::new("path")),
    );
    for s in COMMANDS {
        let mut names = s.command.split(' ');
        let group = names.next().unwrap();
        let sub = names.next();
        let mut cmd = Command::new(sub.unwrap_or(group)).about(format!("{:?}", s.policy));
        for (field, required) in s.fields() {
            let arg = Arg::new(field).required(required);
            cmd = cmd.arg(if field == "id" { arg } else { arg.long(field) });
        }
        if sub.is_some() {
            if let Some(parent) = cli.find_subcommand_mut(group) {
                *parent = parent.clone().subcommand(cmd)
            } else {
                cli = cli.subcommand(
                    Command::new(group)
                        .subcommand_required(true)
                        .subcommand(cmd),
                )
            }
        } else {
            cli = cli.subcommand(cmd)
        }
    }
    cli
}
fn unavailable() -> Failure {
    fail(
        "UNAVAILABLE",
        "Start the matching MultiAWE manager in this Windows session.",
    )
}
async fn remote(call: &Call, no_start: bool) -> Result<Value> {
    let ep = Endpoint::local().map_err(|_| unavailable())?;
    let mut launched = false;
    let mut pipe = loop {
        match ep.connect() {
            Ok(p) => break p,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if no_start || call.dry_run {
                    return Err(unavailable());
                }
                if !launched {
                    ep.start_manager().map_err(|_| unavailable())?;
                    launched = true;
                }
            }
            Err(e) if e.raw_os_error() == Some(231) => {}
            Err(_) => return Err(unavailable()),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    let unknown = || {
        fail(
            "UNKNOWN_OUTCOME",
            "Connection closed. Check status and the request ID before retrying.",
        )
    };
    send(&mut pipe, call, MAX_REQUEST)
        .await
        .map_err(|_| unknown())?;
    let bytes = receive(&mut pipe, MAX_REPLY).await.map_err(|_| unknown())?;
    let mut response: Value = serde_json::from_slice(&bytes).map_err(|_| unknown())?;
    if response["requestId"] != call.request_id || response["schemaVersion"] != VERSION {
        return Err(unknown());
    }
    if response["ok"] == true {
        Ok(response["data"].take())
    } else {
        Err(serde_json::from_value(response["error"].take()).map_err(|_| unknown())?)
    }
}
async fn run(id: &str, m: clap::ArgMatches) -> Result<Value> {
    let (name, sub) = m.subcommand().ok_or_else(invalid)?;
    let (command, options) = if let Some((leaf, opts)) = sub.subcommand() {
        (format!("{name} {leaf}"), opts)
    } else {
        (name.to_owned(), sub)
    };
    match command.as_str() {
        "version" => return Ok(json!({"version":env!("CARGO_PKG_VERSION"),"protocol":VERSION})),
        "schema" => return Ok(schema()),
        "capabilities" => {
            return Ok(
                json!({"commands":COMMANDS,"connected":Endpoint::local().and_then(|e|e.connect()).is_ok(),"protocol":VERSION}),
            );
        }
        "skill path" => {
            let exe = std::env::current_exe().map_err(|_| unavailable())?;
            let path = exe
                .parent()
                .and_then(|dir| dir.parent())
                .ok_or_else(unavailable)?
                .join("skills")
                .join("multiawe");
            if !path.join("SKILL.md").is_file() {
                return Err(fail("NOT_FOUND", "Missing SKILL.md"));
            }
            return Ok(json!({"path":path}));
        }
        _ => {}
    }
    let spec = COMMANDS
        .iter()
        .find(|s| s.command == command)
        .ok_or_else(invalid)?;
    let args = spec
        .fields()
        .filter_map(|(k, _)| options.get_one::<String>(k).map(|v| (k.into(), v.clone())))
        .collect();
    let call = Call {
        schema_version: VERSION,
        request_id: id.into(),
        command,
        args,
        interactive: m.get_flag("interactive"),
        dry_run: m.get_flag("dry-run"),
        wait: m.get_flag("wait"),
        timeout: *m.get_one("timeout").unwrap(),
    };
    call.validate()?;
    if serde_json::to_vec(&call).unwrap().len() > MAX_REQUEST {
        return Err(invalid());
    }
    tokio::time::timeout(
        Duration::from_secs(call.timeout.into()),
        remote(&call, m.get_flag("no-start")),
    )
    .await
    .map_err(|_| {
        fail(
            "TIMEOUT",
            "Deadline reached. Check the request ID and target state before retrying.",
        )
    })?
}
#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let id = request_id();
    let json = std::env::args_os().any(|a| a == "--json");
    let result = match parser().try_get_matches() {
        Ok(m) => run(&id, m).await,
        Err(e) if !json => {
            let _ = e.print();
            return ExitCode::from(e.exit_code() as u8);
        }
        Err(e) if !e.use_stderr() => Ok(json!({"help":e.to_string()})),
        Err(_) => Err(invalid()),
    };
    let code = result.as_ref().err().map_or(0, Failure::exit);
    if json {
        println!("{}", reply(&id, result))
    } else {
        match result {
            Ok(v) if v.get("path").is_some() => println!("{}", v["path"].as_str().unwrap()),
            Ok(v) => println!("{v:#}"),
            Err(e) => eprintln!("{}: {} ({id})", e.code, e.message),
        }
    }
    ExitCode::from(code)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_commands_parse() {
        parser().debug_assert();
        for spec in COMMANDS {
            let mut args = vec!["mawe".to_owned()];
            args.extend(spec.command.split_whitespace().map(str::to_string));
            for (key, must) in spec.fields() {
                if must {
                    if key != "id" {
                        args.push(format!("--{key}"))
                    }
                    args.push("value".into())
                }
            }
            args.push("--json".into());
            assert!(
                parser()
                    .try_get_matches_from(args)
                    .unwrap()
                    .get_flag("json")
            );
        }
    }
}
