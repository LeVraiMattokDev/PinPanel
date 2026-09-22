"use client";

import { useSyncExternalStore } from "react";
import {
  api,
  errorMessage,
  type ActivityEvent,
  type AgentInfo,
  type BackupData,
  type ScheduleData,
  type ServerData,
  type TemplateData,
} from "@/lib/api";

type Listener = () => void;

export type Store<T> = {
  get: () => T;
  set: (patch: Partial<T> | ((current: T) => Partial<T>)) => void;
  subscribe: (listener: Listener) => () => void;
};

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<Listener>();
  return {
    get: () => state,
    set(patch) {
      const next = typeof patch === "function" ? patch(state) : patch;
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useStore<T extends object>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

export type AgentState = "checking" | "connected" | "unavailable";
export type MetricHistory = { cpu: number[]; memory: number[]; disk: number[]; containers: number[] };

export type PanelState = {
  agent: AgentState;
  info: AgentInfo | null;
  servers: ServerData[];
  templates: TemplateData[];
  backups: BackupData[];
  schedules: ScheduleData[];
  activity: ActivityEvent[];
  history: MetricHistory;
  error: string | null;
  updatedAt: number | null;
};

const HISTORY_LENGTH = 24;
const CORE_INTERVAL = 5_000;
const AUX_EVERY = 4;

const initialState: PanelState = {
  agent: "checking",
  info: null,
  servers: [],
  templates: [],
  backups: [],
  schedules: [],
  activity: [],
  history: { cpu: [], memory: [], disk: [], containers: [] },
  error: null,
  updatedAt: null,
};

const store = createStore<PanelState>(initialState);

function push(series: number[], value: number) {
  return [...series, Number.isFinite(value) ? value : 0].slice(-HISTORY_LENGTH);
}

function sampleHistory(current: MetricHistory, info: AgentInfo, servers: ServerData[]): MetricHistory {
  const cpu = Math.min(100, Math.round(((info.host.load?.[0] || 0) / Math.max(1, info.host.cpuCount)) * 100));
  const online = servers.filter((server) => server.status === "online").length;
  return {
    cpu: push(current.cpu, cpu),
    memory: push(current.memory, info.host.memory.percent),
    disk: push(current.disk, info.host.disk?.percent ?? 0),
    containers: push(current.containers, servers.length ? Math.round((online / servers.length) * 100) : 0),
  };
}

let refCount = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let ticks = 0;
let inFlight = false;

async function loadCore() {
  if (inFlight) return;
  inFlight = true;
  try {
    const [info, servers] = await Promise.all([api.status(), api.servers().then((payload) => payload.servers)]);
    store.set((current) => ({
      agent: "connected",
      info,
      servers,
      error: null,
      updatedAt: Date.now(),
      history: sampleHistory(current.history, info, servers),
    }));
  } catch (error) {
    store.set({ agent: "unavailable", error: errorMessage(error, "Agent injoignable") });
  } finally {
    inFlight = false;
  }
}

async function loadAux() {
  const results = await Promise.allSettled([api.templates(), api.backups(), api.schedules(), api.activity()]);
  const [templates, backups, schedules, activity] = results;
  store.set({
    ...(templates.status === "fulfilled" ? { templates: templates.value.templates } : {}),
    ...(backups.status === "fulfilled" ? { backups: backups.value.backups } : {}),
    ...(schedules.status === "fulfilled" ? { schedules: schedules.value.schedules } : {}),
    ...(activity.status === "fulfilled" ? { activity: activity.value.activity } : {}),
  });
}

async function tick() {
  if (typeof document !== "undefined" && document.hidden) return;
  await loadCore();
  if (store.get().agent !== "connected") return;
  if (ticks % AUX_EVERY === 0) await loadAux();
  ticks++;
}

export const panel = {
  ...store,
  /** Démarre le sondage partagé; le dernier consommateur l'arrête. */
  start() {
    refCount++;
    if (timer) return () => panel.stop();
    ticks = 0;
    void tick();
    timer = setInterval(() => void tick(), CORE_INTERVAL);
    return () => panel.stop();
  },
  stop() {
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  },
  /** Force un rafraîchissement complet après une mutation. */
  async refresh({ aux = false } = {}) {
    ticks = 0;
    await loadCore();
    if (aux && store.get().agent === "connected") await loadAux();
  },
  refreshAux: loadAux,
};

export function usePanel() {
  return useStore(store);
}
