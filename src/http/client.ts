/**
 * A small HTTP client for the public API, only what the CLI needs.
 *
 * Adapted from funnelchat-node, branch feat/inicial @ de14b86 (src/client.ts and src/core/retry.ts):
 * the same request shape, body parsing and per-attempt timeout. What changes for a CLI that pages
 * through whole accounts:
 *
 * - **Only reads are retried** (`GET`). A write (any other method: a connect link, a message, following a
 *   group, a `funnelchat api` call that is not a `GET`) is sent once: on a `429` the CLI says how long to
 *   wait, and when the outcome is unknown (the network, a timeout, a `5xx` other than `edge_misconfigured`
 *   and `gate_unavailable`) it says the write may have arrived, so nobody repeats it blindly.
 * - **`429` and `503` honour `Retry-After`**: the CLI waits exactly that, up to `maxWaitSeconds`. A longer
 *   wait (a daily cap can ask for hours) stops the command with exit code 5 and the time it resets.
 * - **`5xx` and network errors back off exponentially** (1 s, 2 s, 4 s… up to 30 s, with jitter).
 * - **Every attempt goes through the pacer** (default 1 request per second).
 * - **The key is never logged**: `--verbose` shows method, URL, status and timing, never headers.
 * - **`X-Request-Id`**: every answer of the API carries one, errors included (portal, autenticacion.md,
 *   from developers-portal main @ c8ddcbe; api-edge v0.3.0 and platform-gate 0.8 send it). `--verbose`
 *   shows it on each answer and every {@link ApiError} carries it, so an error can be cited to support.
 * - **`500 edge_misconfigured` and `500 gate_misconfigured` are not retried**: the API's entry, or its gate
 *   in the area, is not configured for the route, and waiting does not change that. `502 origin_unreachable`
 *   and `502 provider_error` are, like any `5xx` of a read.
 */
import { ApiError, ConnectionError, ExitCode, InterruptedError, nothingDone, parseRetryAfter } from '../errors.js';
import type { HttpMethod } from '../generated/operations.js';
import { USER_AGENT_PRODUCT, VERSION } from '../version.js';
import { extractItems, followingPage, type PageQuery } from './pagination.js';
import type { Pacer, Sleep } from './pacer.js';
import { interpolatePath, joinUrl, serializeQuery } from './url.js';

export const DEFAULT_TIMEOUT_MS = 30_000;
/** `5xx` codes that are a configuration problem on Funnelchat's side: retrying does not fix them. */
const NOT_RETRIED = new Set(['edge_misconfigured', 'gate_misconfigured']);
export const DEFAULT_MAX_RETRIES = 4;
/** The longest `Retry-After` the CLI waits for by itself. */
export const DEFAULT_MAX_WAIT_SECONDS = 60;
export const INITIAL_BACKOFF_MS = 1_000;
export const MAX_BACKOFF_MS = 30_000;

/** Domains with a daily call cap per key (10 000 per day each, per the portal). conversations has none. */
export const DAILY_CAP_DOMAINS: readonly string[] = ['accounts', 'communities'];

export interface ClientOptions {
  apiKey: string;
  baseUrl: string;
  fetch: typeof fetch;
  pacer: Pacer;
  sleep: Sleep;
  clock: () => number;
  timeoutMs?: number;
  maxRetries?: number;
  maxWaitSeconds?: number;
  /** Verbose log, one line per attempt. Never receives the key. */
  log?: (line: string) => void;
  /** Aborts every request (Ctrl+C). */
  signal?: AbortSignal;
  random?: () => number;
}

/**
 * What the client needs of a route: a {@link import('../generated/routes.js').RouteInfo} of the named commands,
 * or an operation of the catalog of `funnelchat api`. Only a `GET` is retried.
 */
export interface Endpoint {
  readonly method: HttpMethod;
  readonly path: string;
  readonly domain: string | null;
  readonly permission: string | null;
}

export interface RequestOptions {
  path?: Record<string, string>;
  query?: Record<string, unknown>;
  /** The JSON body of a write. */
  body?: unknown;
}

/** Added to the error of a write whose outcome is unknown. */
export const WRITE_MAY_HAVE_ARRIVED = 'Era una escritura: puede que Funnelchat la haya recibido. Revísalo antes de repetirla.';

export interface FetchedPage<T> {
  items: T[];
  body: unknown;
  /** The query of the next page, or `null` on the last one. */
  next: PageQuery | null;
}

export class ApiClient {
  readonly baseUrl: string;
  /** Requests sent, retries included. */
  requests = 0;

  readonly #apiKey: string;
  readonly #options: ClientOptions;

  constructor(options: ClientOptions) {
    this.#apiKey = options.apiKey;
    this.#options = options;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
  }

  /** What `JSON.stringify(client)` shows: never the key. */
  toJSON(): { baseUrl: string } {
    return { baseUrl: this.baseUrl };
  }

  /** One `GET` of `route`, with retries. Returns the parsed body. */
  async get<T = unknown>(route: Endpoint, options: RequestOptions = {}): Promise<T> {
    return (await this.#send(route, options)) as T;
  }

  /** One write (`POST`) of `route` with a JSON `body`, sent once and never retried. Returns the parsed body. */
  async post<T = unknown>(route: Endpoint, options: RequestOptions = {}): Promise<T> {
    if (route.method !== 'POST') throw new TypeError(`${route.method} ${route.path} no es una escritura.`);
    return (await this.#send(route, options)) as T;
  }

  /** One call of `route` with its own method: a `GET` is retried, any other method is a write, sent once. */
  async request<T = unknown>(route: Endpoint, options: RequestOptions = {}): Promise<T> {
    return (await this.#send(route, options)) as T;
  }

  /** One page of a listing route, and the query of the page after it. */
  async page<T = unknown>(route: Endpoint, options: RequestOptions = {}): Promise<FetchedPage<T>> {
    const body = await this.#send(route, options);
    return { items: extractItems<T>(body), body, next: followingPage(body, options.query ?? {}) };
  }

  /** Every item of every page of a listing route. */
  async *all<T = unknown>(route: Endpoint, options: RequestOptions = {}): AsyncGenerator<T, void, undefined> {
    let query: Record<string, unknown> = { ...options.query };
    for (;;) {
      const page = await this.page<T>(route, { ...options, query });
      yield* page.items;
      if (!page.next) return;
      query = mergeNext(query, page.next);
    }
  }

  async #send(route: Endpoint, options: RequestOptions): Promise<unknown> {
    const opts = this.#options;
    const method = route.method;
    const pathname = interpolatePath(route.path, options.path);
    const url = joinUrl(this.baseUrl, pathname, serializeQuery(options.query));
    const maxRetries = Math.max(0, opts.maxRetries ?? DEFAULT_MAX_RETRIES);
    const maxWait = opts.maxWaitSeconds ?? DEFAULT_MAX_WAIT_SECONDS;
    const retriesAllowed = method === 'GET';
    const random = opts.random ?? Math.random;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Accept-Language': 'es',
      'User-Agent': `${USER_AGENT_PRODUCT}/${VERSION} node/${process.version}`,
      Authorization: `Bearer ${this.#apiKey}`,
    };
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (payload !== undefined) headers['Content-Type'] = 'application/json';

    for (let attempt = 0; ; attempt++) {
      const canRetry = retriesAllowed && attempt < maxRetries;
      await this.#pace();
      this.requests++;
      const started = opts.clock();
      opts.log?.(`→ ${method} ${url}${attempt > 0 ? ` (intento ${attempt + 1})` : ''}`);

      let response: Response;
      let text: string;
      try {
        ({ response, text } = await this.#attempt(method, url, headers, payload));
      } catch (error) {
        if (error instanceof InterruptedError) throw error;
        if (canRetry) {
          const delay = backoffMs(attempt, random);
          opts.log?.(`← ${describeConnectionError(error)}; se reintenta en ${formatSeconds(delay / 1000)}`);
          await this.#sleep(delay);
          continue;
        }
        if (!retriesAllowed && error instanceof ConnectionError) error.hint = [error.hint, WRITE_MAY_HAVE_ARRIVED].filter(Boolean).join('\n');
        throw error;
      }

      const requestId = response.headers.get('x-request-id') ?? undefined;
      opts.log?.(`← ${response.status} en ${opts.clock() - started} ms${requestId ? ` · X-Request-Id ${requestId}` : ''}`);
      const body = parseBody(response, text);
      if (response.ok) return body;

      const retryAfter = parseRetryAfter(response.headers.get('retry-after'), opts.clock());
      const error = new ApiError({
        status: response.status,
        body,
        retryAfter,
        method,
        route: route.path,
        domain: route.domain,
        permission: route.permission,
        requestId,
      });

      const final = nothingDone(error.apiCode);
      const retryable = !final && (response.status === 429 || (response.status >= 500 && !NOT_RETRIED.has(error.apiCode ?? '')));
      if (!retriesAllowed && !final && response.status >= 500 && error.apiCode !== 'edge_misconfigured' && error.apiCode !== 'gate_unavailable') {
        error.hint = [WRITE_MAY_HAVE_ARRIVED, error.hint].filter(Boolean).join('\n');
      }
      if (!retryable) throw error;

      if (retryAfter !== undefined && retryAfter > maxWait) {
        throw stopForLongWait(error, retryAfter, opts.clock(), method);
      }
      if (!canRetry) {
        if (response.status === 429) error.hint = [`Espera ${formatSeconds(retryAfter ?? 60)} y vuelve a intentarlo.`, error.hint].filter(Boolean).join('\n');
        throw error;
      }
      const delay = retryAfter !== undefined ? Math.ceil(retryAfter * 1000) : backoffMs(attempt, random);
      opts.log?.(`  ${response.status}${error.apiCode ? ` ${error.apiCode}` : ''}: esperando ${formatSeconds(delay / 1000)}${retryAfter !== undefined ? ' (Retry-After)' : ''}`);
      await this.#sleep(delay);
    }
  }

  /** The pacer's turn; Ctrl+C while waiting for it is an {@link InterruptedError}, never an unexpected error. */
  async #pace(): Promise<void> {
    const signal = this.#options.signal;
    if (signal?.aborted) throw new InterruptedError();
    try {
      await this.#options.pacer.wait(signal);
    } catch (error) {
      if (signal?.aborted) throw new InterruptedError();
      throw error;
    }
  }

  async #sleep(ms: number): Promise<void> {
    try {
      await this.#options.sleep(ms, this.#options.signal);
    } catch (error) {
      if (this.#options.signal?.aborted) throw new InterruptedError();
      throw error;
    }
  }

  async #attempt(method: string, url: string, headers: Record<string, string>, payload: string | undefined): Promise<{ response: Response; text: string }> {
    const signal = this.#options.signal;
    if (signal?.aborted) throw new InterruptedError();
    const timeoutMs = this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const classify = (cause: unknown): Error => {
      if (signal?.aborted) return new InterruptedError();
      if (timedOut) return new ConnectionError(`La API de Funnelchat no respondió en ${timeoutMs / 1000} s.`, cause);
      return new ConnectionError(`No se pudo conectar con la API de Funnelchat (${hostOf(url)}).`, cause);
    };

    try {
      let response: Response;
      try {
        response = await this.#options.fetch(url, { method, headers, signal: controller.signal, ...(payload !== undefined ? { body: payload } : {}) });
      } catch (error) {
        throw classify(error);
      }
      try {
        return { response, text: await response.text() };
      } catch (error) {
        throw classify(error);
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** The query of the next page: `{ cursor }` drops `page` and the other way around. */
export function mergeNext(query: Record<string, unknown>, next: PageQuery): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...query, ...next };
  if ('cursor' in next) delete merged.page;
  if ('page' in next) delete merged.cursor;
  return merged;
}

/** Exponential backoff with up to 25 % of jitter: 1 s, 2 s, 4 s… up to 30 s. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(INITIAL_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
  return Math.round(base * (1 - 0.25 * random()));
}

/** A `429`/`503` whose `Retry-After` is longer than the CLI waits for: stop, and say when it resets. */
function stopForLongWait(error: ApiError, retryAfter: number, now: number, method: string): ApiError {
  const at = new Date(now + retryAfter * 1000);
  const when = `${formatSeconds(retryAfter)} (a las ${at.toISOString().slice(11, 16)} UTC del ${at.toISOString().slice(0, 10)})`;
  let message: string;
  if (error.apiCode === 'daily_cap_exceeded') {
    const domain = error.domain ?? 'esta área';
    message = `Esta clave alcanzó el tope diario de llamadas a ${domain}. Se renueva en ${when}.`;
  } else {
    message = `${error.message} La API pide esperar ${when}, más de lo que la CLI espera por su cuenta.`;
  }
  return new ApiError({
    status: error.status,
    body: error.apiCode ? { error: error.apiCode } : null,
    retryAfter,
    method,
    route: error.route,
    domain: error.domain,
    permission: null,
    requestId: error.requestId,
    override: {
      message,
      exitCode: error.status === 429 ? ExitCode.RATE_LIMITED : ExitCode.API,
      apiMessage: error.apiCode === 'daily_cap_exceeded' ? undefined : error.apiMessage,
      details: { resets_at: at.toISOString() },
    },
  });
}

export function formatSeconds(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${h} h${m ? ` ${m} min` : ''}`;
}

/** The decoded body: JSON when it parses, the text otherwise, `null` when there is none (a `204`). */
function parseBody(response: Response, text: string): unknown {
  if (text === '') return null;
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('json') || /^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text.length <= 300 ? text : `${text.slice(0, 300)}…`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function describeConnectionError(error: unknown): string {
  return error instanceof Error ? error.message : 'error de red';
}
