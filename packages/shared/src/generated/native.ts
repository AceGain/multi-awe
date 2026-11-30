// Generated from packages/engine/src/models.rs. Do not edit.
export type ProxyConfig = { mode: 'system' | 'manual' | 'direct', url: string, };
export type ProfileInput = { app: 'chatgpt' | 'antigravity' | 'claude', name: string, note: string, color: string, source: 'default' | 'managed' | 'imported', root: string, proxy: ProxyConfig, };
export type Profile = { id: string, createdAt: string, app: 'chatgpt' | 'antigravity' | 'claude', name: string, note: string, color: string, source: 'default' | 'managed' | 'imported', root: string, proxy: ProxyConfig, };
export type Locale = "zh-CN" | "zh-TW" | "en-US";
export type Settings = { defaultRoot: string, defaultProxy: ProxyConfig, closeBehavior: 'tray' | 'exit', theme: 'auto' | 'light' | 'dark', locale: Locale, };
export type Config = { version: number, revision: number, profiles: Array<Profile>, settings: Settings, };
export type ProcessInfo = { pid: number, parentPid: number, createdAt: string, name: string, profileId: string | null, role: 'main' | 'codex' | 'child' | 'helper' | 'unassigned', memory: number | null, cpuSeconds: number | null, cpu: number | null, disk: number | null, network: number | null, visible: boolean, };
export type ProfileRuntime = { id: string, state: 'stopped' | 'starting' | 'running' | 'stopping' | 'error' | 'unknown', mainPid: number | null, visible: boolean, startedAt: string | null, proxy: string | null, appliedProxy: ProxyConfig | null, appearanceOwned: boolean, appearanceError: string | null, error: string | null, };
export type Snapshot = { configRevision: number, sampledAt: string, logicalProcessors: number, profiles: Array<ProfileRuntime>, processes: Array<ProcessInfo>, ioSampling: IoSampling, };
export type IoSampling = { state: 'starting' | 'ready' | 'permissionRequired' | 'error', message: string | null, };
export type Installation = { version: string, path: string, family: string, };
export type Candidate = { app: ProfileInput['app'], name: string, root: string, };
export type LogEntry = { time: string, profileId: string | null, action: string, message: string, };
export type Bootstrap = { config: Config, dataDir: string, installation: Installation | null, antigravityInstallation: Installation | null, claudeInstallation: Installation | null, candidates: Array<Candidate>, logs: Array<LogEntry>, };
export type MaintenanceStatus = "idle" | "running" | "requested" | "verified" | "awakened" | "active" | "needsLogin" | "unsupported" | "error";
export type SessionMaintenanceProfile = { id: string, status: MaintenanceStatus, lastAttemptAt: string | null, nextDueAt: string | null, message: string, };
export type SessionMaintenance = { intervalDays: number, enabledIds: Array<string>, profiles: Array<SessionMaintenanceProfile>, };
