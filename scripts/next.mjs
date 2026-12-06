// Runs the Next.js CLI on the port set by PORT_NUMBER, so `pnpm dev` and
// `pnpm start` honor it. Lookup order: PORT_NUMBER environment variable,
// then config.env at the project root, then 3000.
// Usage: node scripts/next.mjs <dev|start> [next options]

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PORT = 3000;
const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Same rules as lib/env.ts: trim, skip blank and # lines, strip surrounding quotes.
function readConfigFile(file) {
  const values = {};
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return values;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

// A port value may also carry a trailing comment or quotes (runWebApp.sh accepts both).
function cleanPort(raw) {
  let value = String(raw ?? "").replace(/#.*$/s, "").trim();
  if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function resolvePort() {
  let source = "the PORT_NUMBER environment variable";
  let value = cleanPort(process.env.PORT_NUMBER);
  if (!value) {
    source = "config.env";
    value = cleanPort(readConfigFile(path.join(projectDir, "config.env")).PORT_NUMBER);
  }
  if (!value) return DEFAULT_PORT;
  const port = /^\d+$/.test(value) ? Number.parseInt(value, 10) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid PORT_NUMBER "${value}" in ${source}: use a whole number from 1 to 65535.`);
    process.exit(1);
  }
  return port;
}

function resolveNextBin() {
  try {
    return createRequire(import.meta.url).resolve("next/dist/bin/next");
  } catch {
    console.error("Next.js is not installed. Run `pnpm install` first.");
    process.exit(1);
  }
}

const args = process.argv.slice(2);
const hasPortFlag = args.some((a) => a === "-p" || a === "--port" || a.startsWith("--port=") || /^-p\d+$/.test(a));
const env = { ...process.env };
const nextArgs = [...args];
if (!hasPortFlag) {
  const port = resolvePort();
  env.PORT_NUMBER = String(port);
  env.PORT = String(port);
  nextArgs.push("--port", String(port));
}

const child = spawn(process.execPath, [resolveNextBin(), ...nextArgs], {
  cwd: projectDir,
  env,
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  });
}

child.on("error", (err) => {
  console.error(`Could not start Next.js: ${err.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) process.exit(128 + (constants.signals[signal] ?? 0));
  process.exit(code ?? 0);
});
