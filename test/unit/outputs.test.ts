import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";
import { runComposeOperation } from "../../src/operations/compose.js";
import { runDomainOperation } from "../../src/operations/domain.js";
import type { OperationContext } from "../../src/operations/context.js";
import { actionInputs } from "./fixtures.js";

describe("operation outputs", () => {
  it("compose-ensure reports created false when the stack already exists", async () => {
    const client = clientWith((href) => {
      if (href.includes("compose.one")) {
        return { composeId: "cmp_1", name: "web", appName: "web-abc123" };
      }
      if (href.includes("compose.search")) {
        return [{ composeId: "cmp_1", name: "web", appName: "web-abc123" }];
      }
      return [];
    });
    const result = await runComposeOperation(
      context(client, actionInputs({ action: "compose-ensure", composeName: "web", composeId: "cmp_1" })),
    );
    expect(result.created).toBe(false);
    expect(result.result).toMatchObject({ created: false });
  });

  it("compose-ensure reports created true when a stack is created", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url, init) => {
      const href = requestUrl(url);
      const method = init?.method ?? "GET";
      if (href.includes("compose.search")) {
        return json([]);
      }
      if (href.includes("compose.create") && method === "POST") {
        return json({ composeId: "cmp_new", name: "web", appName: "web" });
      }
      if (href.includes("compose.update") && method === "POST") {
        return json({ composeId: "cmp_new" });
      }
      return json({});
    });
    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl,
    });
    const result = await runComposeOperation(
      context(
        client,
        actionInputs({
          action: "compose-ensure",
          composeName: "web",
          environmentId: "env_1",
        }),
      ),
    );
    expect(result.created).toBe(true);
    expect(result.resourceId).toBe("cmp_new");
  });

  it("domain-generate emits host and url", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify("web-abc.example.traefik.me"), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl,
    });
    const result = await runDomainOperation(
      context(client, actionInputs({ action: "domain-generate", appName: "web" })),
    );
    expect(result.host).toBe("web-abc.example.traefik.me");
    expect(result.url).toBe("https://web-abc.example.traefik.me");
    expect(result.result).toBe("web-abc.example.traefik.me");
  });
});

function clientWith(handler: (href: string) => unknown): DokployClient {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url) => json(handler(requestUrl(url))));
  return new DokployClient({
    baseUrl: "https://dokploy.example.com",
    apiKey: "k",
    requestTimeoutMs: 1000,
    retries: 0,
    allowInsecureHttp: false,
    fetchImpl,
  });
}

function context(client: DokployClient, inputs: ReturnType<typeof actionInputs>): OperationContext {
  return {
    inputs,
    client,
    clock: { now: () => 0, sleep: () => Promise.resolve() },
    target: {},
    log: { info() {}, warning() {}, debug() {}, json() {} } as unknown as OperationContext["log"],
  };
}

function json(body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
  );
}

function requestUrl(url: string | URL | Request): string {
  if (typeof url === "string") {
    return url;
  }
  if (url instanceof URL) {
    return url.toString();
  }
  return url.url;
}
