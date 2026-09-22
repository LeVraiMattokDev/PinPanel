import { randomUUID } from "node:crypto";
import { HttpError } from "./lib.mjs";
import { createBackup } from "./backups.mjs";
import { runAction } from "./servers.mjs";

const ACTIONS = ["backup", "restart", "start", "stop"];
const TICK_INTERVAL = 30_000;

export function validateSchedule(input, { partial = false } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "Tâche planifiée invalide");
  const patch = {};
  if (!partial || input.serverId !== undefined) {
    if (!Number.isInteger(Number(input.serverId))) throw new HttpError(400, "Serveur invalide");
    patch.serverId = Number(input.serverId);
  }
  if (!partial || input.action !== undefined) {
    if (!ACTIONS.includes(input.action)) throw new HttpError(400, `Action invalide (${ACTIONS.join(", ")})`);
    patch.action = input.action;
  }
  if (!partial || input.time !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(input.time || ""))) throw new HttpError(400, "Heure invalide (format HH:MM)");
    patch.time = input.time;
  }
  if (input.dayOfWeek !== undefined) {
    if (input.dayOfWeek !== null && (!Number.isInteger(Number(input.dayOfWeek)) || Number(input.dayOfWeek) < 0 || Number(input.dayOfWeek) > 6)) {
      throw new HttpError(400, "Jour invalide (0 = dimanche … 6 = samedi)");
    }
    patch.dayOfWeek = input.dayOfWeek === null ? null : Number(input.dayOfWeek);
  }
  if (input.enabled !== undefined) patch.enabled = input.enabled !== false;
  return patch;
}

export async function createSchedule(ctx, input) {
  const patch = validateSchedule(input);
  const server = ctx.store.findServer(patch.serverId);
  if (!server) throw new HttpError(404, "Serveur introuvable");
  const schedule = { id: randomUUID(), dayOfWeek: null, enabled: true, lastRun: null, lastError: null, ...patch };
  await ctx.store.update((state) => {
    state.schedules.push(schedule);
    ctx.store.record({ action: "schedule.create", target: server.name, detail: `${schedule.action} à ${schedule.time}` });
  });
  return schedule;
}

export async function updateSchedule(ctx, id, input) {
  const existing = ctx.store.findSchedule(id);
  if (!existing) throw new HttpError(404, "Tâche introuvable");
  const patch = validateSchedule(input, { partial: true });
  if (patch.serverId !== undefined && !ctx.store.findServer(patch.serverId)) throw new HttpError(404, "Serveur introuvable");
  const next = { ...existing, ...patch };
  await ctx.store.update((state) => {
    const index = state.schedules.findIndex((schedule) => schedule.id === id);
    if (index >= 0) state.schedules[index] = next;
    ctx.store.record({ action: "schedule.update", target: `${next.action} ${next.time}`, detail: next.enabled ? "Activée" : "Désactivée" });
  });
  return next;
}

export async function deleteSchedule(ctx, id) {
  const existing = ctx.store.findSchedule(id);
  if (!existing) throw new HttpError(404, "Tâche introuvable");
  const server = ctx.store.findServer(existing.serverId);
  await ctx.store.update((state) => {
    state.schedules = state.schedules.filter((schedule) => schedule.id !== id);
    ctx.store.record({
      action: "schedule.delete",
      target: server?.name ?? `Serveur ${existing.serverId}`,
      detail: `${existing.action} à ${existing.time}`,
      level: "warning",
    });
  });
  return { ok: true, id };
}

/** Une tâche se déclenche une seule fois par minute locale correspondante. */
export function scheduleMatches(schedule, date) {
  if (!schedule.enabled) return false;
  const stamp = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (schedule.time !== stamp) return false;
  if (schedule.dayOfWeek != null && Number(schedule.dayOfWeek) !== date.getDay()) return false;
  return schedule.lastRun !== minuteKey(date);
}

function minuteKey(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export async function executeSchedule(ctx, schedule, now = new Date()) {
  const server = ctx.store.findServer(schedule.serverId);
  const finish = (error) =>
    ctx.store.update((state) => {
      const target = state.schedules.find((item) => item.id === schedule.id);
      if (!target) return;
      target.lastRun = minuteKey(now);
      target.lastError = error ? String(error.message || error) : null;
    });
  if (!server) {
    await finish(new Error("Serveur introuvable"));
    return;
  }
  try {
    if (schedule.action === "backup") await createBackup(ctx, server, { reason: "planifié" });
    else await runAction(ctx, server, schedule.action);
    await finish(null);
  } catch (error) {
    await finish(error);
    await ctx.store.log({ action: "schedule.failed", target: server.name, detail: String(error.message || error), level: "error" });
    throw error;
  }
}

export function startScheduler(ctx) {
  const tick = () => {
    const now = new Date();
    for (const schedule of ctx.store.schedules.filter((item) => scheduleMatches(item, now))) {
      void executeSchedule(ctx, schedule, now).catch((error) => console.error("Tâche planifiée en échec", error));
    }
  };
  const timer = setInterval(tick, TICK_INTERVAL);
  timer.unref();
  return () => clearInterval(timer);
}
