import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEPLOYMENT_LOG_LINES,
  redactDeploymentLogs,
  sanitizeDeploymentLogs,
  trimTrailingLines,
} from "../../src/client/redact.js";

describe("deployment log sanitization", () => {
  it("redacts secret-like KEY=VALUE lines and keeps useful error messages", () => {
    const logs = [
      "Building image",
      "DATABASE_PASSWORD=super-secret-value",
      "API_KEY=abcd1234",
      "NODE_ENV=production",
      "Error: failed to pull image ghcr.io/example/web:2",
      "npm ERR! Exit status 1",
    ].join("\n");

    const redacted = redactDeploymentLogs(logs);
    expect(redacted).toContain("Building image");
    expect(redacted).toContain("DATABASE_PASSWORD=***");
    expect(redacted).toContain("API_KEY=***");
    expect(redacted).toContain("NODE_ENV=production");
    expect(redacted).toContain("Error: failed to pull image ghcr.io/example/web:2");
    expect(redacted).toContain("npm ERR! Exit status 1");
    expect(redacted).not.toContain("super-secret-value");
    expect(redacted).not.toContain("abcd1234");
  });

  it("redacts Bearer tokens, credential URLs, and private key blocks", () => {
    const logs = [
      "Authorization: Bearer abc.def.ghi-token",
      "upstream replied with Bearer standalone-token-value",
      "clone failed for https://deploy:s3cret@git.example.com/acme/web.git",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
      "-----END OPENSSH PRIVATE KEY-----",
      "health check returned 502",
    ].join("\n");

    const redacted = redactDeploymentLogs(logs);
    expect(redacted).toContain("Authorization: ***");
    expect(redacted).toContain("Bearer ***");
    expect(redacted).toContain("https://***:***@git.example.com/acme/web.git");
    expect(redacted).toContain("[REDACTED PRIVATE KEY]");
    expect(redacted).toContain("health check returned 502");
    expect(redacted).not.toContain("abc.def.ghi-token");
    expect(redacted).not.toContain("standalone-token-value");
    expect(redacted).not.toContain("s3cret");
    expect(redacted).not.toContain("b3BlbnNzaC1rZXktdjE");
  });

  it("masks extra known secret values", () => {
    expect(redactDeploymentLogs("using token-value-1234 in request", ["token-value-1234"])).toBe(
      "using *** in request",
    );
  });

  it("keeps a trailing line window and notes truncated earlier lines", () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line-${index + 1}`);
    const trimmed = trimTrailingLines(lines.join("\n"), 5);
    expect(trimmed.split("\n")).toEqual([
      "... truncated 7 earlier lines ...",
      "line-8",
      "line-9",
      "line-10",
      "line-11",
      "line-12",
    ]);
  });

  it("sanitizes first and then keeps the default trailing window", () => {
    const lines = [
      ...Array.from({ length: DEFAULT_DEPLOYMENT_LOG_LINES }, (_, index) => `old-${index}`),
      "PASSWORD=should-not-leak",
      "Error: deploy failed",
    ];
    const sanitized = sanitizeDeploymentLogs(lines.join("\n"));
    expect(sanitized).toContain("... truncated 2 earlier lines ...");
    expect(sanitized).toContain("PASSWORD=***");
    expect(sanitized).toContain("Error: deploy failed");
    expect(sanitized).not.toContain("should-not-leak");
    expect(sanitized).not.toContain("old-0");
  });
});
