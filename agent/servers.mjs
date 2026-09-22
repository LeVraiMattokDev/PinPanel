import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { HttpError, assertSafeRelativePath, formatUptime, normalizeStatus } from "./lib.mjs";

const SNAPSHOT_TTL = 1_500;
const ACTIONS = { start: "démarré", stop: "arrêté", restart: "redémarré", kill: "tué", pause: "mis en pause", unpause: "repris" };

export function serverVolume(ctx, server) {
  return path.join(ctx.paths.serversRoot, String(server.id), "files");
}

export function requireServer(ctx, id) {
  const server = ctx.store.findServer(id);
  if (!server) throw new HttpError(404, "Serveur introuvable");
  return server;
}

export async function seedTemplateFiles(template, volumeRoot) {
  for (const [relative, content] of Object.entries(template.seedFiles || {})) {
    const target = assertSafeRelativePath(volumeRoot, relative);
    await mkdir(path.dirname(target), { recursive: true });
    try {
      await writeFile(target, String(content), { flag: "wx", mode: relative.endsWith(".sh") ? 0o755 : 0o644 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

/**
 * Construit la vue complète de tous les serveurs avec au plus deux appels Docker,
 * et met le résultat en cache le temps d'un cycle de rafraîchissement.
 */
export async function listServers(ctx, { fresh = false } = {}) {
  const cached = ctx.snapshot;
  if (!fresh && cached && Date.now() - cached.at < SNAPSHOT_TTL) return cached.value;
  const pending = ctx.snapshotPending;
  if (!fresh && pending) return pending;

  const task = (async () => {
    const servers = ctx.store.servers;
    if (!servers.length) return [];
    const templates = new Map((await ctx.templates.list()).map((template) => [template.id, template]));
    const names = servers.map((server) => server.containerName).filter(Boolean);
    const states = await ctx.docker.inspectMany(names).catch(() => new Map());
    const running = names.filter((name) => states.get(name)?.Running);
    const metrics = running.length ? await ctx.docker.statsMany(running).catch(() => new Map()) : new Map();
    return servers.map((server) => present(server, templates.get(server.templateId), states.get(server.containerName), metrics.get(server.containerName)));
  })();

  ctx.snapshotPending = task;
  try {
    const value = await task;
    ctx.snapshot = { at: Date.now(), value };
    return value;
  } finally {
    ctx.snapshotPending = null;
  }
}

export async function showServer(ctx, server) {
  const template = await ctx.templates.list().then((list) => list.find((item) => item.id === server.templateId));
  let state = null;
  let metrics = null;
  if (server.containerName) {
    state = (await ctx.docker.inspectMany([server.containerName]).catch(() => new Map())).get(server.containerName) ?? null;
    if (state?.Running) metrics = (await ctx.docker.statsMany([server.containerName]).catch(() => new Map())).get(server.containerName) ?? null;
  }
  return present(server, template, state, metrics);
}

function present(server, template, state, metrics) {
  const status = normalizeStatus(state);
  const fallbackRam = server.resources?.memory || template?.resources?.memory || "—";
  const firstPort = template?.container?.ports?.[0];
  return {
    id: server.id,
    name: server.name,
    templateId: server.templateId,
    template: template?.name || server.templateId,
    runtime: template?.image || "—",
    version: template?.version || "latest",
    icon: template?.icon || "_",
    accent: template?.accent || "#b7bdc8",
    containerName: server.containerName,
    createdAt: server.createdAt,
    environment: server.environment || {},
    resources: server.resources || {},
    ports: server.ports || {},
    missingTemplate: !template,
    provisioned: Boolean(server.containerName && state),
    port: firstPort ? Number(server.ports?.[String(firstPort.container)] ?? firstPort.host ?? firstPort.container) : 0,
    status,
    exitCode: state?.ExitCode ?? null,
    health: state?.Health?.Status ?? null,
    startedAt: state?.Running ? state.StartedAt : null,
    uptime: state?.Running ? formatUptime(new Date(state.StartedAt)) : "—",
    cpu: metrics?.cpu ?? 0,
    ram: metrics?.ram ?? 0,
    ramUsed: metrics?.ramUsed ?? "0 B",
    ramTotal: metrics?.ramTotal ?? fallbackRam,
    disk: metrics?.disk ?? "0 B",
    network: metrics?.network ?? "0 B / 0 B",
  };
}

export function validateServerInput(input, { partial = false } = {}) {
  const patch = {};
  if (input == null || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "Corps de requête invalide");
  if (!partial || input.name !== undefined) {
    const name = String(input.name ?? "").trim();
    if (!name) throw new HttpError(400, "Nom requis");
    if (name.length > 80) throw new HttpError(400, "Nom trop long (80 caractères maximum)");
    patch.name = name;
  }
  if (input.environment !== undefined) {
    const environment = input.environment;
    if (!environment || Array.isArray(environment) || typeof environment !== "object") throw new HttpError(400, "Variables invalides");
    for (const [key, value] of Object.entries(environment)) {
      if (!/^[A-Z_][A-Z0-9_]*$/i.test(key) || typeof value !== "string" || value.length > 8192) {
        throw new HttpError(400, `Variable invalide: ${key}`);
      }
    }
    patch.environment = environment;
  }
  if (input.resources !== undefined) {
    const resources = input.resources;
    if (!resources || Array.isArray(resources) || typeof resources !== "object") throw new HttpError(400, "Ressources invalides");
    if (resources.cpu != null && resources.cpu !== "") {
      const cpu = Number(resources.cpu);
      if (!Number.isFinite(cpu) || cpu < 0.1 || cpu > 256) throw new HttpError(400, "Limite CPU invalide");
    }
    if (resources.memory != null && resources.memory !== "" && !/^\d+(?:\.\d+)?[kmg]b?$/i.test(String(resources.memory))) {
      throw new HttpError(400, "Limite mémoire invalide (exemple: 4G)");
    }
    patch.resources = resources;
  }
  if (input.ports !== undefined) {
    const ports = input.ports;
    if (!ports || Array.isArray(ports) || typeof ports !== "object") throw new HttpError(400, "Ports invalides");
    for (const [container, host] of Object.entries(ports)) {
      for (const value of [container, host]) {
        if (!Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > 65535) throw new HttpError(400, "Port public invalide");
      }
    }
    patch.ports = ports;
  }
  return patch;
}

async function assertPortsFree(ctx, template, patch, ignoreServerId = null) {
  const wanted = new Set();
  for (const port of template.container?.ports || []) {
    wanted.add(Number(patch.ports?.[String(port.container)] ?? port.host ?? port.container));
  }
  if (!wanted.size) return;
  for (const server of ctx.store.servers) {
    if (String(server.id) === String(ignoreServerId)) continue;
    const otherTemplate = await ctx.templates.list().then((list) => list.find((item) => item.id === server.templateId));
    for (const port of otherTemplate?.container?.ports || []) {
      const used = Number(server.ports?.[String(port.container)] ?? port.host ?? port.container);
      if (wanted.has(used)) throw new HttpError(409, `Le port ${used} est déjà attribué à « ${server.name} »`);
    }
  }
  // Les ports déjà publiés par le serveur en cours de modification ne sont pas des conflits.
  const own = new Set();
  const current = ignoreServerId == null ? null : ctx.store.findServer(ignoreServerId);
  if (current) {
    for (const port of template.container?.ports || []) {
      own.add(Number(current.ports?.[String(port.container)] ?? port.host ?? port.container));
    }
  }
  const busy = await ctx.docker.usedHostPorts().catch(() => new Set());
  for (const port of wanted) {
    if (busy.has(port) && !own.has(port)) throw new HttpError(409, `Le port ${port} est déjà utilisé sur l’hôte`);
  }
}

export async function createServer(ctx, input) {
  if (!input?.templateId) throw new HttpError(400, "Template requis");
  const patch = validateServerInput(input);
  if (!(await ctx.docker.available())) throw new HttpError(503, "Docker n’est pas disponible sur l’hôte");
  const template = await ctx.templates.byId(input.templateId);
  await assertPortsFree(ctx, template, patch);

  const id = await ctx.store.update((state) => {
    void state;
    return ctx.store.nextServerId();
  });
  const server = {
    id,
    name: patch.name,
    templateId: template.id,
    environment: patch.environment || {},
    resources: patch.resources || {},
    ports: patch.ports || {},
    createdAt: new Date().toISOString(),
    containerName: null,
  };
  const volumeRoot = serverVolume(ctx, server);
  await mkdir(volumeRoot, { recursive: true });
  await seedTemplateFiles(template, volumeRoot);
  try {
    server.containerName = await ctx.docker.create(server, template, volumeRoot);
  } catch (error) {
    await rm(path.dirname(volumeRoot), { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await ctx.store.update((state) => {
    state.servers.push(server);
    ctx.store.record({ action: "server.create", target: server.name, detail: `Template ${template.name}` });
  });
  ctx.snapshot = null;
  return showServer(ctx, server);
}

export async function runAction(ctx, server, action) {
  if (!server.containerName) throw new HttpError(409, "Conteneur non provisionné");
  const commands = {
    start: ["start", server.containerName],
    stop: ["stop", "--time", "15", server.containerName],
    restart: ["restart", "--time", "15", server.containerName],
    kill: ["kill", server.containerName],
    pause: ["pause", server.containerName],
    unpause: ["unpause", server.containerName],
  };
  if (!commands[action]) throw new HttpError(400, "Action invalide");
  await ctx.docker.run(commands[action], { timeout: 120_000 });
  ctx.snapshot = null;
  await ctx.store.log({ action: `server.${action}`, target: server.name, detail: `Conteneur ${ACTIONS[action]}` });
  return showServer(ctx, server);
}

/** Renomme ou reconfigure un serveur; toute modification matérielle recrée le conteneur. */
export async function updateServer(ctx, server, input) {
  const patch = validateServerInput(input, { partial: true });
  const template = await ctx.templates.byId(server.templateId);
  const needsRecreate = ["environment", "resources", "ports"].some((key) => key in patch) || ("name" in patch && patch.name !== server.name);
  if ("ports" in patch) await assertPortsFree(ctx, template, patch, server.id);

  const next = { ...server, ...patch };
  if (needsRecreate && server.containerName) {
    const state = await ctx.docker.inspectMany([server.containerName]).then((states) => states.get(server.containerName) ?? null, () => null);
    const wasRunning = Boolean(state?.Running);
    if (state) {
      if (wasRunning) await ctx.docker.run(["stop", "--time", "15", server.containerName], { timeout: 120_000 });
      await ctx.docker.remove(server.containerName).catch(() => {});
    }
    const volumeRoot = serverVolume(ctx, next);
    await mkdir(volumeRoot, { recursive: true });
    next.containerName = await ctx.docker.create(next, template, volumeRoot, { start: wasRunning });
  }
  await ctx.store.update((state) => {
    const index = state.servers.findIndex((item) => String(item.id) === String(server.id));
    if (index >= 0) state.servers[index] = next;
    ctx.store.record({ action: "server.update", target: next.name, detail: needsRecreate ? "Conteneur recréé" : "Métadonnées mises à jour" });
  });
  ctx.snapshot = null;
  return showServer(ctx, next);
}

export async function deleteServer(ctx, server, { deleteFiles = false } = {}) {
  if (server.containerName) {
    await ctx.docker.remove(server.containerName).catch((error) => {
      if (error.status !== 404) throw error;
    });
  }
  const serverRoot = path.join(ctx.paths.serversRoot, String(server.id));
  if (deleteFiles) await rm(serverRoot, { recursive: true, force: true });
  await ctx.store.update((state) => {
    state.servers = state.servers.filter((item) => String(item.id) !== String(server.id));
    state.schedules = state.schedules.filter((schedule) => String(schedule.serverId) !== String(server.id));
    ctx.store.record({
      action: "server.delete",
      target: server.name,
      level: "warning",
      detail: deleteFiles ? "Conteneur et volume supprimés" : "Conteneur supprimé, volume conservé",
    });
  });
  ctx.snapshot = null;
  return { ok: true, id: server.id, filesDeleted: deleteFiles };
}

export async function readLogs(ctx, server, { tail = 300 } = {}) {
  if (!server.containerName) return { logs: "" };
  const limit = Math.min(2000, Math.max(1, Number(tail) || 300));
  const logs = await ctx.docker
    .run(["logs", "--tail", String(limit), "--timestamps", server.containerName], { timeout: 30_000, tolerateFailure: true })
    .catch((error) => `${new Date().toISOString()} [pinpanel] ${error.message}`);
  return { logs };
}

export async function sendCommand(ctx, server, command) {
  const text = String(command ?? "").trim();
  if (!text) throw new HttpError(400, "Commande vide");
  if (text.length > 4096) throw new HttpError(400, "Commande trop longue");
  if (!server.containerName) throw new HttpError(409, "Conteneur non provisionné");
  const template = await ctx.templates.byId(server.templateId);
  if (!template.console?.command?.length) throw new HttpError(409, "Ce template ne définit pas de console interactive");
  const state = (await ctx.docker.inspectMany([server.containerName])).get(server.containerName);
  if (!state?.Running) throw new HttpError(409, "Le conteneur doit être démarré pour recevoir une commande");
  const args = template.console.command.map((item) => (item === "{{COMMAND}}" ? text : item));
  const output = await ctx.docker.run(["exec", server.containerName, ...args], { timeout: 60_000 });
  await ctx.store.log({ action: "server.command", target: server.name, detail: text.slice(0, 200) });
  return { ok: true, output };
}
