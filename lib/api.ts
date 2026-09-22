export type ServerStatus = "online" | "offline" | "starting" | "paused" | "error";
export type ServerAction = "start" | "stop" | "restart" | "kill";
export type ScheduleAction = "backup" | "restart" | "start" | "stop";

export type ServerData = {
  id: number;
  name: string;
  templateId: string;
  template: string;
  runtime: string;
  version: string;
  icon: string;
  accent: string;
  containerName: string | null;
  createdAt: string;
  environment: Record<string, string>;
  resources: { cpu?: number | string; memory?: string };
  ports: Record<string, number>;
  missingTemplate: boolean;
  provisioned: boolean;
  port: number;
  status: ServerStatus;
  exitCode: number | null;
  health: string | null;
  startedAt: string | null;
  uptime: string;
  cpu: number;
  ram: number;
  ramUsed: string;
  ramTotal: string;
  disk: string;
  network: string;
};

export type TemplatePort = { container: number; host?: number; protocol?: "tcp" | "udp" };
export type TemplateData = {
  id: string;
  name: string;
  description?: string;
  image: string;
  version?: string;
  icon?: string;
  accent?: string;
  container?: { mountPath?: string; workdir?: string; ports?: TemplatePort[] };
  start?: string[];
  environment?: Record<string, string>;
  seedFiles?: Record<string, string>;
  resources: { cpu?: number; memory?: string; disk?: string };
  console?: { command?: string[] };
};

export type AgentInfo = {
  agent: boolean;
  version: string;
  startedAt: string;
  authRequired: boolean;
  docker: { available: boolean; version: string | null };
  counts: { servers: number; schedules: number };
  host: {
    hostname: string;
    platform: string;
    release: string;
    uptime: number;
    cpuCount: number;
    load: number[];
    memory: { total: number; used: number; free: number; percent: number };
    disk: { total: number; used: number; available: number; percent: number } | null;
  };
};

export type BackupData = { name: string; serverId: number; serverName: string; orphan: boolean; size: number; createdAt: string };
export type ScheduleData = {
  id: string;
  serverId: number;
  action: ScheduleAction;
  time: string;
  dayOfWeek: number | null;
  enabled: boolean;
  lastRun: string | null;
  lastError: string | null;
};
export type ActivityEvent = {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  detail: string | null;
  level: "info" | "warning" | "error";
};
export type FileEntry = { name: string; directory: boolean; symlink: boolean; size: number; modifiedAt: string };
export type DirectoryListing = { type: "directory"; path: string; parent: string | null; entries: FileEntry[] };
export type FileContent = { type: "file"; path: string; size: number; binary: boolean; truncated: boolean; content: string; modifiedAt?: string };

const TOKEN_KEY = "pinpanel-token";
const BASE_KEY = "pinpanel-api-base";
const FALLBACK_BASE = process.env.NEXT_PUBLIC_PINPANEL_API || "http://127.0.0.1:8787";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function readStorage(key: string) {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStorage(key: string, value: string) {
  if (typeof window === "undefined") return;
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // Stockage indisponible (navigation privée): la valeur reste en mémoire pour la session.
  }
}

export const getToken = () => readStorage(TOKEN_KEY);
export const setToken = (value: string) => writeStorage(TOKEN_KEY, value.trim());
export const getApiBase = () => readStorage(BASE_KEY) || FALLBACK_BASE;
export const setApiBase = (value: string) => writeStorage(BASE_KEY, value.trim().replace(/\/+$/, ""));
export const defaultApiBase = FALLBACK_BASE;

export function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${getApiBase()}${path}`, {
      ...options,
      headers: {
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...authHeaders(),
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new ApiError(0, "Agent PinPanel injoignable");
  }
  const payload = response.headers.get("content-type")?.includes("json") ? await response.json().catch(() => ({})) : {};
  if (!response.ok) {
    const message = (payload as { error?: string }).error || `Erreur HTTP ${response.status}`;
    throw new ApiError(response.status, message);
  }
  return payload as T;
}

export const api = {
  status: () => apiRequest<AgentInfo>("/api/status"),
  activity: (limit = 100) => apiRequest<{ activity: ActivityEvent[] }>(`/api/activity?limit=${limit}`),

  templates: () => apiRequest<{ templates: TemplateData[] }>("/api/templates"),
  saveTemplate: (template: unknown) => apiRequest<{ template: TemplateData }>("/api/templates", { method: "POST", body: JSON.stringify(template) }),
  deleteTemplate: (id: string) => apiRequest<{ ok: true }>(`/api/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),

  servers: () => apiRequest<{ servers: ServerData[] }>("/api/servers"),
  server: (id: number) => apiRequest<{ server: ServerData }>(`/api/servers/${id}`),
  createServer: (input: unknown) => apiRequest<{ server: ServerData }>("/api/servers", { method: "POST", body: JSON.stringify(input) }),
  updateServer: (id: number, input: unknown) => apiRequest<{ server: ServerData }>(`/api/servers/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteServer: (id: number, deleteFiles: boolean) =>
    apiRequest<{ ok: true; filesDeleted: boolean }>(`/api/servers/${id}${deleteFiles ? "?files=delete" : ""}`, { method: "DELETE" }),
  action: (id: number, action: ServerAction) =>
    apiRequest<{ server: ServerData }>(`/api/servers/${id}/action`, { method: "POST", body: JSON.stringify({ action }) }),
  logs: (id: number, tail = 300) => apiRequest<{ logs: string }>(`/api/servers/${id}/logs?tail=${tail}`),
  command: (id: number, command: string) =>
    apiRequest<{ ok: true; output: string }>(`/api/servers/${id}/command`, { method: "POST", body: JSON.stringify({ command }) }),

  files: (id: number, path: string) =>
    apiRequest<DirectoryListing | FileContent>(`/api/servers/${id}/files?path=${encodeURIComponent(path || ".")}`),
  writeFile: (id: number, path: string, content: string, encoding?: "base64") =>
    apiRequest<{ ok: true; path: string; size: number }>(`/api/servers/${id}/files`, {
      method: "PUT",
      body: JSON.stringify({ path, content, ...(encoding ? { encoding } : {}) }),
    }),
  deleteFile: (id: number, path: string) =>
    apiRequest<{ ok: true }>(`/api/servers/${id}/files?path=${encodeURIComponent(path)}`, { method: "DELETE" }),
  createFolder: (id: number, path: string) =>
    apiRequest<{ ok: true; path: string }>(`/api/servers/${id}/files/directory`, { method: "POST", body: JSON.stringify({ path }) }),
  renameFile: (id: number, from: string, to: string) =>
    apiRequest<{ ok: true; path: string }>(`/api/servers/${id}/files/rename`, { method: "POST", body: JSON.stringify({ from, to }) }),

  backups: () => apiRequest<{ backups: BackupData[] }>("/api/backups"),
  createBackup: (id: number) => apiRequest<{ backup: BackupData }>(`/api/servers/${id}/backups`, { method: "POST", body: "{}" }),
  restoreBackup: (name: string) => apiRequest<{ ok: true }>(`/api/backups/${encodeURIComponent(name)}/restore`, { method: "POST", body: "{}" }),
  deleteBackup: (name: string) => apiRequest<{ ok: true }>(`/api/backups/${encodeURIComponent(name)}`, { method: "DELETE" }),

  schedules: () => apiRequest<{ schedules: ScheduleData[] }>("/api/schedules"),
  createSchedule: (input: unknown) => apiRequest<{ schedule: ScheduleData }>("/api/schedules", { method: "POST", body: JSON.stringify(input) }),
  updateSchedule: (id: string, input: unknown) =>
    apiRequest<{ schedule: ScheduleData }>(`/api/schedules/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteSchedule: (id: string) => apiRequest<{ ok: true }>(`/api/schedules/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/** Télécharge un fichier via l'API en conservant l'en-tête d'authentification. */
export async function downloadFromApi(path: string, filename: string) {
  const response = await fetch(`${getApiBase()}${path}`, { headers: authHeaders() });
  if (!response.ok) throw new ApiError(response.status, "Téléchargement impossible");
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function errorMessage(error: unknown, fallback = "Opération impossible") {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function formatBytes(value = 0) {
  if (!Number.isFinite(value)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let index = 0;
  let amount = value;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index++;
  }
  return `${amount >= 10 || index === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
}
