import { ActionError, HttpError } from "../errors.js";
import type { Clock } from "../types.js";

const TRANSIENT_MESSAGE_MARKERS = [
  "ssh connection",
  "services not found",
  "remote command failed",
  "exit code 128",
];

export function isFailFastPollError(error: unknown): boolean {
  return error instanceof HttpError && (error.httpStatus === 401 || error.httpStatus === 403);
}

export function isTransientPollError(error: unknown): boolean {
  if (isFailFastPollError(error)) {
    return false;
  }
  if (error instanceof HttpError) {
    if (error.httpStatus === 404 || error.httpStatus === 429 || error.httpStatus >= 500) {
      return true;
    }
    if (error.httpStatus === 400) {
      return hasTransientMessage(error.message);
    }
    return false;
  }
  if (error instanceof ActionError) {
    if (error.status === "timeout" || error.status === "failed") {
      return error.status === "timeout" || hasTransientMessage(error.message) || isNetworkMessage(error.message);
    }
    return hasTransientMessage(error.message) || isNetworkMessage(error.message);
  }
  if (error instanceof Error) {
    return isNetworkMessage(error.message) || hasTransientMessage(error.message);
  }
  return false;
}

export function resolveDeadline(clock: Clock, timeoutMs: number, deadline?: number): number {
  return deadline ?? clock.now() + timeoutMs;
}

export function remainingMs(clock: Clock, deadline: number): number {
  return Math.max(0, deadline - clock.now());
}

function hasTransientMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return TRANSIENT_MESSAGE_MARKERS.some((marker) => normalized.includes(marker));
}

function isNetworkMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("network error") ||
    normalized.includes("fetch failed") ||
    normalized.includes("econnreset") ||
    normalized.includes("econnrefused") ||
    normalized.includes("etimedout") ||
    normalized.includes("socket hang up")
  );
}
