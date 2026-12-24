import { ActionError, HttpError } from "../errors.js";
import { isRecord, unwrapPayload } from "../util/json.js";
import { redactText } from "./redact.js";

export type HttpMethod = "GET" | "POST";

export interface HttpClientOptions {
  baseUrl: string;
  apiKey: string;
  requestTimeoutMs: number;
  retries: number;
  allowInsecureHttp: boolean;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface RequestOptions {
  procedure: string;
  method: HttpMethod;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  retry?: boolean;
  failFastClientErrors?: boolean;
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const FAIL_FAST_STATUS = new Set([401, 403, 404]);

export class HttpClient {
  private readonly options: HttpClientOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: HttpClientOptions) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
    this.assertUrl(options.baseUrl, options.allowInsecureHttp);
  }

  async request<T = unknown>(options: RequestOptions): Promise<T> {
    const retry = options.retry ?? true;
    const attempts = retry ? this.options.retries + 1 : 1;
    let lastError: unknown;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await this.send<T>(options);
      } catch (error) {
        lastError = error;
        const retryable = this.isRetryable(error, options);
        if (!retryable || attempt === attempts - 1) {
          throw error;
        }
        await this.sleep(this.backoffMs(attempt, error));
      }
    }

    throw lastError instanceof Error ? lastError : new ActionError("Request failed");
  }

  private async send<T>(options: RequestOptions): Promise<T> {
    const url = this.buildUrl(options.procedure, options.query, false);
    try {
      return await this.dispatch<T>(url, options);
    } catch (error) {
      if (options.method === "GET" && error instanceof HttpError && error.httpStatus === 400) {
        const fallbackUrl = this.buildUrl(options.procedure, options.query, true);
        return await this.dispatch<T>(fallbackUrl, options);
      }
      if (
        options.method === "POST" &&
        error instanceof HttpError &&
        error.httpStatus === 400 &&
        options.body !== undefined
      ) {
        return await this.dispatch<T>(url, { ...options, body: { json: options.body } });
      }
      throw error;
    }
  }

  private async dispatch<T>(url: string, options: RequestOptions): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.requestTimeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        method: options.method,
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-api-key": this.options.apiKey,
        },
        ...(options.method === "POST" ? { body: JSON.stringify(options.body ?? {}) } : {}),
        signal: controller.signal,
      });
      const text = await response.text();
      const parsed = text.length > 0 ? safeParse(text) : undefined;
      if (!response.ok) {
        const message = extractErrorMessage(parsed, text, response.statusText);
        throw new HttpError(
          options.procedure,
          response.status,
          redactText(message, [this.options.apiKey]),
          parsed,
          parseRetryAfter(response.headers.get("retry-after")),
        );
      }
      return unwrapPayload(parsed) as T;
    } catch (error) {
      if (error instanceof HttpError) {
        throw error;
      }
      if (error instanceof Error && error.name === "AbortError") {
        throw new ActionError(`${options.procedure} timed out after ${this.options.requestTimeoutMs}ms`, "timeout");
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new ActionError(`${options.procedure} network error: ${redactText(message, [this.options.apiKey])}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private buildUrl(
    procedure: string,
    query: Record<string, string | number | boolean | undefined> | undefined,
    tRPCFallback: boolean,
  ): string {
    const url = new URL(`${trimSlash(this.options.baseUrl)}/api/${procedure}`);
    if (!query) {
      return url.toString();
    }
    const entries = Object.entries(query).filter(([, value]) => value !== undefined);
    if (tRPCFallback) {
      const json: Record<string, string | number | boolean> = {};
      for (const [key, value] of entries) {
        if (value !== undefined) {
          json[key] = value;
        }
      }
      url.searchParams.set("input", JSON.stringify({ json }));
      return url.toString();
    }
    for (const [key, value] of entries) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private isRetryable(error: unknown, options: RequestOptions): boolean {
    if (options.retry === false) {
      return false;
    }
    if (error instanceof HttpError) {
      if (options.failFastClientErrors && FAIL_FAST_STATUS.has(error.httpStatus)) {
        return false;
      }
      return RETRYABLE_STATUS.has(error.httpStatus);
    }
    if (error instanceof ActionError && error.status === "timeout") {
      return options.method === "GET";
    }
    return options.method === "GET" || !(error instanceof ActionError);
  }

  backoffMs(attempt: number, error: unknown): number {
    if (error instanceof HttpError && error.retryAfterMs !== undefined) {
      return Math.min(30_000, error.retryAfterMs);
    }
    const base = Math.min(30_000, 1000 * 2 ** attempt);
    const jitter = Math.floor(this.random() * 250);
    return Math.min(30_000, base + jitter);
  }

  private assertUrl(baseUrl: string, allowInsecureHttp: boolean): void {
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new ActionError(`Invalid dokploy-url: ${baseUrl}`);
    }
    if (parsed.protocol === "https:") {
      return;
    }
    if (parsed.protocol === "http:" && allowInsecureHttp) {
      return;
    }
    throw new ActionError("dokploy-url must use HTTPS unless allow-insecure-http is true");
  }
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function extractErrorMessage(parsed: unknown, text: string, fallback: string): string {
  if (typeof parsed === "string" && parsed.trim() !== "") {
    return parsed.slice(0, 500);
  }
  if (isRecord(parsed)) {
    const message = parsed.message ?? parsed.error;
    if (typeof message === "string") {
      return message;
    }
    if (isRecord(message) && typeof message.message === "string") {
      return message.message;
    }
    if (isRecord(parsed.error) && isRecord(parsed.error.json) && typeof parsed.error.json.message === "string") {
      return parsed.error.json.message;
    }
  }
  return text.slice(0, 500) || fallback;
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const date = Date.parse(value);
  if (Number.isFinite(date)) {
    return Math.max(0, date - Date.now());
  }
  return undefined;
}
