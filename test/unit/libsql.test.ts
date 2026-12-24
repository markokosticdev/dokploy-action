import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";

describe("libsql search", () => {
  it("lists libsql databases from environment records", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url) => {
      const href = requestUrl(url);
      if (href.includes("environment.one")) {
        return Promise.resolve(
          json({
            environmentId: "env_1",
            name: "preview",
            libsql: [{ libsqlId: "lib_1", name: "cache", appName: "cache-ab12cd" }],
          }),
        );
      }
      return Promise.resolve(json({}));
    });
    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl,
    });
    await expect(client.searchDatabase("libsql", { name: "cache", environmentId: "env_1" })).resolves.toEqual([
      { libsqlId: "lib_1", name: "cache", appName: "cache-ab12cd" },
    ]);
  });
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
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
