import { parseTimestamp } from "./time.js";

export interface DescriptionMetadata {
  expiresAt?: number;
  kind?: string;
  branch?: string;
  fields: Record<string, string>;
}

export function parseDescriptionMetadata(description: string | null | undefined): DescriptionMetadata {
  const fields: Record<string, string> = {};
  if (!description) {
    return { fields };
  }
  for (const rawLine of description.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key) {
      fields[key] = value;
    }
  }
  const expiresAt = parseTimestamp(fields.expiresAt);
  return {
    fields,
    expiresAt,
    kind: fields.kind,
    branch: fields.branch,
  };
}

export function matchesDescriptionFilter(
  description: string | null | undefined,
  filter: string | undefined,
): boolean {
  if (!filter) {
    return true;
  }
  const metadata = parseDescriptionMetadata(description);
  if (filter.includes("=")) {
    const separator = filter.indexOf("=");
    const key = filter.slice(0, separator).trim();
    const value = filter.slice(separator + 1).trim();
    return metadata.fields[key] === value;
  }
  return (description ?? "").includes(filter);
}
