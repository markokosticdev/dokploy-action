export interface EnvEntry {
  key: string;
  value: string;
}

export function parseEnv(text: string | null | undefined): EnvEntry[] {
  if (!text) {
    return [];
  }
  const entries: EnvEntry[] = [];
  const lines = splitEnvLines(text);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    const rawValue = line.slice(separator + 1);
    entries.push({ key, value: unquoteValue(rawValue) });
  }
  return entries;
}

export function envToMap(text: string | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of parseEnv(text)) {
    map.set(entry.key, entry.value);
  }
  return map;
}

function splitEnvLines(text: string): string[] {
  const lines: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let wrapped = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === undefined) {
      break;
    }

    if (quote === null) {
      if (char === "\n") {
        lines.push(current);
        current = "";
        wrapped = false;
        continue;
      }
      if ((char === '"' || char === "'") && current.trimEnd().endsWith("=")) {
        quote = char;
        current += char;
        continue;
      }
      if (char === "'" && next === '"' && current.trimEnd().endsWith("=")) {
        wrapped = true;
        quote = '"';
        current += `'"'`;
        index += 1;
        continue;
      }
      current += char;
      continue;
    }

    current += char;
    if (char === "\\" && next !== undefined) {
      current += next;
      index += 1;
      continue;
    }
    if (quote === '"' && char === '"' ) {
      if (wrapped && next === "'") {
        current += "'";
        index += 1;
      }
      quote = null;
      wrapped = false;
      continue;
    }
    if (quote === "'" && char === "'") {
      quote = null;
    }
  }

  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
}

export function unquoteValue(rawValue: string): string {
  const value = rawValue.trim();
  if (value.startsWith(`'"`) && value.endsWith(`"'`) && value.length >= 4) {
    return unescapeDoubleQuoted(value.slice(2, -2));
  }
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    const inner = value.slice(1, -1);
    return value.startsWith('"') ? unescapeDoubleQuoted(inner) : inner;
  }
  return value.replace(/\$\$/g, "$");
}

function unescapeDoubleQuoted(value: string): string {
  return value
    .replace(/\\n/g, "\n")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\")
    .replace(/\$\$/g, "$");
}
