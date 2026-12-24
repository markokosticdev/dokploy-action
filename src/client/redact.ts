const SENSITIVE_KEY =
  /^(env|previewEnv|buildArgs|buildSecrets|refreshToken|password|databasePassword|databaseRootPassword|secretAccessKey|accessKey|apiKey|api-key|token|authorization|privateKey|sshPrivateKey)$/i;

const SENSITIVE_INLINE =
  /((?:password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*)([^\s,;]+)/gi;

const SECRET_LIKE_KEY =
  /(?:^|[_-])(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|authorization|auth|credential|credentials)s?$/i;

const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;

const BEARER_TOKEN = /\b(Bearer\s+)[A-Za-z0-9._\-+=/]+/gi;

const URL_WITH_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;

const ENV_ASSIGNMENT = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*[=:]\s*)(.*)$/;

export const DEFAULT_DEPLOYMENT_LOG_LINES = 80;

export function redactValue(value: unknown, extraSecrets: string[] = []): unknown {
  return redactUnknown(value, extraSecrets.filter((item) => item.length > 0));
}

export function redactText(text: string, extraSecrets: string[] = []): string {
  let output = text.replace(SENSITIVE_INLINE, "$1***");
  for (const secret of extraSecrets) {
    if (secret.length >= 4) {
      output = output.split(secret).join("***");
    }
  }
  return output;
}

function redactUnknown(value: unknown, extraSecrets: string[]): unknown {
  if (typeof value === "string") {
    return redactText(value, extraSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, extraSecrets));
  }
  if (typeof value === "object" && value !== null) {
    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      output[key] = SENSITIVE_KEY.test(key) ? "***" : redactUnknown(nested, extraSecrets);
    }
    return output;
  }
  return value;
}

export function stringifyRedacted(value: unknown, extraSecrets: string[] = []): string {
  return JSON.stringify(redactValue(value, extraSecrets), null, 2);
}

export function sanitizeDeploymentLogs(
  logs: string,
  extraSecrets: string[] = [],
  trailingLines = DEFAULT_DEPLOYMENT_LOG_LINES,
): string {
  const redacted = redactDeploymentLogs(logs, extraSecrets);
  return trimTrailingLines(redacted, trailingLines);
}

export function redactDeploymentLogs(logs: string, extraSecrets: string[] = []): string {
  let output = logs.replace(PRIVATE_KEY_BLOCK, "[REDACTED PRIVATE KEY]");
  output = output.replace(BEARER_TOKEN, "$1***");
  output = output.replace(URL_WITH_CREDENTIALS, "$1***:***@");
  output = output
    .split("\n")
    .map((line) => redactSecretAssignment(line))
    .join("\n");
  return redactText(output, extraSecrets);
}

export function trimTrailingLines(text: string, trailingLines = DEFAULT_DEPLOYMENT_LOG_LINES): string {
  if (trailingLines <= 0) {
    return "";
  }
  const lines = text.split("\n");
  if (lines.length <= trailingLines) {
    return text;
  }
  const omitted = lines.length - trailingLines;
  return [`... truncated ${omitted} earlier line${omitted === 1 ? "" : "s"} ...`, ...lines.slice(-trailingLines)].join(
    "\n",
  );
}

function redactSecretAssignment(line: string): string {
  const match = ENV_ASSIGNMENT.exec(line);
  if (!match) {
    return line;
  }
  const prefix = match[1] ?? "";
  const key = match[2] ?? "";
  const separator = match[3] ?? "=";
  if (!SECRET_LIKE_KEY.test(key) && !SENSITIVE_KEY.test(key)) {
    return line;
  }
  return `${prefix}${key}${separator}***`;
}
