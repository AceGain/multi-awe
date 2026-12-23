# CLI protocol 1

Use `mawe <group> <verb> --help` or `mawe schema --json`. A required instance ID is positional. Other fields use --kebab-case names. All results in JSON mode have schemaVersion, requestId, ok and either data or error. Use --timeout 1..300 (seconds, default 30). Commands marked confirm or form in capabilities need --interactive for execution. Keep the manager running for previews.

| Group | Commands and arguments |
|---|---|
| Inventory | instance list [--app chatgpt / antigravity / claude], instance get ID, status, process list [--profile ID], logs [--limit 1..80] [--request-id UUID], doctor |
| Lifecycle | instance start / stop / restart / force-stop ID [--wait], instance focus / appearance ID |
| Records | instance create --app APP --name NAME [--color HEX] [--note TEXT], instance attach with the same fields plus --root ABSOLUTE, instance edit ID [--name NAME] [--color HEX] [--note TEXT], instance reorder --ids CSV, instance remove ID |
| Sources | source list / discover, source review --apps CSV, source show / hide --app APP, source set-root --app APP --root ABSOLUTE_OR_auto |
| Settings | config get / reset / restore, config set [--theme auto/light/dark] [--locale en-US/zh-CN/zh-TW] [--close-behavior tray/exit] [--default-root ABSOLUTE] [--default-proxy MODE] [--url URL] |
| Network | proxy get / test ID, proxy set ID --mode system/direct/manual [--url http://host:port]. Only manual uses a URL. Never supply credentials. |
| Desktop | shortcut create ID [--name NAME] [--replace true], folder open --target logs/data/profile [--profile ID], manager open [--profile ID], manager exit |
| Maintenance | maintenance status, maintenance configure --interval-days DAYS --ids CSV, maintenance run ID |
| Migration | migration import, migration export ID, migration update-login ID. The manager handles all form fields. |
| Codex | codex list ID, codex open ID --thread UUID, codex new ID. Only independent ChatGPT profiles support this. |

CSV is a comma-separated replacement list. For maintenance, none disables the schedule for all profiles. Reorder requires all current IDs. Config changes to defaults affect future instances.
