import { spawn } from "node:child_process";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const agentPort = Number(process.env.PINPANEL_PORT || 8787);
const agentHost = process.env.PINPANEL_HOST || "127.0.0.1";
const uiPort = Number(process.env.PINPANEL_UI_PORT || 5173);
const children = [];
let shuttingDown = false;

function launch(label, command, args, env = {}) {
  const child = spawn(command, args, { cwd: projectRoot, stdio: "inherit", env: { ...process.env, ...env } });
  children.push(child);
  child.on("error", (error) => {
    console.error(`${label}: démarrage impossible (${error.message})`);
    shutdown(1);
  });
  child.on("exit", (code, signal) => {
    if (shuttingDown || signal || code === 0) return;
    console.error(`${label} s’est arrêté avec le code ${code}.`);
    shutdown(code || 1);
  });
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) if (!child.killed) child.kill("SIGTERM");
  const timer = setTimeout(() => {
    for (const child of children) if (!child.killed) child.kill("SIGKILL");
    process.exit(code);
  }, 4_000);
  timer.unref();
  Promise.all(children.map((child) => (child.exitCode === null ? new Promise((resolve) => child.once("exit", resolve)) : null))).then(() => {
    clearTimeout(timer);
    process.exit(code);
  });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

/** Attend que l'agent réponde avant d'annoncer l'interface. */
async function waitForAgent(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  const headers = process.env.PINPANEL_TOKEN ? { authorization: `Bearer ${process.env.PINPANEL_TOKEN}` } : {};
  while (Date.now() < deadline && !shuttingDown) {
    try {
      const response = await fetch(`http://${agentHost === "0.0.0.0" ? "127.0.0.1" : agentHost}:${agentPort}/api/status`, { headers });
      if (response.ok) return response.json();
    } catch {
      // L'agent n'écoute pas encore.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return null;
}

launch("agent", process.execPath, ["agent/server.mjs"]);
launch("interface", process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev"]);

const status = await waitForAgent();
if (!status) {
  console.warn("⚠  L’agent n’a pas répondu: l’interface restera en mode hors ligne.");
} else if (!status.docker.available) {
  console.warn("⚠  Docker n’est pas joignable — lancez `npm run doctor` pour diagnostiquer.");
} else {
  console.log(`✓ Agent PinPanel prêt (Docker ${status.docker.version}).`);
}
console.log(`PinPanel démarre. Ouvrez http://localhost:${uiPort} quand l’interface est prête.`);
