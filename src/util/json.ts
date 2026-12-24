import { ActionError } from "../errors.js";

export function parseJsonInput(value: string, label: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ActionError(`Invalid JSON for ${label}: ${message}`);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  if (isRecord(value)) {
    for (const key of ["json", "data", "result", "items"]) {
      const nested = value[key];
      if (Array.isArray(nested)) {
        return nested;
      }
      if (isRecord(nested) && Array.isArray(nested.json)) {
        return nested.json;
      }
    }
  }
  return [];
}

export function unwrapPayload(value: unknown): unknown {
  if (isRecord(value) && "json" in value && Object.keys(value).length <= 3) {
    return value.json;
  }
  if (isRecord(value) && isRecord(value.result) && "data" in value.result) {
    const data = value.result.data;
    if (isRecord(data) && "json" in data) {
      return data.json;
    }
    return data;
  }
  return value;
}

export function stringField(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

export function numberField(record: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return undefined;
}
