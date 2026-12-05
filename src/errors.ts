import type { Problem, ProblemDetail } from "./types.js";

export class SupersliceError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly title: string | undefined;
  readonly errors: ProblemDetail[] | undefined;
  /** Seconds to wait, from the Retry-After header, when the API sent one. */
  readonly retryAfter: number | undefined;
  /** The parsed response body (or raw text when it was not JSON). */
  readonly body: unknown;

  constructor(
    message: string,
    init: { status?: number; code?: string; title?: string; errors?: ProblemDetail[]; retryAfter?: number; body?: unknown; cause?: unknown } = {},
  ) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.status = init.status;
    this.code = init.code;
    this.title = init.title;
    this.errors = init.errors;
    this.retryAfter = init.retryAfter;
    this.body = init.body;
  }
}

export class AuthenticationError extends SupersliceError {}
export class PermissionError extends SupersliceError {}
export class NotFoundError extends SupersliceError {}
export class ConflictError extends SupersliceError {}
export class RateLimitError extends SupersliceError {}
/** 400 and 413. */
export class InvalidRequestError extends SupersliceError {}
/** 402: a plan limit was reached. */
export class PlanLimitError extends SupersliceError {}
/** 410: the slicer version named, or every version the organisation picked, has retired. Pick a newer version. */
export class RetiredError extends SupersliceError {}
export class ServerError extends SupersliceError {}
/** The request never got an answer (DNS, refused, reset). */
export class ConnectionError extends SupersliceError {}
/** The request or a `slices.wait` call ran out of time. */
export class TimeoutError extends SupersliceError {}
/** A webhook signature did not verify. */
export class SignatureVerificationError extends SupersliceError {}

export function errorFromResponse(status: number, body: unknown, retryAfter: number | undefined): SupersliceError {
  const p = (body && typeof body === "object" ? body : {}) as Partial<Problem>;
  const title = typeof p.title === "string" ? p.title : undefined;
  const code = typeof p.code === "string" ? p.code : undefined;
  const message = `${status} ${code ?? "error"}${title ? `: ${title}` : ""}`;
  const init = { status, code, title, errors: Array.isArray(p.errors) ? p.errors : undefined, retryAfter, body };
  if (status === 401) return new AuthenticationError(message, init);
  if (status === 403) return new PermissionError(message, init);
  if (status === 404) return new NotFoundError(message, init);
  if (status === 409) return new ConflictError(message, init);
  if (status === 429) return new RateLimitError(message, init);
  if (status === 400 || status === 413) return new InvalidRequestError(message, init);
  if (status === 402) return new PlanLimitError(message, init);
  if (status === 410) return new RetiredError(message, init);
  if (status >= 500) return new ServerError(message, init);
  return new SupersliceError(message, init);
}
