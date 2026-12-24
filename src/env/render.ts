import type { EnvEntry } from "./parse.js";

export function renderEnv(entries: EnvEntry[] | Map<string, string> | Record<string, string>): string {
  const list = toEntries(entries);
  return list.map((entry) => `${entry.key}=${renderValue(entry.value)}`).join("\n");
}

export function renderValue(value: string): string {
  if (isJsonLiteral(value)) {
    return rewriteJsonNewlines(value);
  }
  const escapedDollars = value.replace(/\$/g, "$$$$");
  if (value.includes("\n") || looksLikePem(value)) {
    const escaped = escapedDollars.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
    return `'"${escaped}"'`;
  }
  if (needsQuoting(value)) {
    const escaped = escapedDollars.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return escapedDollars;
}

function needsQuoting(value: string): boolean {
  return /[\s#"'\\]/.test(value);
}

function looksLikePem(value: string): boolean {
  return value.includes("-----BEGIN ") && value.includes("-----END ");
}

function isJsonLiteral(value: string): boolean {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "object" && parsed !== null;
  } catch {
    return false;
  }
}

function rewriteJsonNewlines(value: string): string {
  return value.replace(/\n/g, "\\u000a");
}

function toEntries(entries: EnvEntry[] | Map<string, string> | Record<string, string>): EnvEntry[] {
  if (entries instanceof Map) {
    return [...entries.entries()].map(([key, value]) => ({ key, value }));
  }
  if (Array.isArray(entries)) {
    return entries;
  }
  return Object.entries(entries).map(([key, value]) => ({ key, value }));
}
