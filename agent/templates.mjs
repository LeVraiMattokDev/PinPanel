import { readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { HttpError, slugify, validateTemplate, writeJsonAtomic } from "./lib.mjs";

const CACHE_TTL = 2_000;

/** Registre de templates JSON lu sur disque, avec cache court et tolérance aux fichiers invalides. */
export class TemplateRegistry {
  constructor(directory) {
    this.directory = directory;
    this.cache = null;
    this.cachedAt = 0;
  }

  invalidate() {
    this.cache = null;
  }

  async list() {
    if (this.cache && Date.now() - this.cachedAt < CACHE_TTL) return this.cache;
    let files = [];
    try {
      files = (await readdir(this.directory)).filter((file) => file.endsWith(".json") && file !== "schema.json");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const templates = [];
    const invalid = [];
    for (const file of files.sort()) {
      const full = path.join(this.directory, file);
      try {
        templates.push(validateTemplate(JSON.parse(await readFile(full, "utf8"))));
      } catch (error) {
        invalid.push({ file, error: error.message });
      }
    }
    if (invalid.length) {
      for (const item of invalid) console.warn(`Template ignoré (${item.file}): ${item.error}`);
    }
    this.cache = templates;
    this.cachedAt = Date.now();
    return templates;
  }

  async byId(id) {
    const found = (await this.list()).find((template) => template.id === id);
    if (!found) throw new HttpError(404, "Template introuvable");
    return found;
  }

  async save(input) {
    const template = validateTemplate(input);
    const file = path.join(this.directory, `${slugify(template.id)}.json`);
    const existed = await stat(file).then(
      () => true,
      () => false,
    );
    await writeJsonAtomic(file, template);
    this.invalidate();
    return { template, created: !existed };
  }

  async remove(id) {
    if (!/^[a-z0-9-]+$/.test(String(id))) throw new HttpError(400, "Identifiant de template invalide");
    const file = path.join(this.directory, `${id}.json`);
    try {
      await unlink(file);
    } catch (error) {
      if (error.code === "ENOENT") throw new HttpError(404, "Template introuvable");
      throw error;
    }
    this.invalidate();
  }
}
