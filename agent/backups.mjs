import { execFile } from "node:child_process";
import { mkdir, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { HttpError, assertSafeRelativePath } from "./lib.mjs";
import { serverVolume } from "./servers.mjs";

const execFileAsync = promisify(execFile);
const BACKUP_NAME = /^server-\d+-[a-zA-Z0-9.-]+\.tar\.gz$/;

export function backupFile(ctx, name) {
  if (!BACKUP_NAME.test(name)) throw new HttpError(400, "Nom de backup invalide");
  return assertSafeRelativePath(ctx.paths.backupRoot, name);
}

export async function createBackup(ctx, server, { reason = "manuel" } = {}) {
  const source = serverVolume(ctx, server);
  await mkdir(source, { recursive: true });
  await mkdir(ctx.paths.backupRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `server-${server.id}-${stamp}.tar.gz`;
  const target = path.join(ctx.paths.backupRoot, name);
  try {
    await execFileAsync("tar", ["-czf", target, "-C", source, "."], { timeout: 900_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    await unlink(target).catch(() => {});
    throw new HttpError(500, `Backup impossible: ${String(error.stderr || error.message).trim()}`);
  }
  const info = await stat(target);
  await ctx.store.log({ action: "backup.create", target: server.name, detail: `${name} (${reason})` });
  const pruned = await pruneBackups(ctx, server.id);
  return { name, serverId: server.id, serverName: server.name, size: info.size, createdAt: new Date().toISOString(), pruned };
}

export async function listBackups(ctx) {
  await mkdir(ctx.paths.backupRoot, { recursive: true });
  const files = (await readdir(ctx.paths.backupRoot)).filter((file) => BACKUP_NAME.test(file));
  const backups = await Promise.all(
    files.map(async (name) => {
      const info = await stat(path.join(ctx.paths.backupRoot, name)).catch(() => null);
      if (!info) return null;
      const serverId = Number(name.match(/^server-(\d+)-/)?.[1]);
      return {
        name,
        serverId,
        serverName: ctx.store.findServer(serverId)?.name || `Serveur ${serverId}`,
        orphan: !ctx.store.findServer(serverId),
        size: info.size,
        createdAt: info.mtime.toISOString(),
      };
    }),
  );
  return backups.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteBackup(ctx, name) {
  const archive = backupFile(ctx, name);
  try {
    await unlink(archive);
  } catch (error) {
    if (error.code === "ENOENT") throw new HttpError(404, "Backup introuvable");
    throw error;
  }
  await ctx.store.log({ action: "backup.delete", target: name, level: "warning" });
  return { ok: true, name };
}

/** Conserve au plus `PINPANEL_BACKUP_RETENTION` archives par serveur (0 = illimité). */
export async function pruneBackups(ctx, serverId) {
  const retention = Number(process.env.PINPANEL_BACKUP_RETENTION || 0);
  if (!Number.isFinite(retention) || retention <= 0) return [];
  const backups = (await listBackups(ctx)).filter((backup) => backup.serverId === Number(serverId));
  const excess = backups.slice(retention);
  for (const backup of excess) await unlink(path.join(ctx.paths.backupRoot, backup.name)).catch(() => {});
  return excess.map((backup) => backup.name);
}

async function assertSafeArchive(archive) {
  const { stdout } = await execFileAsync("tar", ["-tvzf", archive], { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const [entry, linkTarget] = line.split(" -> ");
    const name = entry.split(/\s+/).slice(5).join(" ") || entry;
    for (const candidate of [name, linkTarget]) {
      if (!candidate) continue;
      const cleaned = candidate.trim();
      if (cleaned.startsWith("/") || cleaned.split("/").includes("..")) throw new HttpError(400, "Archive non sûre");
    }
  }
}

/**
 * Restaure une archive: extraction dans un dossier temporaire, vérification,
 * puis bascule atomique du volume. Le conteneur est arrêté puis relancé s'il tournait.
 */
export async function restoreBackup(ctx, name) {
  const archive = backupFile(ctx, name);
  await stat(archive).catch(() => {
    throw new HttpError(404, "Backup introuvable");
  });
  const serverId = Number(name.match(/^server-(\d+)-/)?.[1]);
  const server = ctx.store.findServer(serverId);
  if (!server) throw new HttpError(404, "Serveur introuvable");
  await assertSafeArchive(archive);

  const volume = serverVolume(ctx, server);
  const serverRoot = path.dirname(volume);
  const staging = path.join(serverRoot, `.restore-${process.pid}-${Date.now()}`);
  const previous = path.join(serverRoot, `.previous-${process.pid}-${Date.now()}`);
  await mkdir(staging, { recursive: true });
  try {
    await execFileAsync("tar", ["-xzf", archive, "--no-same-owner", "-C", staging], { timeout: 900_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw new HttpError(500, `Extraction impossible: ${String(error.stderr || error.message).trim()}`);
  }

  const state = server.containerName
    ? await ctx.docker.inspectMany([server.containerName]).then((states) => states.get(server.containerName) ?? null, () => null)
    : null;
  const wasRunning = Boolean(state?.Running);
  if (wasRunning) await ctx.docker.run(["stop", "--time", "15", server.containerName], { timeout: 120_000 });
  try {
    await mkdir(volume, { recursive: true });
    await rename(volume, previous);
    await rename(staging, volume);
    await rm(previous, { recursive: true, force: true });
  } catch (error) {
    await rename(previous, volume).catch(() => {});
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw new HttpError(500, `Restauration impossible: ${error.message}`);
  } finally {
    if (wasRunning) await ctx.docker.run(["start", server.containerName], { timeout: 120_000 }).catch(() => {});
  }
  ctx.snapshot = null;
  await ctx.store.log({ action: "backup.restore", target: server.name, detail: name, level: "warning" });
  return { ok: true, serverId, name, restarted: wasRunning };
}
