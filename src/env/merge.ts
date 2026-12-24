import { parseJsonInput, isRecord } from "../util/json.js";
import { envToMap, parseEnv, type EnvEntry } from "./parse.js";
import { renderEnv } from "./render.js";

export type EnvMergeMode = "replace" | "merge" | "merge-keep-existing-keys" | "delete";

export function mergeEnv(options: {
  current?: string | null;
  incoming?: string | null;
  incomingJson?: string | null;
  deleteKeys?: string[];
  mode: EnvMergeMode;
}): string {
  const current = envToMap(options.current);
  const incoming = collectIncoming(options.incoming, options.incomingJson);

  if (options.mode === "replace") {
    return renderEnv(incoming);
  }

  if (options.mode === "delete") {
    for (const key of options.deleteKeys ?? []) {
      current.delete(key);
    }
    for (const key of incoming.keys()) {
      current.delete(key);
    }
    return renderEnv(current);
  }

  for (const [key, value] of incoming) {
    if (options.mode === "merge-keep-existing-keys" && current.has(key)) {
      continue;
    }
    current.set(key, value);
  }
  for (const key of options.deleteKeys ?? []) {
    current.delete(key);
  }
  return renderEnv(current);
}

function collectIncoming(text?: string | null, jsonText?: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (text) {
    for (const entry of parseEnv(text)) {
      map.set(entry.key, entry.value);
    }
  }
  if (jsonText) {
    const parsed = parseJsonInput(jsonText, "env-json");
    if (!isRecord(parsed)) {
      throw new Error("env-json must be a JSON object");
    }
    for (const [key, value] of Object.entries(parsed)) {
      map.set(key, stringifyEnvJsonValue(value));
    }
  }
  return map;
}

function stringifyEnvJsonValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }
  return JSON.stringify(value);
}

export function entriesFromUnknown(value: unknown): EnvEntry[] {
  if (typeof value === "string") {
    return parseEnv(value);
  }
  if (isRecord(value)) {
    return Object.entries(value).map(([key, nested]) => ({
      key,
      value: stringifyEnvJsonValue(nested),
    }));
  }
  return [];
}
