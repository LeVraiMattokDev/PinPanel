import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DockerEngine, HttpError, assertSafeRelativePath, formatUptime, interpolate, normalizeStatus, slugify, validateTemplate } from "../agent/lib.mjs";
import { authorize, createRateLimiter, createRouter, originAllowed } from "../agent/http.mjs";
import { scheduleMatches, validateSchedule } from "../agent/schedules.mjs";
import { readEntry, resolveInside, writeEntry } from "../agent/files.mjs";

test("les chemins restent dans le volume du serveur", () => {
  const root = path.join(os.tmpdir(), "pinpanel-volume");
  assert.equal(assertSafeRelativePath(root, "config/server.yml"), path.join(root, "config/server.yml"));
  assert.throws(() => assertSafeRelativePath(root, "../../etc/passwd"), (error) => error instanceof HttpError && error.status === 403);
  assert.throws(() => assertSafeRelativePath(root, "/etc/passwd"), (error) => error.status === 403);
  assert.throws(() => assertSafeRelativePath(root, "a\0b"), (error) => error.status === 400);
});

test("un lien symbolique ne permet pas de sortir du volume", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "pinpanel-link-"));
  try {
    const root = path.join(base, "files");
    await writeEntry(root, "ok.txt", "contenu");
    await writeFile(path.join(base, "secret.txt"), "interdit");
    await symlink(path.join(base, "secret.txt"), path.join(root, "fuite.txt"));
    await assert.rejects(() => resolveInside(root, "fuite.txt"), (error) => error.status === 403);
    const file = await readEntry(root, "ok.txt");
    assert.equal(file.content, "contenu");
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("le contenu binaire n’est pas renvoyé comme du texte", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "pinpanel-bin-"));
  try {
    await writeEntry(root, "image.bin", Buffer.from([0, 1, 2, 3, 0, 255]).toString("base64"), "base64");
    const entry = await readEntry(root, "image.bin");
    assert.equal(entry.binary, true);
    assert.equal(entry.content, "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("les templates refusent identifiants, ports et images invalides", () => {
  assert.throws(() => validateTemplate({ id: "Bad ID", name: "Bad", image: "alpine:latest", resources: {}, container: { ports: [] } }), /Identifiant/);
  assert.throws(() => validateTemplate({ id: "bad", name: "Bad", image: "alpine:latest", resources: {}, container: { ports: [{ container: 70000 }] } }), /Ports/);
  assert.throws(() => validateTemplate({ id: "bad", name: "Bad", image: "ALPINE", resources: {} }), /Image/);
  assert.throws(() => validateTemplate({ id: "bad", name: "Bad", image: "alpine", resources: {}, seedFiles: { "../evade": "x" } }), /seedFile/);
  assert.throws(() => validateTemplate({ id: "bad", name: "Bad", image: "alpine", resources: {}, container: { mountPath: "relatif" } }), /mountPath/);
  assert.ok(validateTemplate({ id: "ok", name: "OK", image: "ghcr.io/org/app:1.2.3", resources: { cpu: 1 } }));
});

test("interpolation et slugs déterministes", () => {
  assert.equal(interpolate("--memory={{RAM}}", { RAM: "4G" }), "--memory=4G");
  assert.equal(interpolate("{{ABSENT}}", {}), "");
  assert.equal(slugify("Survie — Saison 4"), "survie-saison-4");
  assert.equal(slugify("???"), "server");
});

test("les états Docker sont traduits pour l’interface", () => {
  assert.equal(normalizeStatus(null), "offline");
  assert.equal(normalizeStatus({ Running: true }), "online");
  assert.equal(normalizeStatus({ Running: true, Health: { Status: "starting" } }), "starting");
  assert.equal(normalizeStatus({ Restarting: true }), "starting");
  assert.equal(normalizeStatus({ Running: false, Status: "exited", ExitCode: 137 }), "error");
  assert.equal(normalizeStatus({ Running: false, Status: "exited", ExitCode: 0 }), "offline");
  assert.equal(normalizeStatus({ Running: false, Status: "paused" }), "paused");
});

test("l’uptime reste lisible et robuste", () => {
  assert.equal(formatUptime(new Date(Date.now() - 5 * 60_000)), "5m");
  assert.match(formatUptime(new Date(Date.now() - 3 * 3600_000)), /^3h \d\dm$/);
  assert.match(formatUptime(new Date(Date.now() - 50 * 3600_000)), /^2j \d\dh$/);
  assert.equal(formatUptime("pas une date"), "—");
});

test("docker create applique isolation, ports, ressources et volume", async () => {
  const calls = [];
  class FakeDocker extends DockerEngine {
    async run(args) {
      calls.push(args);
      return "fake-container";
    }
  }
  const root = await mkdtemp(path.join(os.tmpdir(), "pinpanel-test-"));
  try {
    const engine = new FakeDocker("docker");
    const name = await engine.create(
      { id: 7, name: "API test", environment: { PORT: "3100" }, resources: { memory: "768M" }, ports: { 3000: 3100 } },
      {
        image: "node:22-alpine",
        environment: { NODE_ENV: "production" },
        resources: { cpu: 1, memory: "1G" },
        container: { mountPath: "/app", workdir: "/app", ports: [{ container: 3000, host: 3000 }] },
        start: ["npm", "start"],
      },
      root,
    );
    assert.equal(name, "pinpanel-7-api-test");
    const args = calls[0];
    assert.deepEqual(args.slice(0, 3), ["create", "--name", "pinpanel-7-api-test"]);
    assert.ok(args.includes("--cpus"));
    assert.ok(args.includes("768M"), "la limite du serveur écrase celle du template");
    assert.ok(args.includes("3100:3000/tcp"));
    assert.ok(args.includes(`type=bind,src=${path.resolve(root)},dst=/app`));
    assert.ok(args.includes("pinpanel.managed=true"));
    assert.deepEqual(calls[1], ["start", "pinpanel-7-api-test"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("les métriques de plusieurs conteneurs sont lues en un appel", async () => {
  class FakeDocker extends DockerEngine {
    async run() {
      return [
        JSON.stringify({ Name: "a", CPUPerc: "5.00%", MemUsage: "100MiB / 1GiB", MemPerc: "10.00%", NetIO: "1kB / 2kB", BlockIO: "0B / 0B" }),
        "ligne parasite",
        JSON.stringify({ Name: "b", CPUPerc: "0.00%", MemUsage: "10MiB / 1GiB", MemPerc: "1.00%" }),
      ].join("\n");
    }
  }
  const metrics = await new FakeDocker("docker").statsMany(["a", "b"]);
  assert.equal(metrics.size, 2);
  assert.equal(metrics.get("a").cpu, 5);
  assert.equal(metrics.get("a").ramUsed, "100MiB");
  assert.equal(metrics.get("b").disk, "0 B");
});

test("le routeur extrait les paramètres et distingue les méthodes", () => {
  const router = createRouter();
  router.get("/api/servers/:id", () => "get");
  router.post("/api/servers/:id/action", () => "action");
  assert.equal(router.match("GET", "/api/servers/12").params.id, "12");
  assert.equal(router.match("POST", "/api/servers/12/action").handler(), "action");
  assert.equal(router.match("GET", "/api/inconnu"), null);
  assert.throws(() => router.match("DELETE", "/api/servers/12"), (error) => error.status === 405);
});

test("l’autorisation exige le jeton et une origine connue", () => {
  const local = { headers: {}, socket: { remoteAddress: "127.0.0.1" } };
  const remote = { headers: {}, socket: { remoteAddress: "10.0.0.4" } };
  assert.equal(authorize(local, ""), true);
  assert.equal(authorize(remote, ""), false);
  assert.equal(authorize({ ...remote, headers: { authorization: "Bearer secret" } }, "secret"), true);
  assert.equal(authorize({ ...remote, headers: { authorization: "Bearer mauvais" } }, "secret"), false);
  assert.equal(authorize({ ...local, headers: { origin: "https://evil.example" } }, ""), false);
  assert.equal(originAllowed("http://localhost:5173"), true);
});

test("le limiteur de débit finit par refuser", () => {
  const take = createRateLimiter({ capacity: 3, refillPerSecond: 0 });
  assert.deepEqual([take("ip"), take("ip"), take("ip"), take("ip")], [true, true, true, false]);
  assert.equal(take("autre-ip"), true);
});

test("les tâches planifiées se déclenchent une seule fois par minute", () => {
  const date = new Date(2026, 8, 21, 3, 30);
  const schedule = { enabled: true, time: "03:30", dayOfWeek: null, lastRun: null };
  assert.equal(scheduleMatches(schedule, date), true);
  assert.equal(scheduleMatches({ ...schedule, enabled: false }, date), false);
  assert.equal(scheduleMatches({ ...schedule, time: "03:31" }, date), false);
  assert.equal(scheduleMatches({ ...schedule, dayOfWeek: (date.getDay() + 1) % 7 }, date), false);
  assert.equal(scheduleMatches({ ...schedule, dayOfWeek: date.getDay() }, date), true);
  assert.equal(scheduleMatches({ ...schedule, lastRun: "2026-09-21T03:30" }, date), false);
  assert.throws(() => validateSchedule({ serverId: 1, action: "rm -rf", time: "03:30" }), /Action invalide/);
  assert.throws(() => validateSchedule({ serverId: 1, action: "backup", time: "3h30" }), /Heure invalide/);
});
