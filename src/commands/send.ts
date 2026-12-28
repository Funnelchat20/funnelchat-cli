/**
 * `funnelchat send <phone> <text...>`: a text message to a phone, and its status live.
 *
 * - `POST /api/v1/message/send-message` with `{device_id, phone, text}` (conversations v1.19.21): no
 *   `contact_id` needed. A phone that is not a contact yet becomes one, which needs conversations:write
 *   (it includes conversations:send). It answers `200 {message}` with `id`, `contact_id` and status
 *   `queued`. Sent once: a write is never retried.
 * - `GET /api/v1/contacts/{contact}/messages/{message}` (conversations:read): its `status`, read with
 *   backoff (1 s, 2 s, 4 s… up to 10 s, back to 1 s after each change) until `read`, `failed`, `null` (an
 *   outcome the provider never confirmed: it does not change any more) or `--timeout`. conversations has no
 *   daily cap.
 *
 * Without `--device`, the only connected number of the account (`GET /api/v1/devices`, accounts:read).
 * Before the send it asks for confirmation, unless `--yes`: a WhatsApp message cannot be taken back. Without a
 * terminal and without `--yes` it is refused with exit code 2 and `confirmation_required`: nothing is sent.
 */
import { ApiError, CliError, ExitCode, InterruptedError, isRecord, usageError } from '../errors.js';
import { routes } from '../generated/routes.js';
import type { Context } from '../context.js';
import { toCliError } from '../output.js';
import { isYes, promptLine } from './api.js';
import { pause, seconds } from './common.js';
import { deviceLabel, pickDevice } from './numbers.js';

export interface SendFlags {
  device?: string;
  timeout?: string;
  yes?: boolean;
}

export const SEND_TIMEOUT_SECONDS = 90;
const FIRST_POLL_MS = 1_000;
const MAX_POLL_MS = 10_000;

/** Digits with the country code; spaces, dashes, dots, parentheses and a leading `+` are dropped. */
export function normalizePhone(value: string): string {
  const digits = value.trim().replace(/^\+/, '').replace(/[\s\-.()]/g, '');
  if (!/^\d{7,15}$/.test(digits)) {
    throw usageError(`El teléfono debe tener el código de país y solo dígitos, por ejemplo 5491122334455: ${value}`);
  }
  return digits;
}

/** `'text'` for a POSIX shell: the example of a command to run again as it was typed. */
function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The message of an answer: `{message}` (the send), `{data}` or the resource itself (the read). */
function messageOf(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body)) return null;
  if (isRecord(body.message)) return body.message;
  if (isRecord(body.data)) return body.data;
  return 'status' in body || 'id' in body ? body : null;
}

const statusOf = (message: Record<string, unknown>): string | null => (typeof message.status === 'string' ? message.status : null);
const isFinal = (status: string | null): boolean => status === null || status === 'read' || status === 'failed';
/** A status in words, for people: `--json` keeps the API's value (`queued`, `sent`…). */
const STATUS_WORDS: Record<string, string> = { queued: 'en cola', sent: 'enviado', delivered: 'entregado', read: 'leído', failed: 'falló' };
const shown = (status: string | null): string => (status === null ? 'desconocido' : (STATUS_WORDS[status] ?? status));

export async function send(ctx: Context, phoneArg: string, words: string[], flags: SendFlags): Promise<void> {
  const phone = normalizePhone(phoneArg);
  const text = words.join(' ');
  if (text.trim() === '') throw usageError('El mensaje no tiene texto.');
  const timeout = flags.timeout === undefined ? SEND_TIMEOUT_SECONDS : seconds(flags.timeout, '--timeout');
  const picked = await pickDevice(ctx, flags.device, { qrOnly: false, retry: (id) => `funnelchat send ${phone} ${shellQuote(text)} --device ${id}` });
  const from = previewText(picked.device ? deviceLabel(picked.device) : `el número ${picked.id}`);
  if (flags.yes !== true) await confirmSend(ctx, { phone, text, deviceId: picked.id, from });
  const client = ctx.client();

  ctx.out.progress(`Enviando a ${phone} desde ${from}…`);
  let answer: unknown;
  try {
    answer = await client.post(routes.sendMessage, { body: { device_id: picked.id, phone, text } });
  } catch (error) {
    throw explainSendError(error);
  }
  let message = messageOf(answer);
  const messageId = message?.id;
  const contactId = message?.contact_id;
  if (!message || messageId === undefined || messageId === null || contactId === undefined || contactId === null) {
    ctx.out.result({ device_id: picked.id, phone, message, outcome: 'not_watched' }, () =>
      `Enviado a ${phone}, pero la API no devolvió el id del mensaje: no se puede seguir su estado.`,
    );
    return;
  }

  const started = ctx.io.clock();
  const elapsed = () => Math.round((ctx.io.clock() - started) / 1000);
  let status = statusOf(message);
  const statuses: { status: string | null; seconds: number }[] = [{ status, seconds: 0 }];
  ctx.out.progress(`  ${shown(status)}`);
  const deadline = started + timeout * 1000;
  let delay = FIRST_POLL_MS;
  const ids = { message_id: messageId, contact_id: contactId };

  try {
    while (!isFinal(status) && ctx.io.clock() < deadline) {
      await pause(ctx, Math.min(delay, deadline - ctx.io.clock()));
      const read = messageOf(await client.get(routes.messageShow, { path: { contact: String(contactId), message: String(messageId) } }));
      if (!read) continue;
      message = read;
      const next = statusOf(read);
      if (next === status) {
        delay = Math.min(delay * 2, MAX_POLL_MS);
        continue;
      }
      status = next;
      statuses.push({ status, seconds: elapsed() });
      ctx.out.progress(`  ${shown(status).padEnd(10)} a los ${elapsed()} s`);
      delay = FIRST_POLL_MS;
    }
  } catch (error) {
    throw alreadySent(error, ids, status);
  }

  if (status === 'failed') {
    const failure = isRecord(message.error) ? message.error : {};
    const why = [failure.title, failure.reason ?? failure.code].filter((v) => v !== null && v !== undefined && v !== '').map(String);
    throw new CliError(`El mensaje falló${why.length ? `: ${why.join(' · ')}` : '.'}`, {
      exitCode: ExitCode.API,
      code: 'message_failed',
      hint: `Mensaje ${String(messageId)} a ${phone} (contacto ${String(contactId)}).`,
      details: { ...ids, status, error: message.error ?? null, statuses },
    });
  }

  const outcome = status === 'read' ? 'read' : status === null ? 'unknown' : timeout === 0 ? 'not_watched' : 'timeout';
  const where = `GET /api/v1/contacts/${String(contactId)}/messages/${String(messageId)}`;
  ctx.out.result({ device_id: picked.id, phone, message, statuses, outcome }, () => {
    const head = `Mensaje ${String(messageId)} a ${phone}`;
    if (outcome === 'read') return `${head}: leído ${elapsed()} s después de enviarlo.`;
    if (outcome === 'unknown') {
      return [`${head}: el proveedor no confirmó ni rechazó el envío. Puede que haya llegado, y su estado ya no va a cambiar.`];
    }
    if (outcome === 'not_watched') return [`${head}: ${shown(status)} (sin seguimiento: --timeout 0).`, `Su estado: ${where}`];
    return [
      `${head}: ${shown(status)} a los ${timeout} s; se dejó de seguir (--timeout).`,
      ...(status === 'delivered' ? ['Si el destinatario desactivó las confirmaciones de lectura, se queda en entregado.'] : []),
      `Su estado sigue cambiando en Funnelchat: ${where}, o el webhook message.status_changed.`,
    ];
  });
}

/** Asks before the send: in a terminal, to type yes; without one (a script, an agent), it needs --yes. */
async function confirmSend(ctx: Context, send: { phone: string; text: string; deviceId: string; from: string }): Promise<void> {
  if (!ctx.io.stdin.isTTY) {
    throw new CliError(`Enviar a ${send.phone} desde ${send.from} no se puede deshacer: necesita una confirmación, y no hay terminal para darla.`, {
      exitCode: ExitCode.USAGE,
      code: 'confirmation_required',
      hint: 'No se envió nada. Si estás seguro, ejecuta el mismo comando con --yes antes del teléfono y el mensaje.',
      details: { device_id: send.deviceId, phone: send.phone },
    });
  }
  const question = `Enviar a ${send.phone} desde ${send.from}: ${previewText(send.text)}\nSale por WhatsApp y no se puede deshacer. Escribe "sí" para continuar: `;
  if (!isYes(await promptLine(ctx.io.stdin, ctx.io.stderr, question, ctx.io.signal))) {
    throw new CliError('No se confirmó: no se envió nada.', { exitCode: ExitCode.USAGE, code: 'not_confirmed' });
  }
}

/** Keeps control characters and line breaks in the confirmation preview on a single line. */
function previewText(text: string): string {
  return text.replace(/[\\\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, (character) =>
    character === '\\' ? '\\\\' : `\\u${character.codePointAt(0)!.toString(16).padStart(4, '0')}`,
  );
}

/** A rejected send, in plain words, saying that nothing went out where the API guarantees it. */
function explainSendError(error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  const add = (line: string) => {
    error.hint = [line, error.hint].filter(Boolean).join('\n');
  };
  if (error.status === 403 && (error.apiCode === undefined || error.apiCode === 'permission_denied')) {
    add('Enviar necesita conversations:send; a un teléfono que todavía no es un contacto también necesita conversations:write, porque el envío crea el contacto.');
  } else if (error.status === 404 && error.apiCode !== 'route_not_found') {
    add('No se envió nada. Puede que el teléfono sea un contacto de otro workspace de tu cuenta, o que --device no sea uno de tus números.');
  } else if (error.status === 429 && error.apiCode === 'rate_limited') {
    add('No se envió nada: el número está enviando demasiado rápido (por segundo, o por minuto al mismo contacto).');
  } else if (error.status === 422 && error.fieldErrors) {
    add('No se envió nada.');
  }
  return error;
}

/** Any stop after the send: the message went out, and must not be sent again. */
function alreadySent(error: unknown, ids: { message_id: unknown; contact_id: unknown }, status: string | null): CliError {
  const cliError =
    error instanceof InterruptedError
      ? new CliError(`Se dejó de seguir el mensaje (Ctrl+C); su último estado fue ${shown(status)}.`, { exitCode: ExitCode.INTERRUPTED, code: 'interrupted' })
      : toCliError(error);
  if (error instanceof ApiError && error.status === 403) cliError.hint = [cliError.hint, 'Seguir el estado necesita conversations:read.'].filter(Boolean).join('\n');
  const sent = `El mensaje se envió (id ${String(ids.message_id)}, contacto ${String(ids.contact_id)}): no lo vuelvas a enviar. Su estado: GET /api/v1/contacts/${String(ids.contact_id)}/messages/${String(ids.message_id)}`;
  cliError.hint = [cliError.hint, sent].filter(Boolean).join('\n');
  Object.assign(cliError.details, ids, { last_status: status });
  return cliError;
}
