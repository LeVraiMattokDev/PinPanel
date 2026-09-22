import { createReadStream } from "node:fs";
import { execFile } from "node:child_process";
import os from "node:os";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { HttpError } from "./lib.mjs";
import { applyCors, authorize, createRateLimiter, createRouter, readBody, sendJson } from "./http.mjs";
import { createBackup, deleteBackup, listBackups, restoreBackup, backupFile } from "./backups.mjs";
import { createDirectory, deleteEntry, listDirectory, openDownload, readEntry, renameEntry, writeEntry } from "./files.mjs";
import { createSchedule, deleteSchedule, updateSchedule } from "./schedules.mjs";
import {
  createServer,
  deleteServer,
  listServers,
  readLogs,
  requireServer,
  runAction,
  sendCommand,
  serverVolume,
  showServer,
  updateServer,
} from "./servers.mjs";

const execFileAsync = promisify(execFile);
const UPLOAD_LIMIT = 48 * 1024 * 1024;

export async function hostStatus(ctx) {
  const available = await ctx.docker.available();
  let version = null;
  if (available) version = await ctx.docker.version().catch(() => null);
  const total = os.totalmem();
  const free = os.freemem();
  let disk = null;
  try {
    const { stdout } = await execFileAsync("df", ["-kP", ctx.paths.dataRoot], { timeout: 5_000 });
    const cells = stdout.trim().split("\n").at(-1).trim().split(/\s+/);
    disk = {
      total: Number(cells[1]) * 1024,
      used: Number(cells[2]) * 1024,
      available: Number(cells[3]) * 1024,
      percent: Number.parseFloat(cells[4]),
    };
  } catch {
    // `df` absent (Windows) ou point de montage illisible: espace disque non exposé.
  }
  return {
    agent: true,
    version: ctx.version,
    startedAt: ctx.startedAt,
    authRequired: Boolean(ctx.token),
    docker: { available, version },
    counts: { servers: ctx.store.servers.length, schedules: ctx.store.schedules.length },
    host: {
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      uptime: os.uptime(),
      cpuCount: os.cpus().length,
      load: os.loadavg(),
      memory: { total, used: total - free, free, percent: Math.round(((total - free) / total) * 100) },
      disk,
    },
  };
}

function buildRoutes(ctx) {
  const router = createRouter();
  const volumeOf = (params) => serverVolume(ctx, requireServer(ctx, params.id));

  router.get("/api/status", async () => hostStatus(ctx));
  router.get("/api/activity", async ({ url }) => {
    const limit = Math.min(300, Math.max(1, Number(url.searchParams.get("limit") || 100)));
    return { activity: ctx.store.activity.slice(0, limit) };
  });

  router.get("/api/templates", async () => ({ templates: await ctx.templates.list() }));
  router.post("/api/templates", async ({ req }) => {
    const { template, created } = await ctx.templates.save(await readBody(req));
    await ctx.store.log({ action: "template.save", target: template.id, detail: created ? "Créé" : "Mis à jour" });
    return { status: created ? 201 : 200, body: { template } };
  });
  router.delete("/api/templates/:id", async ({ params }) => {
    const inUse = ctx.store.servers.filter((server) => server.templateId === params.id);
    if (inUse.length) throw new HttpError(409, `Template utilisé par ${inUse.length} serveur(s)`);
    await ctx.templates.remove(params.id);
    await ctx.store.log({ action: "template.delete", target: params.id, level: "warning" });
    return { ok: true, id: params.id };
  });

  router.get("/api/servers", async ({ url }) => ({ servers: await listServers(ctx, { fresh: url.searchParams.get("fresh") === "1" }) }));
  router.post("/api/servers", async ({ req }) => ({ status: 201, body: { server: await createServer(ctx, await readBody(req)) } }));
  router.get("/api/servers/:id", async ({ params }) => ({ server: await showServer(ctx, requireServer(ctx, params.id)) }));
  router.patch("/api/servers/:id", async ({ params, req }) => ({ server: await updateServer(ctx, requireServer(ctx, params.id), await readBody(req)) }));
  router.delete("/api/servers/:id", async ({ params, url }) =>
    deleteServer(ctx, requireServer(ctx, params.id), { deleteFiles: url.searchParams.get("files") === "delete" }),
  );
  router.post("/api/servers/:id/action", async ({ params, req }) => ({
    server: await runAction(ctx, requireServer(ctx, params.id), (await readBody(req)).action),
  }));
  router.get("/api/servers/:id/logs", async ({ params, url }) => readLogs(ctx, requireServer(ctx, params.id), { tail: url.searchParams.get("tail") }));
  router.post("/api/servers/:id/command", async ({ params, req }) => sendCommand(ctx, requireServer(ctx, params.id), (await readBody(req)).command));
  router.post("/api/servers/:id/backups", async ({ params }) => ({ status: 201, body: { backup: await createBackup(ctx, requireServer(ctx, params.id)) } }));

  router.get("/api/servers/:id/files", async ({ params, url, res }) => {
    const root = volumeOf(params);
    const relative = url.searchParams.get("path") || ".";
    if (url.searchParams.get("download") === "1") {
      const { target, size, name } = await openDownload(root, relative);
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": size,
        "content-disposition": `attachment; filename="${name.replaceAll('"', "")}"`,
        "cache-control": "no-store",
      });
      await pipeline(createReadStream(target), res);
      return { handled: true };
    }
    return readEntry(root, relative);
  });
  router.put("/api/servers/:id/files", async ({ params, req }) => {
    const root = volumeOf(params);
    const input = await readBody(req, UPLOAD_LIMIT);
    const result = await writeEntry(root, input.path, input.content, input.encoding);
    await ctx.store.log({ action: "file.write", target: requireServer(ctx, params.id).name, detail: result.path });
    return result;
  });
  router.delete("/api/servers/:id/files", async ({ params, url }) => {
    const root = volumeOf(params);
    const result = await deleteEntry(root, url.searchParams.get("path") || "");
    await ctx.store.log({ action: "file.delete", target: requireServer(ctx, params.id).name, detail: result.path, level: "warning" });
    return result;
  });
  router.post("/api/servers/:id/files/directory", async ({ params, req }) => {
    const root = volumeOf(params);
    return { status: 201, body: await createDirectory(root, (await readBody(req)).path) };
  });
  router.post("/api/servers/:id/files/rename", async ({ params, req }) => {
    const root = volumeOf(params);
    const input = await readBody(req);
    return renameEntry(root, input.from, input.to);
  });
  router.get("/api/servers/:id/files/tree", async ({ params, url }) => listDirectory(volumeOf(params), url.searchParams.get("path") || "."));

  router.get("/api/backups", async () => ({ backups: await listBackups(ctx) }));
  router.post("/api/backups/:name/restore", async ({ params }) => restoreBackup(ctx, params.name));
  router.delete("/api/backups/:name", async ({ params }) => deleteBackup(ctx, params.name));
  router.get("/api/backups/:name/download", async ({ params, res }) => {
    const archive = backupFile(ctx, params.name);
    const { size } = await openDownload(ctx.paths.backupRoot, params.name);
    res.writeHead(200, {
      "content-type": "application/gzip",
      "content-length": size,
      "content-disposition": `attachment; filename="${params.name}"`,
      "cache-control": "no-store",
    });
    await pipeline(createReadStream(archive), res);
    return { handled: true };
  });

  router.get("/api/schedules", async () => ({ schedules: ctx.store.schedules }));
  router.post("/api/schedules", async ({ req }) => ({ status: 201, body: { schedule: await createSchedule(ctx, await readBody(req)) } }));
  router.patch("/api/schedules/:id", async ({ params, req }) => ({ schedule: await updateSchedule(ctx, params.id, await readBody(req)) }));
  router.delete("/api/schedules/:id", async ({ params }) => deleteSchedule(ctx, params.id));

  return router;
}

export function createHandler(ctx) {
  const router = buildRoutes(ctx);
  const limiter = createRateLimiter({ capacity: 120, refillPerSecond: 4 });

  return async function handle(req, res) {
    applyCors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (!authorize(req, ctx.token)) {
      sendJson(res, 401, { error: "Non autorisé" });
      return;
    }
    if (req.method !== "GET" && !limiter(req.socket.remoteAddress || "unknown")) {
      sendJson(res, 429, { error: "Trop de requêtes, réessayez dans quelques secondes" });
      return;
    }
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    } catch {
      sendJson(res, 400, { error: "URL invalide" });
      return;
    }
    try {
      const route = router.match(req.method, url.pathname);
      if (!route) {
        sendJson(res, 404, { error: "Route introuvable" });
        return;
      }
      const result = await route.handler({ req, res, url, params: route.params });
      if (result?.handled) return;
      if (result && typeof result === "object" && "status" in result && "body" in result) {
        sendJson(res, result.status, result.body);
        return;
      }
      sendJson(res, 200, result ?? { ok: true });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status >= 500) console.error(`[${req.method} ${url.pathname}]`, error);
      sendJson(res, status, { error: status === 500 ? "Erreur interne de l’agent" : error.message });
    }
  };
}
