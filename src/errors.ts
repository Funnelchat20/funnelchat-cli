/**
 * Errors of the CLI and their exit codes. Every failure that reaches the user is a {@link CliError}:
 * it carries the exit code, a stable `code` for scripts (`--json`) and, when there is one, a hint
 * with what to do next.
 */

/** Exit codes. Documented in the README ("Exit codes"); scripts can rely on them. */
export const ExitCode = {
  OK: 0,
  /** Something the CLI did not expect. */
  UNEXPECTED: 1,
  /** Wrong command, option or value; or `--resume` with options that differ from the original run. */
  USAGE: 2,
  /** No key, a key the API rejects (`401`), or a key without the permission the route needs (`403`). */
  AUTH: 3,
  /** The resource does not exist in the account, or belongs to another one: `404 not_found` for both. */
  NOT_FOUND: 4,
  /** A limit the CLI does not wait for: the daily cap or a `Retry-After` too long. Resumable. */
  RATE_LIMITED: 5,
  /**
   * The API failed (`5xx`, `422`…) or could not be reached, after the retries; the account's payment is
   * overdue (`402 payment_required`); or a sent message failed.
   */
  API: 6,
  /** The output already exists: the CLI never overwrites a file. */
  EXISTS: 7,
  /** The CLI waited and it did not happen: no number connected within `connect --timeout`. */
  TIMEOUT: 8,
  /** Interrupted with Ctrl+C. An export can be resumed. */
  INTERRUPTED: 130,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export interface CliErrorOptions {
  exitCode: ExitCodeValue;
  /** Stable code for scripts, for example `daily_cap_exceeded` or `output_exists`. */
  code: string;
  /** What to do next, in one or two lines. */
  hint?: string;
  /** Extra machine-readable details for `--json`. */
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class CliError extends Error {
  readonly exitCode: ExitCodeValue;
  readonly code: string;
  hint: string | undefined;
  readonly details: Record<string, unknown>;

  constructor(message: string, options: CliErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.exitCode = options.exitCode;
    this.code = options.code;
    this.hint = options.hint;
    this.details = { ...options.details };
  }
}

export function usageError(message: string, hint?: string): CliError {
  return new CliError(message, { exitCode: ExitCode.USAGE, code: 'usage', ...(hint ? { hint } : {}) });
}

/** Validation details of a Laravel `422`: field name -> messages. */
export type FieldErrors = Record<string, string[]>;

export interface ApiErrorInit {
  status: number;
  body: unknown;
  retryAfter: number | undefined;
  method: string;
  /** Route template (`/api/v1/contacts/{contact}`), never the URL with its query. */
  route: string;
  domain: string | null;
  permission: string | null;
  /** `X-Request-Id` of the response: the id support finds the call by. */
  requestId?: string | undefined;
  /** Replaces the default description (used when the CLI decides to stop on a long wait). */
  override?: { message: string; exitCode: ExitCodeValue; apiMessage?: string | undefined; details?: Record<string, unknown> };
}

/** The API answered with a non-2xx status. */
export class ApiError extends CliError {
  readonly status: number;
  /** The stable `error` code of the body (`daily_cap_exceeded`, `permission_denied`…), when there is one. */
  readonly apiCode: string | undefined;
  /** Seconds from `Retry-After`, when present. */
  readonly retryAfter: number | undefined;
  readonly fieldErrors: FieldErrors | undefined;
  readonly route: string;
  readonly domain: string | null;
  /** `X-Request-Id` of the response, when it had one. */
  readonly requestId: string | undefined;
  /**
   * The API's own `message`, when the error shows it: on a line of its own, quoted, never inside the CLI's
   * sentence (in `api_message` with `--json`).
   */
  readonly apiMessage: string | undefined;
  /** First validation error shown in the terminal. JSON carries the full errors object. */
  readonly fieldDetail: string | undefined;

  constructor(init: ApiErrorInit) {
    const record = isRecord(init.body) ? init.body : undefined;
    const apiCode = typeof record?.error === 'string' && record.error !== '' ? record.error : undefined;
    const apiMessage = typeof record?.message === 'string' && record.message !== '' ? record.message : undefined;
    const fieldErrors = isRecord(record?.errors) ? (record.errors as FieldErrors) : undefined;
    const described = describe(init, apiCode, apiMessage, fieldErrors);
    const { exitCode, message } = init.override ?? described;
    const shown = init.override ? init.override.apiMessage : described.quote ? apiMessage : undefined;
    const hint = withRequestId(init.override ? undefined : described.hint, init.requestId);
    super(message, {
      exitCode,
      code: apiCode ?? `http_${init.status}`,
      ...(hint ? { hint } : {}),
      details: {
        status: init.status,
        route: `${init.method} ${init.route}`,
        ...(apiCode ? { api_error: apiCode } : {}),
        ...(init.retryAfter !== undefined ? { retry_after: init.retryAfter } : {}),
        ...(shown ? { api_message: shown } : {}),
        ...(fieldErrors ? { errors: fieldErrors } : {}),
        ...(init.requestId ? { request_id: init.requestId } : {}),
        ...init.override?.details,
      },
    });
    this.status = init.status;
    this.apiCode = apiCode;
    this.retryAfter = init.retryAfter;
    this.fieldErrors = fieldErrors;
    this.route = init.route;
    this.domain = init.domain;
    this.requestId = init.requestId;
    this.apiMessage = shown;
    this.fieldDetail = init.override ? undefined : described.fieldDetail;
  }
}

/** The hint plus the line with the id to cite, when the response had one. */
function withRequestId(hint: string | undefined, requestId: string | undefined): string | undefined {
  if (!requestId) return hint;
  const cite = `Id de la solicitud (X-Request-Id): ${requestId}. Cítalo, con la hora aproximada, si reportas esto a soporte.`;
  return hint ? `${hint}\n${cite}` : cite;
}

/**
 * The stable `error` codes the commands can get, in plain words (the API's own `message` changes by area). The exit code still comes from the status. `payment_required` is declared by the spec
 * since portal v0.6.15 for most routes, those of `send` and `connect` included; the codes under "numbers,
 * Meta and the plan" and `gate_misconfigured`, since v0.6.16, mostly on routes only `funnelchat api` calls.
 * With `keepApiMessage`, the API's `message` is shown too: it says what the code alone does not (Meta's reason).
 * The others, all in production: conversations v1.19.21 (sends of a key), accounts v1.5.97 (connect links)
 * and communities v2.35.7 (following a group), as the full unified spec of developers-portal 99928866 and funnelchat-node
 * feat/seguir-un-grupo @ f913feb (src/core/error-codes.ts) list them.
 */
export const KNOWN_API_ERRORS: Readonly<Record<string, { message: string; hint?: string; keepApiMessage?: true; nothingDone?: true }>> = {
  // any route
  payment_required: {
    message: 'El pago de la cuenta o del workspace está vencido: la API no acepta sus llamadas hasta que se regularice.',
    hint: 'Regularízalo en el panel de Funnelchat. Reintentar no sirve.',
  },
  gate_misconfigured: {
    message: 'La API no está disponible ahora: su puerta de acceso no está configurada para esta ruta.',
    hint: 'Es un problema del lado de Funnelchat: por favor, repórtalo.',
  },
  // numbers, Meta and the plan
  device_not_meta: { message: 'Ese número no es oficial (WhatsApp Cloud API), y esto necesita uno.', hint: 'Mira tus números con `funnelchat numbers list`.' },
  device_not_ready: { message: 'Ese número oficial todavía no está conectado a Meta.', hint: 'Míralo con `funnelchat numbers list`.' },
  unsupported_provider: { message: 'Ese número no permite este cambio: depende de cómo está conectado.', hint: 'Mira su conexión con `funnelchat numbers list`.' },
  meta_error: { message: 'Meta rechazó la solicitud', keepApiMessage: true },
  provider_error: { message: 'El proveedor de WhatsApp no respondió.', hint: 'Vuelve a intentarlo en unos minutos.' },
  plan_cap_reached: { message: 'Se alcanzó el tope de tu plan para esto: no se hizo nada', hint: 'Cambia el plan desde el panel.', keepApiMessage: true },
  webhooks_limit_reached: { message: 'El workspace ya tiene 50 suscripciones de webhook, el máximo posible, sea cual sea su estado.', hint: 'Borra una para crear otra.' },
  // send
  window_closed: {
    message: 'WhatsApp no deja que este número le envíe texto libre a este contacto ahora: en un número oficial, el texto libre solo sale dentro de las 24 horas desde el último mensaje del contacto, así que el primer mensaje a un contacto nuevo tiene que ser una plantilla.',
    hint: 'No se envió nada. Pídele al contacto que te escriba primero, o envía desde un número conectado por QR.',
  },
  recipient_mismatch: { message: 'El teléfono no es el de ese contacto.', hint: 'No se envió nada.' },
  recipient_unsupported: { message: 'Ese destinatario es un grupo, una lista de difusión o un canal: `send` le escribe a una persona.', hint: 'No se envió nada.' },
  antiblock_duplicate_content: {
    message: 'El mismo texto ya se envió demasiadas veces a un contacto que no respondió: Funnelchat lo frenó para proteger el número.',
    hint: 'No se envió nada.',
  },
  antiblock_unanswered_limit: {
    message: 'Demasiados mensajes seguidos a un contacto que no respondió: Funnelchat lo frenó para proteger el número.',
    hint: 'No se envió nada. Espera a que el contacto responda.',
  },
  device_unavailable: { message: 'El número no está conectado o no puede enviar ahora.', hint: 'No se envió nada. Revísalo con `funnelchat numbers list`.' },
  not_sent: { message: 'No se pudo registrar el mensaje para enviarlo.', hint: 'No se envió nada.' },
  mac_lockout_24h: {
    message: 'La cuenta agotó sus contactos activos mensuales (MACs) y está bloqueada por 24 horas.',
    hint: 'No se envió nada. Reintentar no sirve: mira `funnelchat mac status`.',
    nothingDone: true,
  },
  mac_limit_reached: { message: 'La cuenta agotó sus contactos activos mensuales (MACs).', hint: 'No se envió nada. Reintentar no sirve: mira `funnelchat mac status`.', nothingDone: true },
  // connect
  numbers_not_included: { message: 'Tu plan no incluye números de WhatsApp.', hint: 'No se creó ningún link. Cambia el plan desde el panel.' },
  number_limit_reached: { message: 'Todos los números de tu plan están en uso.', hint: 'No se creó ningún link. Borra un número o cambia el plan desde el panel.' },
  connect_not_allowed: { message: 'Solo el dueño de la cuenta puede conectar números, y esta clave no es del dueño.', hint: 'No se creó ningún link.' },
  too_many_open_links: { message: 'La cuenta ya tiene 20 links de conexión abiertos.', hint: 'No se creó ningún link. Terminan cuando se usan o cuando vencen.' },
  // connect --device
  invalid_reference_device: { message: 'Ese número no es uno de los números de tu cuenta.', hint: 'No se creó ningún link. Míralos con `funnelchat numbers list`.' },
  connection_type_mismatch: {
    message: 'El link no es del tipo del número: un número conectado por QR se reconecta por QR, y uno oficial por Meta.',
    hint: 'No se creó ningún link. Puede que el número haya cambiado desde que se listó: revísalo con `funnelchat numbers list` y vuelve a intentarlo.',
  },
  meta_connect_disabled: {
    message: 'Conectar por Meta con un link (un número oficial o un número de EE. UU.) todavía no está disponible.',
    hint: 'No se creó ningún link. Sí se puede conectar un número por QR: `funnelchat connect`.',
    nothingDone: true,
  },
  // groups
  provider_unsupported: { message: 'El número no puede hacer eso: solo un número conectado por QR puede seguir grupos.' },
  group_not_found: {
    message: 'Ese grupo no es uno de los grupos del número (o es de otro workspace de la cuenta).',
    hint: 'Lístalos con `funnelchat groups` y usa el uid que muestra.',
  },
  device_not_found: { message: 'Ese número no es de la cuenta (o del workspace de esta clave).', hint: 'Míralos con `funnelchat numbers list`.' },
  device_not_connected: { message: 'El número no está conectado.', hint: 'Míralo con `funnelchat numbers list`.' },
  device_not_group_admin: { message: 'El número no es administrador de ese grupo.' },
  unsupported_group_type: { message: 'Ese uid es una comunidad o un canal, no un grupo.' },
  import_permission_required: { message: 'Seguir un grupo necesita el permiso Grupos y campañas → Administrar grupos (`communities:operate`).', hint: 'Crea una clave con ese permiso.' },
  import_rate_limited: { message: 'Este número ya siguió 5 grupos en el último minuto.' },
  import_in_progress: { message: 'Ese grupo se está importando en este momento.', hint: 'Vuelve a intentarlo en unos segundos.' },
};

/**
 * Codes that say for sure that nothing was done and that waiting does not change it: their error never gets
 * «it may have arrived» nor «wait and try again», which would contradict their own hint.
 */
export function nothingDone(apiCode: string | undefined): boolean {
  return apiCode !== undefined && Object.hasOwn(KNOWN_API_ERRORS, apiCode) && KNOWN_API_ERRORS[apiCode]?.nothingDone === true;
}

function exitCodeOf(status: number): ExitCodeValue {
  if (status === 401 || status === 403) return ExitCode.AUTH;
  if (status === 404) return ExitCode.NOT_FOUND;
  if (status === 429) return ExitCode.RATE_LIMITED;
  return ExitCode.API;
}

function describe(
  init: ApiErrorInit,
  apiCode: string | undefined,
  apiMessage: string | undefined,
  fieldErrors: FieldErrors | undefined,
): { exitCode: ExitCodeValue; message: string; hint?: string; quote?: true; fieldDetail?: string } {
  const where = `${init.method} ${init.route}`;
  // The API's `message` never goes inside the CLI's sentence, but on a line of its own.
  const quote = apiMessage ? { quote: true as const } : {};
  const { status } = init;
  if (status === 401) {
    return {
      exitCode: ExitCode.AUTH,
      message: `La API rechazó la clave (401 en ${where}).`,
      ...quote,
      hint: 'Revisa que la clave esté completa (con el `<id>|` al principio) y siga activa, y vuelve a ejecutar `funnelchat login`.',
    };
  }
  const known = apiCode !== undefined && Object.hasOwn(KNOWN_API_ERRORS, apiCode) ? KNOWN_API_ERRORS[apiCode] : undefined;
  if (known) {
    const message = `${known.message} (${status} ${apiCode} en ${where})${known.keepApiMessage ? '.' : ''}`;
    return { exitCode: exitCodeOf(status), message, ...(known.hint ? { hint: known.hint } : {}), ...(known.keepApiMessage ? quote : {}) };
  }
  if (status === 403) {
    const permission = init.permission ? ` Esta ruta necesita \`${init.permission}\`.` : '';
    return {
      exitCode: ExitCode.AUTH,
      message: `La clave no puede usar ${where} (403${apiCode ? ` ${apiCode}` : ''}).`,
      ...quote,
      hint: apiCode === 'route_not_available' ? 'Por ahora ninguna clave la habilita.' : `Crea una clave con el permiso que falta.${permission}`,
    };
  }
  if (status === 404 && apiCode === 'route_not_found') {
    return {
      exitCode: ExitCode.NOT_FOUND,
      message: `La ruta no existe en la API (404 route_not_found en ${where}).`,
      hint: 'La CLI solo llama a rutas de la referencia de la API: revisa que la URL base sea la de la API pública (https://api.funnelchat.com) y que tengas la última versión de la CLI.',
    };
  }
  if (status === 404) {
    return { exitCode: ExitCode.NOT_FOUND, message: `No existe en tu cuenta (404 en ${where}).`, ...quote };
  }
  if (status === 429) {
    return { exitCode: ExitCode.RATE_LIMITED, message: `La API pidió esperar (429${apiCode ? ` ${apiCode}` : ''} en ${where}).`, ...quote };
  }
  if (status === 422 && fieldErrors) {
    const first = Object.entries(fieldErrors)[0];
    return {
      exitCode: ExitCode.API,
      message: `La API no aceptó la solicitud (422 en ${where}).`,
      ...quote,
      ...(first ? { fieldDetail: `${first[0]}: ${first[1]?.[0] ?? ''}` } : {}),
    };
  }
  if (status === 500 && apiCode === 'edge_misconfigured') {
    return {
      exitCode: ExitCode.API,
      message: `La API no está disponible ahora (500 edge_misconfigured en ${where}): la entrada de la API no está configurada para llegar a esta área.`,
      hint: 'Es un problema del lado de Funnelchat: por favor, repórtalo.',
    };
  }
  if (status === 502 && apiCode === 'origin_unreachable') {
    return {
      exitCode: ExitCode.API,
      message: `La API no está disponible ahora (502 origin_unreachable en ${where}): la entrada de la API no pudo llegar al área que atiende la ruta.`,
      hint: 'Vuelve a intentarlo en unos minutos; si sigue pasando, por favor, repórtalo.',
    };
  }
  return { exitCode: ExitCode.API, message: `La API respondió ${status}${apiCode ? ` ${apiCode}` : ''} en ${where}.`, ...quote };
}

/** The request never got an answer: DNS, connection refused, reset, TLS, timeout. */
export class ConnectionError extends CliError {
  constructor(message: string, cause?: unknown) {
    super(message, { exitCode: ExitCode.API, code: 'connection_error', hint: 'Revisa tu conexión y la URL base, y vuelve a intentarlo.', cause });
  }
}

export class InterruptedError extends CliError {
  constructor() {
    super('Interrumpido.', { exitCode: ExitCode.INTERRUPTED, code: 'interrupted' });
  }
}

/**
 * What a command that stopped after Ctrl+C reports: exit code 130 whatever the error that surfaced while
 * stopping (an aborted wait or request), with the hint and details it had (how to resume an export).
 */
export function asInterrupted(error: unknown): CliError {
  if (error instanceof CliError && error.exitCode === ExitCode.INTERRUPTED) return error;
  const interrupted = new InterruptedError();
  if (error instanceof CliError) {
    interrupted.hint = error.hint;
    Object.assign(interrupted.details, error.details);
  }
  return interrupted;
}

/**
 * Seconds to wait from a `Retry-After` header: delta-seconds (`"30"`) or an HTTP date.
 * `undefined` when absent or unreadable. (Copied from funnelchat-node feat/inicial @ de14b86,
 * src/core/errors.ts.)
 */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
