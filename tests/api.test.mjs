import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const projectRoot = path.resolve(import.meta.dirname, "..");
const fakeDocker = path.join(projectRoot, "tests", "fake-docker.mjs");

async function startAgent(t, { port, token = "" } = {}) {
  await chmod(fakeDocker, 0o755);
  const data = await mkdtemp(path.join(os.tmpdir(), "pinpanel-api-"));
  const child = spawn(process.execPath, ["agent/server.mjs"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      PINPANEL_PORT: String(port),
      PINPANEL_DATA_DIR: data,
      PINPANEL_DOCKER_BIN: fakeDocker,
      PINPANEL_TOKEN: token,
      FAKE_DOCKER_STATE: path.join(data, "docker.json"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(String(chunk)));
  t.after(async () => {
    child.kill("SIGKILL");
    await rm(data, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`agent timeout: ${stderr.join("")}`)), 8000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`agent exited (${code}): ${stderr.join("")}`)));
  });

  const call = async (route, options = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      ...options,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
    });
    const payload = response.headers.get("content-type")?.includes("json") ? await response.json() : await response.text();
    return { response, payload };
  };
  const request = async (route, options = {}) => {
    const { response, payload } = await call(route, options);
    assert.ok(response.ok, `${route} → ${response.status} ${JSON.stringify(payload)}`);
    return payload;
  };
  return { data, request, call };
}

test("l’agent provisionne et pilote un serveur défini par template", async (t) => {
  const { request } = await startAgent(t, { port: 18871 });

  const status = await request("/api/status");
  assert.equal(status.docker.available, true);
  assert.equal(status.docker.version, "28.0.0-test");
  assert.equal(status.authRequired, false);

  const created = await request("/api/servers", {
    method: "POST",
    body: JSON.stringify({ name: "Integration", templateId: "generic", ports: { 8080: 18080 } }),
  });
  assert.equal(created.server.status, "online");
  assert.equal(created.server.port, 18080);
  const id = created.server.id;

  const listed = await request("/api/servers");
  assert.equal(listed.servers.length, 1);
  assert.equal(listed.servers[0].ramUsed, "128MiB");
  assert.equal(listed.servers[0].cpu, 12.5);

  await request(`/api/servers/${id}/action`, { method: "POST", body: JSON.stringify({ action: "restart" }) });
  const stopped = await request(`/api/servers/${id}/action`, { method: "POST", body: JSON.stringify({ action: "stop" }) });
  assert.equal(stopped.server.status, "offline");
  await request(`/api/servers/${id}/action`, { method: "POST", body: JSON.stringify({ action: "start" }) });

  const renamed = await request(`/api/servers/${id}`, { method: "PATCH", body: JSON.stringify({ name: "Integration v2" }) });
  assert.equal(renamed.server.name, "Integration v2");
  assert.equal(renamed.server.status, "online", "le conteneur recréé doit redémarrer");

  const logs = await request(`/api/servers/${id}/logs?tail=10`);
  assert.match(logs.logs, /fake container ready/);
});

test("le gestionnaire de fichiers protège le volume et couvre le CRUD", async (t) => {
  const { request, call } = await startAgent(t, { port: 18872 });
  const created = await request("/api/servers", { method: "POST", body: JSON.stringify({ name: "Files", templateId: "generic" }) });
  const id = created.server.id;

  const root = await request(`/api/servers/${id}/files`);
  assert.equal(root.type, "directory");
  assert.ok(root.entries.some((entry) => entry.name === "start.sh"), "le seedFile doit exister");

  await request(`/api/servers/${id}/files`, { method: "PUT", body: JSON.stringify({ path: "config/app.conf", content: "mode=test\n" }) });
  const file = await request(`/api/servers/${id}/files?path=config/app.conf`);
  assert.equal(file.type, "file");
  assert.equal(file.binary, false);
  assert.match(file.content, /mode=test/);

  await request(`/api/servers/${id}/files`, { method: "PUT", body: JSON.stringify({ path: "logo.bin", content: "AAECAwAA", encoding: "base64" }) });
  const binary = await request(`/api/servers/${id}/files?path=logo.bin`);
  assert.equal(binary.binary, true, "un fichier binaire ne doit pas être renvoyé comme du texte");

  await request(`/api/servers/${id}/files/directory`, { method: "POST", body: JSON.stringify({ path: "plugins" }) });
  await request(`/api/servers/${id}/files/rename`, { method: "POST", body: JSON.stringify({ from: "config/app.conf", to: "config/app.ini" }) });
  const renamed = await request(`/api/servers/${id}/files?path=config`);
  assert.deepEqual(renamed.entries.map((entry) => entry.name), ["app.ini"]);

  await request(`/api/servers/${id}/files?path=${encodeURIComponent("logo.bin")}`, { method: "DELETE" });
  const afterDelete = await request(`/api/servers/${id}/files`);
  assert.ok(!afterDelete.entries.some((entry) => entry.name === "logo.bin"));

  const escape = await call(`/api/servers/${id}/files?path=${encodeURIComponent("../../../etc/passwd")}`);
  assert.equal(escape.response.status, 403);
  const escapeWrite = await call(`/api/servers/${id}/files`, { method: "PUT", body: JSON.stringify({ path: "../escape.txt", content: "x" }) });
  assert.equal(escapeWrite.response.status, 403);
});

test("backups: création, listing, restauration et suppression", async (t) => {
  const { request, call } = await startAgent(t, { port: 18873 });
  const created = await request("/api/servers", { method: "POST", body: JSON.stringify({ name: "Backup", templateId: "generic" }) });
  const id = created.server.id;

  await request(`/api/servers/${id}/files`, { method: "PUT", body: JSON.stringify({ path: "keep.txt", content: "original\n" }) });
  const backup = await request(`/api/servers/${id}/backups`, { method: "POST", body: "{}" });
  assert.match(backup.backup.name, /^server-\d+-.*\.tar\.gz$/);

  await request(`/api/servers/${id}/files`, { method: "PUT", body: JSON.stringify({ path: "keep.txt", content: "modifié\n" }) });
  const restored = await request(`/api/backups/${backup.backup.name}/restore`, { method: "POST", body: "{}" });
  assert.equal(restored.ok, true);
  const file = await request(`/api/servers/${id}/files?path=keep.txt`);
  assert.match(file.content, /original/, "la restauration doit rétablir le contenu sauvegardé");

  const list = await request("/api/backups");
  assert.equal(list.backups.length, 1);

  const bad = await call("/api/backups/..%2Fstate.json/restore", { method: "POST", body: "{}" });
  assert.ok(bad.response.status >= 400, "un nom d’archive hors dossier doit être refusé");

  await request(`/api/backups/${backup.backup.name}`, { method: "DELETE" });
  assert.equal((await request("/api/backups")).backups.length, 0);
});

test("tâches planifiées et journal d’activité", async (t) => {
  const { request, call } = await startAgent(t, { port: 18874 });
  const created = await request("/api/servers", { method: "POST", body: JSON.stringify({ name: "Sched", templateId: "generic" }) });
  const id = created.server.id;

  const schedule = await request("/api/schedules", { method: "POST", body: JSON.stringify({ serverId: id, action: "backup", time: "03:30" }) });
  assert.equal(schedule.schedule.action, "backup");
  assert.equal(schedule.schedule.enabled, true);

  const invalid = await call("/api/schedules", { method: "POST", body: JSON.stringify({ serverId: id, action: "backup", time: "25:00" }) });
  assert.equal(invalid.response.status, 400);

  const patched = await request(`/api/schedules/${schedule.schedule.id}`, { method: "PATCH", body: JSON.stringify({ enabled: false }) });
  assert.equal(patched.schedule.enabled, false);
  await request(`/api/schedules/${schedule.schedule.id}`, { method: "DELETE" });
  assert.equal((await request("/api/schedules")).schedules.length, 0);

  const activity = await request("/api/activity");
  assert.ok(activity.activity.some((event) => event.action === "server.create"), "la création doit être journalisée");
});

test("la reconfiguration recrée le conteneur sans toucher au volume", async (t) => {
  const { request } = await startAgent(t, { port: 18879 });
  const created = await request("/api/servers", { method: "POST", body: JSON.stringify({ name: "Config", templateId: "generic" }) });
  const id = created.server.id;
  await request(`/api/servers/${id}/files`, { method: "PUT", body: JSON.stringify({ path: "garde.txt", content: "intact\n" }) });

  const updated = await request(`/api/servers/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ name: "Config", environment: { TZ: "Europe/Zurich" }, resources: { memory: "256M", cpu: 2 }, ports: { 8080: 19099 } }),
  });
  assert.equal(updated.server.port, 19099);
  assert.equal(updated.server.environment.TZ, "Europe/Zurich");
  assert.equal(updated.server.resources.memory, "256M");
  assert.equal(updated.server.status, "online", "le conteneur qui tournait doit être relancé");

  const file = await request(`/api/servers/${id}/files?path=garde.txt`);
  assert.match(file.content, /intact/, "le volume doit survivre à la recréation");
});

test("suppression de serveur et nettoyage des ressources", async (t) => {
  const { request, call } = await startAgent(t, { port: 18875 });
  const created = await request("/api/servers", { method: "POST", body: JSON.stringify({ name: "Jetable", templateId: "generic" }) });
  const id = created.server.id;
  await request("/api/schedules", { method: "POST", body: JSON.stringify({ serverId: id, action: "restart", time: "04:00" }) });

  const removed = await request(`/api/servers/${id}?files=delete`, { method: "DELETE" });
  assert.equal(removed.filesDeleted, true);
  assert.equal((await request("/api/servers")).servers.length, 0);
  assert.equal((await request("/api/schedules")).schedules.length, 0, "les tâches du serveur supprimé doivent disparaître");
  assert.equal((await call(`/api/servers/${id}`)).response.status, 404);
});

test("un port déjà attribué est refusé avant tout appel Docker", async (t) => {
  const { request, call } = await startAgent(t, { port: 18876 });
  await request("/api/servers", { method: "POST", body: JSON.stringify({ name: "A", templateId: "generic", ports: { 8080: 9100 } }) });
  const conflict = await call("/api/servers", { method: "POST", body: JSON.stringify({ name: "B", templateId: "generic", ports: { 8080: 9100 } }) });
  assert.equal(conflict.response.status, 409);
  assert.match(conflict.payload.error, /déjà attribué/);
});

test("le jeton protège l’API et les entrées invalides sont rejetées", async (t) => {
  const token = "jeton-de-test-très-long";
  const { request, call } = await startAgent(t, { port: 18877, token });

  const anonymous = await fetch("http://127.0.0.1:18877/api/status");
  assert.equal(anonymous.status, 401);
  const wrong = await fetch("http://127.0.0.1:18877/api/status", { headers: { authorization: "Bearer mauvais" } });
  assert.equal(wrong.status, 401);
  assert.equal((await request("/api/status")).authRequired, true);

  assert.equal((await call("/api/servers", { method: "POST", body: JSON.stringify({ templateId: "generic" }) })).response.status, 400);
  assert.equal((await call("/api/servers", { method: "POST", body: JSON.stringify({ name: "X", templateId: "inconnu" }) })).response.status, 404);
  assert.equal(
    (await call("/api/servers", { method: "POST", body: JSON.stringify({ name: "X", templateId: "generic", resources: { memory: "beaucoup" } }) })).response.status,
    400,
  );
  assert.equal((await call("/api/inexistant")).response.status, 404);
});

test("templates: enregistrement, refus des invalides et suppression protégée", async (t) => {
  const templateDir = await mkdtemp(path.join(os.tmpdir(), "pinpanel-tpl-"));
  await writeFile(path.join(templateDir, "generic.json"), JSON.stringify({
    id: "generic",
    name: "Générique",
    image: "busybox:1.37",
    container: { mountPath: "/app", ports: [{ container: 8080 }] },
    start: ["sh", "-c", "sleep 1"],
    resources: { cpu: 1, memory: "512M", disk: "1G" },
  }));
  await writeFile(path.join(templateDir, "casse.json"), "{ ceci n'est pas du json");
  const { request, call } = await startAgentWithTemplates(t, 18878, templateDir);

  const list = await request("/api/templates");
  assert.equal(list.templates.length, 1, "un template illisible ne doit pas casser le registre");

  const saved = await request("/api/templates", {
    method: "POST",
    body: JSON.stringify({ id: "perso", name: "Perso", image: "alpine:3.21", container: { mountPath: "/app" }, resources: { cpu: 1, memory: "256M", disk: "1G" } }),
  });
  assert.equal(saved.template.id, "perso");
  assert.equal((await request("/api/templates")).templates.length, 2);

  const rejected = await call("/api/templates", { method: "POST", body: JSON.stringify({ id: "MAJUSCULE", name: "x", image: "alpine", resources: {} }) });
  assert.equal(rejected.response.status, 400);

  await request("/api/servers", { method: "POST", body: JSON.stringify({ name: "Utilise", templateId: "perso" }) });
  const inUse = await call("/api/templates/perso", { method: "DELETE" });
  assert.equal(inUse.response.status, 409);
  await request("/api/templates/generic", { method: "DELETE" });
  assert.equal((await request("/api/templates")).templates.length, 1);

  await rm(templateDir, { recursive: true, force: true });
});

async function startAgentWithTemplates(t, port, templateDir) {
  const previous = process.env.PINPANEL_TEMPLATE_DIR;
  process.env.PINPANEL_TEMPLATE_DIR = templateDir;
  try {
    return await startAgent(t, { port });
  } finally {
    if (previous === undefined) delete process.env.PINPANEL_TEMPLATE_DIR;
    else process.env.PINPANEL_TEMPLATE_DIR = previous;
  }
}
