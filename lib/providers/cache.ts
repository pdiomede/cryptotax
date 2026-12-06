import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "@/lib/env";

// Small JSON file cache for API responses that cannot change any more
// (data for blocks well in the past). Speeds up re-running the same report.
const CACHE_DIR = env("CACHE_DIR") || path.join(process.cwd(), ".cache");
const enabled = env("DISABLE_CACHE") !== "1";

function fileFor(namespace: string, key: string): string {
  const hash = createHash("sha1").update(key).digest("hex");
  return path.join(CACHE_DIR, namespace, `${hash}.json`);
}

export async function cacheGet<T>(namespace: string, key: string): Promise<T | undefined> {
  if (!enabled) return undefined;
  try {
    const raw = await readFile(fileFor(namespace, key), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export async function cacheSet(namespace: string, key: string, value: unknown): Promise<void> {
  if (!enabled) return;
  try {
    const file = fileFor(namespace, key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value));
  } catch {
    // Cache failures never break a report.
  }
}
