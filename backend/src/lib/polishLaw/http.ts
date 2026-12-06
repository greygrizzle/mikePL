import { AppError } from "../appError";

// Plain GETs to the Polish public legal sources. Neither service needs a key,
// so no credential can leak; redirects are still refused so a request cannot
// be steered to another host.

const DEFAULT_TIMEOUT_MS = 20_000;
/** A consolidated code runs to about 1.5 MB as PDF; anything far larger is not an act. */
const MAX_DOCUMENT_BYTES = 30 * 1024 * 1024;

export type PolishLawFetch = typeof fetch;

export type PolishLawRequest = {
  fetch?: PolishLawFetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Tests shorten the pause before a retry. */
  retryDelayMs?: number;
};

/** The source answered with an error status or could not be reached. */
export class PolishLawSourceError extends AppError {
  constructor(
    readonly source: "eli" | "saos",
    readonly status: number | null,
    options?: { cause?: unknown },
  ) {
    super(
      "polish_law.source_failed",
      status === null
        ? `The ${source} service could not be reached`
        : `The ${source} service answered with HTTP ${status}`,
      options,
    );
  }
}

/** Statuses a public service returns when it is briefly overloaded. */
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);
// ELI's load balancer answers a share of requests with 503 when one of its
// backends is down; the next request usually reaches a healthy one.
const RETRIES = 2;
const RETRY_DELAY_MS = 500;

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/** One request, retried when the service is briefly unavailable. */
async function get(
  source: "eli" | "saos",
  url: string,
  accept: string,
  request: PolishLawRequest,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await getOnce(source, url, accept, request);
    } catch (error) {
      const transient =
        error instanceof PolishLawSourceError &&
        (error.status === null || TRANSIENT_STATUSES.has(error.status));
      if (!transient || attempt >= RETRIES || request.signal?.aborted) throw error;
      await wait((request.retryDelayMs ?? RETRY_DELAY_MS) * (attempt + 1), request.signal);
    }
  }
}

async function getOnce(
  source: "eli" | "saos",
  url: string,
  accept: string,
  request: PolishLawRequest,
): Promise<Response> {
  const timeout = AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await (request.fetch ?? fetch)(url, {
      headers: { accept },
      redirect: "manual",
      signal,
    });
  } catch (cause) {
    if (request.signal?.aborted) throw cause;
    throw new PolishLawSourceError(source, null, { cause });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new PolishLawSourceError(source, response.status);
  }
  return response;
}

export async function getJson(
  source: "eli" | "saos",
  url: string,
  request: PolishLawRequest = {},
): Promise<unknown> {
  const response = await get(source, url, "application/json", request);
  return response.json();
}

export async function getBytes(
  source: "eli" | "saos",
  url: string,
  request: PolishLawRequest = {},
): Promise<ArrayBuffer> {
  const response = await get(source, url, "*/*", request);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_DOCUMENT_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new PolishLawSourceError(source, 413);
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new PolishLawSourceError(source, 413);
  return bytes;
}
