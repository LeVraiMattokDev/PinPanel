import http from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DockerEngine } from "./lib.mjs";
import { Store } from "./store.mjs";
import { TemplateRegistry } from "./templates.mjs";
import { createHandler, hostStatus } from "./api.mjs";
import { startScheduler } from "./schedules.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");

export async function createContext(options = {}) {
  const dataRoot = path.resolve(options.dataRoot || process.env.PINPANEL_DATA_DIR || path.join(projectRoot, "data"));
  const templateRoot = path.resolve(options.templateRoot || process.env.PINPANEL_TEMPLATE_DIR || path.join(projectRoot, "templates"));
  const paths = {
    projectRoot,
    dataRoot,
    templateRoot,
    serversRoot: path.join(dataRoot, "servers"),
    backupRoot: path.join(dataRoot, "backups"),
    stateFile: path.join(dataRoot, "state.json"),
  };
  await mkdir(paths.serversRoot, { recursive: true });
  await mkdir(paths.backupRoot, { recursive: true });
  const version = await readFile(path.join(projectRoot, "package.json"), "utf8")
    .then((raw) => JSON.parse(raw).version)
    .catch(() => "0.0.0");
  return {
    paths,
    version,
    startedAt: new Date().toISOString(),
    token: options.token ?? process.env.PINPANEL_TOKEN ?? "",
    docker: options.docker ?? new DockerEngine(),
    templates: new TemplateRegistry(paths.templateRoot),
    store: await Store.open(paths.stateFile),
    snapshot: null,
    snapshotPending: null,
  };
}

export async function startAgent(options = {}) {
  const ctx = await createContext(options);
  const host = options.host || process.env.PINPANEL_HOST || "127.0.0.1";
  const port = Number(options.port || process.env.PINPANEL_PORT || 8787);
  const server = http.createServer(createHandler(ctx));
  server.headersTimeout = 30_000;
  server.requestTimeout = 15 * 60_000;
  const stopScheduler = startScheduler(ctx);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const close = async () => {
    stopScheduler();
    await new Promise((resolve) => server.close(resolve));
  };
  return { ctx, server, host, port, close };
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isEntrypoint) {
  try {
    const agent = await startAgent();
    const mode = agent.ctx.token ? "jeton requis" : "accès local uniquement";
    console.log(`PinPanel agent listening on http://${agent.host}:${agent.port} (${mode})`);
    if (!agent.ctx.token && agent.host !== "127.0.0.1" && agent.host !== "localhost") {
      console.warn("⚠  L’agent écoute hors de localhost sans PINPANEL_TOKEN: définissez un jeton avant toute exposition réseau.");
    }
    const status = await hostStatus(agent.ctx);
    if (!status.docker.available) console.warn("⚠  Docker n’est pas joignable: les actions sur les conteneurs échoueront.");
    let closing = false;
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.on(signal, () => {
        if (closing) process.exit(0);
        closing = true;
        console.log("\nArrêt de l’agent PinPanel…");
        agent.close().then(
          () => process.exit(0),
          () => process.exit(1),
        );
        setTimeout(() => process.exit(0), 3_000).unref();
      });
    }
  } catch (error) {
    if (error?.code === "EADDRINUSE") {
      console.error(`Le port ${process.env.PINPANEL_PORT || 8787} est déjà utilisé. Arrêtez l’instance existante ou changez PINPANEL_PORT.`);
    } else {
      console.error("Démarrage de l’agent impossible:", error);
    }
    process.exit(1);
  }
}
