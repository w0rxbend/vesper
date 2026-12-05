import type { z } from "zod";
import { apiErrorSchema } from "./schemas.ts";

/** A failed request in one shape: the server's error code, a readable message, and the HTTP status. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** The parsed error body, for the few callers that read more than the code (a 409 carries the current copy). */
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const NETWORK_ERROR = "network";
export const MALFORMED_ERROR = "malformed";

const FALLBACK_MESSAGES: Record<number, string> = {
  401: "Your session ended. Sign in again.",
  403: "You do not have access to that.",
  404: "That is no longer here.",
  409: "That changed while you were looking. Try again.",
  413: "That is too large to send.",
  429: "Too many attempts. Wait a minute and try again.",
  503: "That service is not available right now.",
};

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

type RequestOptions = {
  readonly method?: Method;
  readonly json?: unknown;
  readonly form?: FormData;
  /** A raw body, sent with its own content type (an avatar image). */
  readonly blob?: Blob;
  readonly signal?: AbortSignal | undefined;
};

/**
 * Sends a same-origin request and validates the JSON answer with `schema`.
 * Throws ApiError for network failures, non-2xx answers, and payloads that do not match.
 */
export async function request<T extends z.ZodType>(
  path: string,
  schema: T,
  options: RequestOptions = {},
): Promise<z.infer<T>> {
  const response = await send(path, options);
  const body = await readBody(response);
  if (!response.ok) throw failureFrom(response.status, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(response.status, MALFORMED_ERROR, "The server sent an answer Vesper could not read.");
  }
  return parsed.data;
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  const init: RequestInit = {
    method: options.method ?? "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { accept: "application/json" },
    signal: options.signal ?? null,
  };
  if (options.json !== undefined) {
    init.headers = { accept: "application/json", "content-type": "application/json" };
    init.body = JSON.stringify(options.json);
  } else if (options.form !== undefined) {
    init.body = options.form;
  } else if (options.blob !== undefined) {
    init.headers = { accept: "application/json", "content-type": options.blob.type || "application/octet-stream" };
    init.body = options.blob;
  }
  try {
    return await fetch(path, init);
  } catch (error) {
    if (error instanceof TypeError) throw new ApiError(0, NETWORK_ERROR, "Could not reach the server. Check your connection.");
    throw error;
  }
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.trim().length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function failureFrom(status: number, body: unknown): ApiError {
  const parsed = apiErrorSchema.safeParse(body);
  const fallback = FALLBACK_MESSAGES[status] ?? "Something went wrong on the server. Try again.";
  if (!parsed.success) return new ApiError(status, `http_${status}`, fallback, body);
  return new ApiError(status, parsed.data.error, parsed.data.message ?? fallback, body);
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/**
 * Worth trying again later with the same request: the network failed, the server was busy or
 * down, or it asked to slow down. Other 4xx answers will not change on a retry.
 */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.code === NETWORK_ERROR || error.status === 0 || error.status === 429 || error.status >= 500;
}

/** The server does not know the route yet (an older server); the feature quietly stays off. */
export function isUnsupported(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 405);
}

export function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "Something went wrong. Try again.";
}
