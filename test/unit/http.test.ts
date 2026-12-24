import { describe, expect, it, vi } from "vitest";
import { HttpClient } from "../../src/client/http.js";
import { HttpError } from "../../src/errors.js";

function requestUrl(url: string | URL | Request): string {
  if (typeof url === "string") {
    return url;
  }
  if (url instanceof URL) {
    return url.toString();
  }
  return url.url;
}

describe("HTTP client", () => {
  it("rejects insecure HTTP unless allowed", () => {
    expect(
      () =>
        new HttpClient({
          baseUrl: "http://dokploy.example.com",
          apiKey: "k",
          requestTimeoutMs: 1000,
          retries: 0,
          allowInsecureHttp: false,
        }),
    ).toThrow(/HTTPS/);
  });

  it("retries 503 responses and succeeds", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("nope", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const client = new HttpClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 2,
      allowInsecureHttp: false,
      fetchImpl,
      sleep: () => Promise.resolve(),
      random: () => 0,
    });
    await expect(client.request({ procedure: "project.all", method: "GET" })).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not retry trigger POST calls", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("nope", { status: 503 }));
    const client = new HttpClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 3,
      allowInsecureHttp: false,
      fetchImpl,
      sleep: () => Promise.resolve(),
    });
    await expect(
      client.request({ procedure: "compose.deploy", method: "POST", body: { composeId: "1" }, retry: false }),
    ).rejects.toBeInstanceOf(HttpError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("uses 1s/2s/4s backoff capped at 30s", () => {
    const client = new HttpClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 3,
      allowInsecureHttp: false,
      random: () => 0,
    });
    expect(client.backoffMs(0, new Error("network"))).toBe(1000);
    expect(client.backoffMs(1, new Error("network"))).toBe(2000);
    expect(client.backoffMs(2, new Error("network"))).toBe(4000);
    expect(client.backoffMs(10, new Error("network"))).toBe(30_000);
  });

  it("honours Retry-After", async () => {
    const sleeps: number[] = [];
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("slow down", { status: 429, headers: { "retry-after": "2" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const client = new HttpClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 2,
      allowInsecureHttp: false,
      fetchImpl,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      random: () => 0,
    });
    await expect(client.request({ procedure: "project.all", method: "GET" })).resolves.toEqual({ ok: true });
    expect(sleeps).toEqual([2000]);
  });

  it("falls back to tRPC input encoding for GET 400", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url) => {
      const href = requestUrl(url);
      if (href.includes("input=")) {
        return Promise.resolve(new Response(JSON.stringify({ composeId: "c1" }), { status: 200 }));
      }
      return Promise.resolve(new Response("bad", { status: 400 }));
    });
    const client = new HttpClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl,
    });
    await expect(client.request({ procedure: "compose.one", method: "GET", query: { composeId: "c1" } })).resolves.toEqual({
      composeId: "c1",
    });
  });
});
