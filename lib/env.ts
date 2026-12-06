import { readFileSync } from "node:fs";
import path from "node:path";

// Server-only settings. API keys live in config.env at the project root
// (git-ignored). Real environment variables take precedence over the file.

let fileValues: Record<string, string> | null = null;

function loadConfigFile(): Record<string, string> {
  if (fileValues) return fileValues;
  fileValues = {};
  try {
    const text = readFileSync(path.join(process.cwd(), "config.env"), "utf8");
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
      fileValues[key] = value;
    }
  } catch {
    // No config.env: rely on real environment variables.
  }
  return fileValues;
}

export function env(name: string): string | undefined {
  const v = process.env[name] ?? loadConfigFile()[name];
  return v && v.trim() ? v.trim() : undefined;
}

export function requireEnv(name: string): string {
  const v = env(name);
  if (!v) {
    throw new Error(`${name} is not set. Copy config.env.example to config.env and add your key.`);
  }
  return v;
}
