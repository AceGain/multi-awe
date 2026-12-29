use crate::{
    error::{Error, Result, require},
    models::*,
    platform::windows::paths,
};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
pub struct Storage {
    pub data: PathBuf,
}
impl Storage {
    pub fn new(data: PathBuf) -> Result<Self> {
        fs::create_dir_all(&data)?;
        Ok(Self { data })
    }
    pub fn lock(&self) -> Result<File> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.data.join("engine.lock"))?;
        file.lock()?;
        Ok(file)
    }
    pub fn default_profile_root(&self) -> PathBuf {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| self.data.clone())
            .join("MultiAWE")
            .join("Profiles")
    }
    pub(crate) fn default_settings(&self) -> Settings {
        Settings {
            default_root: paths::path_string(&self.default_profile_root()),
            default_proxy: ProxyConfig {
                mode: "system".into(),
                url: String::new(),
            },
            close_behavior: "tray".into(),
            theme: "auto".into(),
            locale: Locale::default(),
        }
    }
    pub fn read(&self) -> Result<Config> {
        let path = self.data.join("config.json");
        if !path.exists() {
            return Ok(Config {
                version: 1,
                revision: 0,
                profiles: Vec::new(),
                sources: Some(SourcePreferences::default()),
                settings: self.default_settings(),
            });
        }
        self.read_config(&path).map_err(|_| Error {
            code: "CONFIG_CORRUPT".into(),
            message: "配置无法读取，请从备份恢复。原文件将被保留。".into(),
            message_key: Some("native.configCorrupt"),
            backup_available: self.data.join("config.backup.json").is_file(),
        })
    }
    fn read_config(&self, path: &Path) -> Result<Config> {
        let mut config: Config = read_json(path)?;
        // Retired profiles must not block loading or validating the remaining profiles.
        config.profiles.retain(|profile| profile.app != "opencode");
        normalize_config_paths(&mut config);
        validate_config_at(&config, Some(&self.data))?;
        Ok(config)
    }
    pub fn save(&self, config: &mut Config) -> Result<()> {
        normalize_config_paths(config);
        validate_config_at(config, Some(&self.data))?;
        config.revision = config
            .revision
            .checked_add(1)
            .ok_or_else(|| Error::new("配置版本计数超出范围。"))?;
        write_json(
            &self.data.join("config.json"),
            config,
            Some(&self.data.join("config.backup.json")),
        )
    }
    pub fn restore(&self) -> Result<Config> {
        let backup = self.read_config(&self.data.join("config.backup.json"))?;
        let path = self.data.join("config.json");
        if path.is_file() {
            fs::copy(
                &path,
                self.data
                    .join(format!("config.corrupt-{}.json", uuid::Uuid::new_v4())),
            )?;
        }
        write_json(&path, &backup, None)?;
        Ok(backup)
    }
    pub fn runtime(&self, id: &str) -> RuntimeRecord {
        if uuid::Uuid::parse_str(id).is_err() {
            return RuntimeRecord::default();
        }
        read_json::<RuntimeRecord>(&self.runtime_path(id)).unwrap_or_default()
    }
    fn runtime_path(&self, id: &str) -> PathBuf {
        self.data.join("runtime").join(format!("{id}.json"))
    }
    pub fn write_runtime(&self, id: &str, record: &RuntimeRecord) -> Result<()> {
        require(uuid::Uuid::parse_str(id).is_ok(), "实例 ID 无效。")?;
        let path = self.runtime_path(id);
        write_json(&path, record, None)
            .map_err(|e| Error::new(format!("无法保存实例运行状态 {}：{e}", path.display())))
    }
}

// Older versions stored a mixed separator in the default root.
fn normalize_config_paths(config: &mut Config) {
    paths::normalize_separators(&mut config.settings.default_root);
    for profile in &mut config.profiles {
        paths::normalize_separators(&mut profile.root);
    }
    if let Some(sources) = &mut config.sources {
        for root in sources.roots.values_mut() {
            paths::normalize_separators(root);
        }
    }
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let bytes = fs::read(path)?;
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
    Ok(serde_json::from_slice(bytes)?)
}
pub fn write_json(path: &Path, value: &impl serde::Serialize, backup: Option<&Path>) -> Result<()> {
    fs::create_dir_all(path.parent().unwrap())?;
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        file.write_all(&serde_json::to_vec_pretty(value)?)?;
        file.sync_all()?;
        drop(file);
        paths::replace(&temp, path, backup)
    })();
    if temp.exists() {
        let _ = fs::remove_file(&temp);
    }
    result
}
pub fn validate_profile(input: &ProfileInput) -> Result<()> {
    require(PROFILE_APPS.contains(&input.app.as_str()), "应用类型无效。")?;
    require(
        !input.name.trim().is_empty()
            && input.name.chars().count() <= PROFILE_NAME_LIMIT
            && !input.name.chars().any(char::is_control),
        "名称须为 1 到 40 个字符，不能含控制字符。",
    )?;
    require(
        input.note.chars().count() <= PROFILE_NOTE_LIMIT,
        "备注最多 200 字。",
    )?;
    require(
        input.color.len() == 7
            && input.color.starts_with('#')
            && input.color[1..].bytes().all(|c| c.is_ascii_hexdigit()),
        "请输入六位 HEX 颜色。",
    )?;
    require(
        ["default", "managed", "imported"].contains(&input.source.as_str()),
        "实例来源无效。",
    )?;
    crate::proxy::validate(&input.proxy)
}
pub fn validate_settings(settings: &Settings) -> Result<()> {
    require(
        Path::new(&settings.default_root).is_absolute() && !settings.default_root.contains('"'),
        "请选择绝对路径作为默认资料位置。",
    )
    .map_err(|error| error.with_message_key("native.absoluteDefaultRoot"))?;
    require(
        ["tray", "exit"].contains(&settings.close_behavior.as_str())
            && ["auto", "light", "dark"].contains(&settings.theme.as_str()),
        "设置值无效。",
    )?;
    crate::proxy::validate(&settings.default_proxy)
}
pub fn validate_config(config: &Config) -> Result<()> {
    validate_config_at(config, None)
}
fn validate_config_at(config: &Config, data: Option<&Path>) -> Result<()> {
    require(config.version == 1, "不支持的配置版本。")?;
    let mut ids = HashSet::new();
    let mut defaults = HashSet::new();
    for profile in &config.profiles {
        require(
            uuid::Uuid::parse_str(&profile.id).is_ok() && ids.insert(profile.id.clone()),
            "实例 ID 无效或重复。",
        )?;
        validate_profile(profile)?;
        if profile.source == "default" {
            require(
                defaults.insert(&profile.app),
                "同一应用的系统默认实例重复。",
            )?;
            require(
                profile.root.is_empty(),
                "系统默认实例不能指定独立资料位置。",
            )?;
        } else {
            validate_root_at(profile, config, data)?;
        }
    }
    if let Some(sources) = &config.sources {
        require(
            sources
                .hidden
                .iter()
                .chain(&sources.pending)
                .all(|app| PROFILE_APPS.contains(&app.as_str()))
                && sources.roots.iter().all(|(app, root)| {
                    matches!(app.as_str(), CLAUDE | ANTIGRAVITY) && Path::new(root).is_absolute()
                }),
            "源实例配置无效。",
        )?;
        for (_, profile) in &sources.archived {
            validate_profile(profile)?;
            require(
                profile.source == "default"
                    && profile.root.is_empty()
                    && sources.hidden.contains(&profile.app)
                    && defaults.insert(&profile.app)
                    && uuid::Uuid::parse_str(&profile.id).is_ok()
                    && ids.insert(profile.id.clone()),
                "隐藏的源实例配置无效。",
            )?;
        }
    }
    validate_settings(&config.settings)
}
pub fn validate_root(
    profile: &Profile,
    config: &Config,
    data: &Path,
    new: bool,
) -> Result<PathBuf> {
    let root = validate_root_at(profile, config, Some(data))?;
    if new {
        for source in [
            paths::source_claude_desktop_override(),
            paths::source_claude_config(),
        ]
        .into_iter()
        .flatten()
        {
            require(
                !paths::overlap(&root, &paths::configured_location(&source)?),
                "资料目录与管理器或系统默认资料冲突。",
            )?;
        }
    }
    if new && profile.source == "managed" {
        // A target must be on an accessible drive before we create anything.
        paths::real(&root)?;
        if root.exists() {
            require(
                fs::read_dir(&root)?.next().is_none(),
                "新实例要求空目录，已有资料请使用接入流程。",
            )?;
        }
    } else if profile.source == "imported" {
        check_app_root(&root, &profile.app, false)?;
    }
    Ok(root)
}
fn validate_root_at(profile: &Profile, config: &Config, data: Option<&Path>) -> Result<PathBuf> {
    let root = paths::configured_location(Path::new(&profile.root))?;
    for other in &config.profiles {
        if other.id == profile.id || other.source == "default" {
            continue;
        }
        require(
            !paths::overlap(&root, &paths::configured_location(Path::new(&other.root))?),
            "资料目录与其他实例重复或嵌套。",
        )?;
    }
    let home = paths::windows_user_home().ok_or_else(|| Error::new("用户资料路径不可用。"))?;
    let mut reserved_paths = vec![
        home.join(".codex"),
        home.join(".gemini"),
        home.join(".claude"),
    ];
    if let Some(data) = data {
        reserved_paths.push(data.to_owned());
    }
    if let Some(roaming) = std::env::var_os("APPDATA") {
        let roaming = PathBuf::from(roaming);
        reserved_paths.push(roaming.join("ChatGPT"));
        reserved_paths.push(roaming.join("Codex"));
        reserved_paths.push(roaming.join("Antigravity"));
        reserved_paths.push(roaming.join("Claude"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        use crate::platform::windows::installation::{CLAUDE_FAMILY, FAMILY};
        reserved_paths.extend([
            local.join("Packages").join(FAMILY),
            local.join("Packages").join(CLAUDE_FAMILY),
            local.join("Claude-Data"),
            local.join("Claude"),
        ]);
    }
    for key in [
        "CODEX_HOME",
        "CODEX_ELECTRON_USER_DATA_PATH",
        "CLAUDE_CONFIG_DIR",
    ] {
        if let Some(path) = std::env::var_os(key).filter(|value| !value.is_empty()) {
            reserved_paths.push(PathBuf::from(path));
        }
    }
    for reserved in reserved_paths {
        require(
            !paths::overlap(&root, &paths::configured_location(&reserved)?),
            "资料目录与管理器或系统默认资料冲突。",
        )?;
    }
    let mut children: Vec<PathBuf> = Vec::new();
    for child in profile_subdirectories(&profile.app) {
        let path = root.join(child);
        let resolved = paths::configured_location(&path)?;
        require(
            resolved
                .to_string_lossy()
                .to_lowercase()
                .starts_with(&(root.to_string_lossy().to_lowercase() + "\\")),
            "资料子目录链接到外部位置，无法确认隔离。",
        )?;
        require(
            !children
                .iter()
                .any(|other| paths::overlap(&resolved, other)),
            "实例资料子目录不能重合或嵌套。",
        )?;
        children.push(resolved);
    }
    if profile.app == ANTIGRAVITY {
        let home = &children[1];
        for child in [".gemini", ".gemini/antigravity", ".gemini/config"] {
            let expected = home.join(child);
            require(
                paths::same(
                    &paths::configured_location(&expected)?.to_string_lossy(),
                    &expected.to_string_lossy(),
                ),
                "Antigravity 后端资料目录包含重定向，无法确认隔离。",
            )?;
        }
    }
    Ok(root)
}

pub(crate) fn profile_subdirectories(app: &str) -> [&'static str; 2] {
    [
        "desktop-data",
        match app {
            ANTIGRAVITY => "home",
            CLAUDE => "claude-config",
            _ => "codex-home",
        },
    ]
}

pub fn initialize_root(root: &Path, new_credentials: bool) -> Result<()> {
    initialize_app_root(root, CHATGPT, new_credentials)
}

pub(crate) fn initialize_app_root(root: &Path, app: &str, new_credentials: bool) -> Result<()> {
    for child in profile_subdirectories(app) {
        fs::create_dir_all(root.join(child))?;
    }
    check_app_root(root, app, true)?;
    // Existing profiles may rely on Codex's default credential store when this file is absent.
    // Changing that default while importing or reopening can make an existing login disappear.
    if app != CHATGPT || !new_credentials {
        return Ok(());
    }
    let config = root.join("codex-home/config.toml");
    match OpenOptions::new().create_new(true).write(true).open(config) {
        Ok(mut file) => file.write_all(b"cli_auth_credentials_store = \"keyring\"\n")?,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

pub(crate) fn check_app_root(root: &Path, app: &str, writable: bool) -> Result<()> {
    let [desktop, backend] = profile_subdirectories(app);
    for dir in [root.to_owned(), root.join(desktop), root.join(backend)] {
        let metadata = fs::metadata(&dir).map_err(|error| {
            Error::new(format!(
                "无法访问实例资料目录 {}：{error}。请重新连接磁盘或恢复原资料目录后重试。",
                dir.display()
            ))
        })?;
        require(
            metadata.is_dir(),
            &format!("实例资料位置不是目录：{}", dir.display()),
        )?;
        if writable {
            let probe = dir.join(format!(".multiawe-write-{}", uuid::Uuid::new_v4()));
            File::create_new(&probe)
                .and_then(|file| {
                    drop(file);
                    fs::remove_file(&probe)
                })
                .map_err(|error| {
                    Error::new(format!("无法写入实例资料目录 {}：{error}", dir.display()))
                })?;
        }
    }
    Ok(())
}
