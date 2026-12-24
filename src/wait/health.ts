import { ActionError } from "../errors.js";
import type { Clock } from "../types.js";

export async function waitForHealthUrl(options: {
  url: string;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
  expectedStatus?: number;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const deadline = options.clock.now() + options.timeoutMs;
  const expectedStatus = options.expectedStatus ?? 200;
  let lastError = "no response";

  while (options.clock.now() <= deadline) {
    try {
      const response = await fetchImpl(options.url, { method: "GET" });
      if (response.status === expectedStatus) {
        return;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await options.clock.sleep(options.pollIntervalMs);
  }

  throw new ActionError(`Health check failed for ${options.url}: ${lastError}`, "timeout");
}
