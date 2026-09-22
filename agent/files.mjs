import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { HttpError, assertSafeRelativePath } from "./lib.mjs";

const TEXT_READ_LIMIT = 2 * 1024 * 1024;
const DOWNLOAD_LIMIT = 256 * 1024 * 1024;

/**
 * Résout un chemin dans le volume en refusant les évasions lexicales *et* les
 * liens symboliques qui pointent hors du volume.
 */
export async function resolveInside(root, requested = ".") {
  const target = assertSafeRelativePath(root, requested);
  const resolvedRoot = await realpath(root).catch(() => path.resolve(root));
  let real;
  try {
    real = await realpath(target);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    // Le fichier n'existe pas encore: le parent existant doit rester dans le volume.
    const parent = await realpath(path.dirname(target)).catch(() => null);
    if (parent && parent !== resolvedRoot && !parent.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new HttpError(403, "Accès hors du volume interdit");
    }
    return target;
  }
  if (real !== resolvedRoot && !real.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new HttpError(403, "Accès hors du volume interdit");
  }
  return target;
}

function looksBinary(buffer) {
  const sample = buffer.subarray(0, 8000);
  if (sample.includes(0)) return true;
  let suspicious = 0;
  for (const byte of sample) {
    if (byte < 7 || (byte > 14 && byte < 32)) suspicious++;
  }
  return suspicious / Math.max(1, sample.length) > 0.1;
}

export async function listDirectory(root, relative) {
  const target = await resolveInside(root, relative);
  const entries = await readdir(target, { withFileTypes: true });
  const items = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(target, entry.name);
      const info = await lstat(full).catch(() => null);
      const symlink = Boolean(info?.isSymbolicLink());
      const resolved = symlink ? await stat(full).catch(() => null) : info;
      return {
        name: entry.name,
        directory: Boolean(resolved?.isDirectory()),
        symlink,
        size: resolved?.size ?? 0,
        modifiedAt: (resolved?.mtime ?? new Date(0)).toISOString(),
      };
    }),
  );
  items.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, "fr"));
  return {
    type: "directory",
    path: toRelative(root, target),
    parent: toRelative(root, target) ? toRelative(root, path.dirname(target)) : null,
    entries: items,
  };
}

export async function readEntry(root, relative) {
  const target = await resolveInside(root, relative);
  const info = await stat(target).catch((error) => {
    if (error.code === "ENOENT") throw new HttpError(404, "Fichier introuvable");
    throw error;
  });
  if (info.isDirectory()) return listDirectory(root, relative);
  if (info.size > TEXT_READ_LIMIT) {
    return { type: "file", path: toRelative(root, target), size: info.size, binary: true, truncated: true, content: "" };
  }
  const buffer = await readFile(target);
  const binary = looksBinary(buffer);
  return {
    type: "file",
    path: toRelative(root, target),
    size: info.size,
    binary,
    truncated: false,
    modifiedAt: info.mtime.toISOString(),
    content: binary ? "" : buffer.toString("utf8"),
  };
}

export async function openDownload(root, relative) {
  const target = await resolveInside(root, relative);
  const info = await stat(target).catch((error) => {
    if (error.code === "ENOENT") throw new HttpError(404, "Fichier introuvable");
    throw error;
  });
  if (info.isDirectory()) throw new HttpError(400, "Impossible de télécharger un dossier");
  if (info.size > DOWNLOAD_LIMIT) throw new HttpError(413, "Fichier trop volumineux pour le téléchargement");
  return { target, size: info.size, name: path.basename(target) };
}

export async function writeEntry(root, relative, content, encoding = "utf8") {
  if (typeof relative !== "string" || !relative.trim()) throw new HttpError(400, "Chemin requis");
  const target = await resolveInside(root, relative);
  const existing = await lstat(target).catch(() => null);
  if (existing?.isDirectory()) throw new HttpError(409, "Un dossier porte déjà ce nom");
  await mkdir(path.dirname(target), { recursive: true });
  const payload = encoding === "base64" ? Buffer.from(String(content ?? ""), "base64") : String(content ?? "");
  await writeFile(target, payload);
  const info = await stat(target);
  return { ok: true, path: toRelative(root, target), size: info.size };
}

export async function createDirectory(root, relative) {
  if (typeof relative !== "string" || !relative.trim()) throw new HttpError(400, "Chemin requis");
  const target = await resolveInside(root, relative);
  await mkdir(target, { recursive: true });
  return { ok: true, path: toRelative(root, target) };
}

export async function renameEntry(root, from, to) {
  const source = await resolveInside(root, from);
  const destination = await resolveInside(root, to);
  if (source === path.resolve(root)) throw new HttpError(400, "Impossible de renommer la racine du volume");
  await mkdir(path.dirname(destination), { recursive: true });
  await rename(source, destination).catch((error) => {
    if (error.code === "ENOENT") throw new HttpError(404, "Fichier introuvable");
    throw error;
  });
  return { ok: true, path: toRelative(root, destination) };
}

export async function deleteEntry(root, relative) {
  const target = await resolveInside(root, relative);
  if (target === path.resolve(root)) throw new HttpError(400, "Impossible de supprimer la racine du volume");
  const info = await lstat(target).catch(() => null);
  if (!info) throw new HttpError(404, "Fichier introuvable");
  await rm(target, { recursive: true, force: true });
  return { ok: true, path: toRelative(root, target) };
}

function toRelative(root, target) {
  const relative = path.relative(path.resolve(root), target);
  return relative === "" ? "" : relative;
}
