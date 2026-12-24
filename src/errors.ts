export class ActionError extends Error {
  readonly status: "failed" | "timeout" | "rolled-back";
  readonly details?: unknown;

  constructor(
    message: string,
    status: "failed" | "timeout" | "rolled-back" = "failed",
    details?: unknown,
  ) {
    super(message);
    this.name = "ActionError";
    this.status = status;
    this.details = details;
  }
}

export class HttpError extends ActionError {
  readonly httpStatus: number;
  readonly procedure: string;
  readonly retryAfterMs?: number;

  constructor(
    procedure: string,
    httpStatus: number,
    message: string,
    details?: unknown,
    retryAfterMs?: number,
  ) {
    super(`${procedure} failed (${httpStatus}): ${message}`, "failed", details);
    this.name = "HttpError";
    this.httpStatus = httpStatus;
    this.procedure = procedure;
    this.retryAfterMs = retryAfterMs;
  }
}
