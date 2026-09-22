import { createServer } from "node:net";
import { spawnSync } from "node:child_process";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveExecutable } from "./lib.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const dataRoot = path.resolve(process.env.PINPANEL_DATA_DIR || path.join(projectRoot, "data"));
const agentPort = Number(process.env.PINPANEL_PORT || 8787);
const checks = [];

function run(binary, args) {
  const result = spawnSync(binary, args, { encoding: "utf8", timeout: 10_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || `${binary} a échoué`).trim());
  return result.stdout.trim();
}

async function check(name, fn) {
  try {
    checks.push({ name, level: "ok", detail: String((await fn()) || "OK") });
  } catch (error) {
    checks.push({ name, level: error?.warning ? "warn" : "fail", detail: String(error.message || error).trim() });
  }
}

function warning(message) {
  const error = new Error(message);
  error.warning = true;
  return error;
}

async function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

await check("Node.js", () => {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) throw new Error(`Node ${process.versions.node}: version 22.13 ou plus récente requise`);
  return process.versions.node;
});

await check("Docker", async () => {
  const binary = await resolveExecutable(process.env.PINPANEL_DOCKER_BIN || "docker");
  const version = run(binary, ["version", "--format", "{{.Server.Version}}"]);
  return `${version} (${binary})`;
});

await check("Conteneurs PinPanel", async () => {
  const binary = await resolveExecutable(process.env.PINPANEL_DOCKER_BIN || "docker");
  const output = run(binary, ["ps", "-a", "--filter", "label=pinpanel.managed=true", "--format", "{{.Names}}"]);
  const names = output.split("\n").filter(Boolean);
  return names.length ? `${names.length} conteneur(s): ${names.join(", ")}` : "aucun conteneur géré pour l’instant";
});

await check("tar", async () => run(await resolveExecutable("tar"), ["--version"]).split("\n")[0]);

await check("Répertoire de données", async () => {
  await mkdir(dataRoot, { recursive: true });
  const probe = path.join(dataRoot, `.doctor-${process.pid}`);
  await writeFile(probe, "ok");
  await unlink(probe);
  return dataRoot;
});

await check(`Port ${agentPort}`, async () => {
  if (!(await portIsFree(agentPort))) throw warning(`déjà utilisé — un agent PinPanel tourne peut-être déjà`);
  return "disponible";
});

await check("Exposition réseau", () => {
  const host = process.env.PINPANEL_HOST || "127.0.0.1";
  const token = process.env.PINPANEL_TOKEN || "";
  if (host !== "127.0.0.1" && host !== "localhost" && !token) {
    throw new Error(`PINPANEL_HOST=${host} sans PINPANEL_TOKEN: l’API serait ouverte sans authentification`);
  }
  if (token && token.length < 24) throw warning("PINPANEL_TOKEN fait moins de 24 caractères");
  return host === "127.0.0.1" || host === "localhost" ? "accès local uniquement" : `${host} protégé par jeton`;
});

const symbols = { ok: "✓", warn: "!", fail: "✗" };
for (const item of checks) console.log(`${symbols[item.level]} ${item.name}: ${item.detail}`);

if (checks.some((item) => item.level === "fail")) {
  console.error("\nPinPanel n’est pas prêt. Corrigez les éléments marqués ✗.");
  process.exitCode = 1;
} else if (checks.some((item) => item.level === "warn")) {
  console.log("\nPinPanel peut démarrer, mais vérifiez les avertissements marqués !.");
} else {
  console.log("\nPinPanel est prêt. Lancez: npm run panel");
}
