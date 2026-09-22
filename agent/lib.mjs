import { execFile, spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Erreur transportant un code HTTP, renvoyée telle quelle au client. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export function slugify(value) {
  const slug = String(value)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 42);
  return slug || "server";
}

/**
 * Résout un chemin relatif à l'intérieur de `root` et refuse toute sortie du
 * répertoire (`..`, chemin absolu, octet nul).
 */
export function assertSafeRelativePath(root, requested = ".") {
  if (typeof requested !== "string" || requested.includes("\0")) throw new HttpError(400, "Chemin invalide");
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, requested);
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new HttpError(403, "Accès hors du volume interdit");
  }
  return resolved;
}

const IMAGE_PATTERN = /^[a-z0-9]([a-z0-9._/-]*[a-z0-9])?(?::[a-zA-Z0-9._-]+)?(?:@sha256:[a-f0-9]{64})?$/;

export function validateTemplate(template) {
  if (!template || typeof template !== "object" || Array.isArray(template)) throw new HttpError(400, "Template invalide");
  for (const key of ["id", "name", "image", "resources"]) {
    if (!template[key]) throw new HttpError(400, `Champ requis manquant: ${key}`);
  }
  if (!/^[a-z0-9-]+$/.test(template.id)) throw new HttpError(400, "Identifiant de template invalide");
  if (!IMAGE_PATTERN.test(template.image)) throw new HttpError(400, "Image OCI invalide");
  if (template.container != null && (typeof template.container !== "object" || Array.isArray(template.container))) {
    throw new HttpError(400, "Section container invalide");
  }
  const mountPath = template.container?.mountPath;
  if (mountPath != null && (typeof mountPath !== "string" || !mountPath.startsWith("/"))) {
    throw new HttpError(400, "mountPath doit être un chemin absolu");
  }
  const ports = template.container?.ports ?? [];
  if (!Array.isArray(ports)) throw new HttpError(400, "Ports invalides");
  for (const port of ports) {
    if (!port || !Number.isInteger(port.container) || port.container < 1 || port.container > 65535) {
      throw new HttpError(400, "Ports invalides");
    }
    if (port.host != null && (!Number.isInteger(port.host) || port.host < 1 || port.host > 65535)) {
      throw new HttpError(400, "Ports invalides");
    }
    if (port.protocol != null && !["tcp", "udp"].includes(port.protocol)) throw new HttpError(400, "Protocole invalide");
  }
  if (template.start != null && (!Array.isArray(template.start) || template.start.some((item) => typeof item !== "string"))) {
    throw new HttpError(400, "Commande de démarrage invalide");
  }
  const environment = template.environment;
  if (environment != null && (typeof environment !== "object" || Array.isArray(environment))) {
    throw new HttpError(400, "Variables d’environnement invalides");
  }
  const seedFiles = template.seedFiles;
  if (seedFiles != null && (typeof seedFiles !== "object" || Array.isArray(seedFiles))) {
    throw new HttpError(400, "seedFiles invalide");
  }
  for (const relative of Object.keys(seedFiles || {})) {
    if (relative.startsWith("/") || relative.split(/[\\/]/).includes("..")) throw new HttpError(400, `seedFile invalide: ${relative}`);
  }
  if (template.console?.command != null) {
    const command = template.console.command;
    if (!Array.isArray(command) || command.some((item) => typeof item !== "string")) {
      throw new HttpError(400, "Console de template invalide");
    }
  }
  return template;
}

export function interpolate(value, variables) {
  return String(value).replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, key) => variables[key] ?? "");
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    if (error instanceof SyntaxError) {
      console.error(`Fichier JSON illisible, valeur par défaut utilisée: ${file}`);
      return fallback;
    }
    throw error;
  }
}

export async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

/** Sérialise des tâches asynchrones pour éviter les écritures concurrentes. */
export function createMutex() {
  let queue = Promise.resolve();
  return function locked(task) {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

export async function resolveExecutable(name) {
  if (name.includes(path.sep)) {
    await access(name, fsConstants.X_OK);
    return path.resolve(name);
  }
  const directories = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const directory of directories) {
    const candidate = path.join(directory, name);
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Candidat suivant.
    }
  }
  throw new Error(`${name} introuvable dans PATH`);
}

export function formatUptime(started) {
  const time = started instanceof Date ? started.getTime() : Date.parse(started);
  if (!Number.isFinite(time)) return "—";
  const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}j ${String(hours).padStart(2, "0")}h`;
  if (hours) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${minutes}m`;
}

/** Traduit l'état Docker brut vers le vocabulaire de l'interface. */
export function normalizeStatus(state) {
  if (!state) return "offline";
  if (state.Restarting) return "starting";
  if (state.Running) return state.Health?.Status === "starting" ? "starting" : "online";
  if (state.Status === "paused") return "paused";
  if (state.Status === "exited" && Number(state.ExitCode) > 0) return "error";
  return "offline";
}

export class DockerEngine {
  constructor(binary = process.env.PINPANEL_DOCKER_BIN || "docker") {
    this.binary = binary;
  }

  async run(args, options = {}) {
    try {
      const result = await execFileAsync(this.binary, args, {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        timeout: options.timeout ?? 120_000,
      });
      return result.stdout.trim();
    } catch (error) {
      if (options.tolerateFailure && typeof error.stdout === "string") return error.stdout.trim();
      const message = String(error.stderr || error.message || "Commande Docker échouée").trim();
      if (error.code === "ENOENT") throw new HttpError(503, "Docker n’est pas installé sur l’hôte");
      if (/No such (object|container)/i.test(message)) throw new HttpError(404, "Conteneur introuvable");
      if (/port is already allocated|address already in use/i.test(message)) throw new HttpError(409, "Ce port est déjà utilisé sur l’hôte");
      throw new HttpError(502, message);
    }
  }

  stream(args) {
    return spawn(this.binary, args, { stdio: ["ignore", "pipe", "pipe"] });
  }

  async available() {
    try {
      await this.version();
      return true;
    } catch {
      return false;
    }
  }

  version() {
    return this.run(["version", "--format", "{{.Server.Version}}"], { timeout: 5_000 });
  }

  async exists(name) {
    try {
      await this.run(["inspect", "--type", "container", name], { timeout: 10_000 });
      return true;
    } catch {
      return false;
    }
  }

  /** États de plusieurs conteneurs en un seul appel Docker. */
  async inspectMany(names) {
    const states = new Map();
    if (!names.length) return states;
    const output = await this.run(["inspect", "--type", "container", "--format", "{{.Name}}\t{{json .State}}", ...names], {
      timeout: 20_000,
      tolerateFailure: true,
    });
    for (const line of output.split("\n")) {
      const separator = line.indexOf("\t");
      if (separator < 0) continue;
      const name = line.slice(0, separator).replace(/^\//, "");
      try {
        states.set(name, JSON.parse(line.slice(separator + 1)));
      } catch {
        // Ligne inattendue: conteneur ignoré.
      }
    }
    return states;
  }

  async inspect(name) {
    return JSON.parse(await this.run(["inspect", "--type", "container", name, "--format", "{{json .State}}"]));
  }

  /** Métriques de plusieurs conteneurs en un seul appel `docker stats`. */
  async statsMany(names) {
    const metrics = new Map();
    if (!names.length) return metrics;
    const output = await this.run(["stats", "--no-stream", "--format", "{{json .}}", ...names], {
      timeout: 20_000,
      tolerateFailure: true,
    }).catch(() => "");
    for (const line of output.split("\n")) {
      if (!line.trim().startsWith("{")) continue;
      let raw;
      try {
        raw = JSON.parse(line);
      } catch {
        continue;
      }
      const name = String(raw.Name || "").replace(/^\//, "");
      if (!name) continue;
      metrics.set(name, {
        cpu: Number.parseFloat(raw.CPUPerc) || 0,
        ramUsed: raw.MemUsage?.split("/")[0]?.trim() || "0 B",
        ramTotal: raw.MemUsage?.split("/")[1]?.trim() || "—",
        ram: Number.parseFloat(raw.MemPerc) || 0,
        network: raw.NetIO || "0 B / 0 B",
        disk: raw.BlockIO?.split("/")[0]?.trim() || "0 B",
      });
    }
    return metrics;
  }

  async stats(name) {
    const metrics = await this.statsMany([name]);
    return metrics.get(name) ?? { cpu: 0, ram: 0, ramUsed: "0 B", ramTotal: "—", network: "0 B / 0 B", disk: "0 B" };
  }

  /** Ports hôte déjà publiés par des conteneurs Docker en fonctionnement. */
  async usedHostPorts() {
    const ports = new Set();
    const output = await this.run(["ps", "--format", "{{.Ports}}"], { timeout: 10_000 }).catch(() => "");
    for (const match of output.matchAll(/(?::|^|,\s*)(\d+)->\d+\//g)) ports.add(Number(match[1]));
    return ports;
  }

  async remove(name, { force = true } = {}) {
    const args = ["rm", "-v", name];
    if (force) args.splice(1, 0, "-f");
    await this.run(args, { timeout: 120_000 });
  }

  buildCreateArgs(server, template, dataDir) {
    const containerName = containerNameFor(server);
    const variables = { ...(template.environment || {}), ...(server.environment || {}) };
    const args = [
      "create",
      "--name",
      containerName,
      "--label",
      "pinpanel.managed=true",
      "--label",
      `pinpanel.server_id=${server.id}`,
      "--restart",
      "unless-stopped",
    ];
    const resources = { ...(template.resources || {}), ...(server.resources || {}) };
    if (resources.cpu) args.push("--cpus", String(resources.cpu));
    if (resources.memory) args.push("--memory", String(resources.memory));
    const mountPath = template.container?.mountPath || "/data";
    args.push("--mount", `type=bind,src=${path.resolve(dataDir)},dst=${mountPath}`);
    if (template.container?.workdir) args.push("--workdir", template.container.workdir);
    for (const [key, value] of Object.entries(variables)) args.push("--env", `${key}=${interpolate(value, variables)}`);
    for (const port of template.container?.ports || []) {
      const host = server.ports?.[String(port.container)] ?? port.host ?? port.container;
      args.push("--publish", `${host}:${port.container}/${port.protocol || "tcp"}`);
    }
    args.push(template.image);
    if (template.start?.length) args.push(...template.start.map((part) => interpolate(part, variables)));
    return { containerName, args };
  }

  async create(server, template, dataDir, { start = true } = {}) {
    const { containerName, args } = this.buildCreateArgs(server, template, dataDir);
    await this.run(args, { timeout: 300_000 });
    if (!start) return containerName;
    try {
      await this.run(["start", containerName], { timeout: 300_000 });
    } catch (error) {
      await this.run(["rm", "-f", containerName]).catch(() => {});
      throw error;
    }
    return containerName;
  }
}

export function containerNameFor(server) {
  return `pinpanel-${server.id}-${slugify(server.name)}`;
}
