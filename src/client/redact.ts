const SENSITIVE_KEY =
  /^(env|previewEnv|buildArgs|buildSecrets|refreshToken|password|databasePassword|databaseRootPassword|secretAccessKey|accessKey|apiKey|api-key|token|authorization|privateKey|sshPrivateKey)$/i;

const SENSITIVE_INLINE =
  /((?:password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*)([^\s,;]+)/gi;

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
