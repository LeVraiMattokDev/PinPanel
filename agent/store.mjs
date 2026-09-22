import { randomUUID } from "node:crypto";
import { createMutex, readJson, writeJsonAtomic } from "./lib.mjs";

const ACTIVITY_LIMIT = 300;
const EMPTY_STATE = { version: 2, nextId: 1, servers: [], schedules: [], activity: [] };

/** État durable de PinPanel: serveurs, tâches planifiées et journal d'audit. */
export class Store {
  constructor(file, data) {
    this.file = file;
    this.data = data;
    this.lock = createMutex();
  }

  static async open(file) {
    const raw = await readJson(file, null);
    return new Store(file, migrate(raw));
  }

  get servers() {
    return this.data.servers;
  }

  get schedules() {
    return this.data.schedules;
  }

  get activity() {
    return this.data.activity;
  }

  findServer(id) {
    return this.data.servers.find((server) => String(server.id) === String(id)) ?? null;
  }

  findSchedule(id) {
    return this.data.schedules.find((schedule) => schedule.id === id) ?? null;
  }

  nextServerId() {
    const highest = this.data.servers.reduce((max, server) => Math.max(max, Number(server.id) || 0), 0);
    this.data.nextId = Math.max(Number(this.data.nextId) || 1, highest + 1);
    return this.data.nextId++;
  }

  /** Applique une mutation puis écrit l'état sur disque de façon sérialisée. */
  update(mutator) {
    return this.lock(async () => {
      const result = await mutator(this.data);
      await writeJsonAtomic(this.file, this.data);
      return result;
    });
  }

  record(entry) {
    const event = {
      id: randomUUID(),
      at: new Date().toISOString(),
      actor: entry.actor || "Système",
      action: entry.action,
      target: entry.target ?? null,
      detail: entry.detail ?? null,
      level: entry.level || "info",
    };
    this.data.activity.unshift(event);
    if (this.data.activity.length > ACTIVITY_LIMIT) this.data.activity.length = ACTIVITY_LIMIT;
    return event;
  }

  /** Journalise puis persiste, sans interrompre l'appelant en cas d'échec disque. */
  async log(entry) {
    try {
      return await this.update(() => this.record(entry));
    } catch (error) {
      console.error("Journal d’activité non persisté", error);
      return null;
    }
  }
}

function migrate(raw) {
  if (!raw || typeof raw !== "object") return structuredClone(EMPTY_STATE);
  return {
    version: 2,
    nextId: Number(raw.nextId) || 1,
    servers: Array.isArray(raw.servers) ? raw.servers : [],
    schedules: Array.isArray(raw.schedules) ? raw.schedules.map(normalizeSchedule) : [],
    activity: Array.isArray(raw.activity) ? raw.activity.slice(0, ACTIVITY_LIMIT) : [],
  };
}

function normalizeSchedule(schedule) {
  return {
    id: schedule.id || randomUUID(),
    serverId: Number(schedule.serverId),
    action: schedule.action,
    time: schedule.time,
    dayOfWeek: schedule.dayOfWeek ?? null,
    enabled: schedule.enabled !== false,
    lastRun: schedule.lastRun ?? null,
    lastError: schedule.lastError ?? null,
  };
}
