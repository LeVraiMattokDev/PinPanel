#!/usr/bin/env node
// Faux moteur Docker utilisé par les tests: garde un état sur disque afin que
// create/start/stop/rm et les inspections se comportent comme un vrai démon.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const stateFile = process.env.FAKE_DOCKER_STATE || path.join(os.tmpdir(), "pinpanel-fake-docker.json");
mkdirSync(path.dirname(stateFile), { recursive: true });

function load() {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return { containers: {} };
  }
}
function save(state) {
  writeFileSync(stateFile, JSON.stringify(state));
}
function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const command = args[0];
const state = load();
const names = args.filter((arg, index) => index > 0 && !arg.startsWith("-") && args[index - 1] !== "--format" && args[index - 1] !== "--type" && args[index - 1] !== "--tail" && args[index - 1] !== "--time");

function stateOf(name) {
  const container = state.containers[name];
  if (!container) return null;
  return {
    Running: container.running,
    Paused: false,
    Restarting: false,
    Status: container.running ? "running" : "exited",
    ExitCode: container.running ? 0 : 0,
    StartedAt: container.startedAt || new Date(Date.now() - 90_000).toISOString(),
  };
}

if (command === "version") {
  console.log("28.0.0-test");
} else if (command === "create") {
  const nameIndex = args.indexOf("--name");
  const name = nameIndex >= 0 ? args[nameIndex + 1] : `fake-${Date.now()}`;
  if (state.containers[name]) fail(`Conflict. The container name "/${name}" is already in use`);
  state.containers[name] = { running: false, startedAt: null };
  save(state);
  console.log(`fake-container-${name}`);
} else if (command === "start" || command === "unpause") {
  for (const name of names) {
    if (!state.containers[name]) fail(`Error: No such container: ${name}`);
    state.containers[name] = { running: true, startedAt: new Date(Date.now() - 90_000).toISOString() };
  }
  save(state);
  console.log(names.join("\n"));
} else if (command === "stop" || command === "kill" || command === "pause") {
  for (const name of names) {
    if (!state.containers[name]) fail(`Error: No such container: ${name}`);
    state.containers[name].running = false;
  }
  save(state);
  console.log(names.join("\n"));
} else if (command === "restart") {
  for (const name of names) {
    if (!state.containers[name]) fail(`Error: No such container: ${name}`);
    state.containers[name] = { running: true, startedAt: new Date().toISOString() };
  }
  save(state);
  console.log(names.join("\n"));
} else if (command === "rm") {
  for (const name of names) {
    if (!state.containers[name]) fail(`Error: No such container: ${name}`);
    delete state.containers[name];
  }
  save(state);
  console.log(names.join("\n"));
} else if (command === "inspect") {
  const formatIndex = args.indexOf("--format");
  const format = formatIndex >= 0 ? args[formatIndex + 1] : null;
  let missing = false;
  for (const name of names) {
    const containerState = stateOf(name);
    if (!containerState) {
      process.stderr.write(`Error: No such object: ${name}\n`);
      missing = true;
      continue;
    }
    if (format === "{{.Name}}\t{{json .State}}") console.log(`/${name}\t${JSON.stringify(containerState)}`);
    else if (format === "{{json .State}}") console.log(JSON.stringify(containerState));
    else console.log(JSON.stringify([{ Name: `/${name}`, State: containerState }]));
  }
  if (missing) process.exit(1);
} else if (command === "stats") {
  for (const name of names) {
    if (!state.containers[name]?.running) continue;
    console.log(
      JSON.stringify({
        Name: name,
        CPUPerc: "12.50%",
        MemUsage: "128MiB / 1GiB",
        MemPerc: "12.50%",
        NetIO: "1MB / 2MB",
        BlockIO: "4MB / 8MB",
      }),
    );
  }
} else if (command === "ps") {
  console.log("");
} else if (command === "logs") {
  const name = names[0];
  if (!state.containers[name]) fail(`Error: No such container: ${name}`);
  console.log(`${new Date().toISOString()} fake container ready`);
} else if (command === "exec") {
  console.log("ok");
} else {
  console.log("");
}
