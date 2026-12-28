/**
 * `funnelchat connect`: a link to connect a WhatsApp number, and the wait until it connects.
 *
 * - `POST /api/v1/connect-links` (accounts v1.5.97; needs accounts:operate): a page on Funnelchat's domain
 *   that works once. Opening it does not use it; tapping its button does. `url` comes only in this answer.
 *   The CLI sends it once: a write is never retried. Two kinds of link, both by QR:
 *   - by default, `{type: "qr"}`: tapping the button creates the number and shows the QR, renewed every
 *     5 seconds, for 10 minutes.
 *   - `--device <id>`, `{type: "qr", device_id}`: reconnects that number, it adds none.
 *   (StoreConnectLinkRequest and the description of the route in spec/funnelchat.json.)
 * - No link through Meta (`type: "meta"`: an official number, the US number of `--us-number`, or the
 *   reconnection of an official number): production answers it `503 meta_connect_disabled` for now, so the
 *   CLI does not offer it. `--us-number` and `--device` with an official number say so before creating anything.
 * - `GET /api/v1/devices` before creating the link and then every 5 seconds (accounts:read; each call
 *   counts toward the accounts daily cap of 10,000 per key: about 180 in the 15 minutes it waits by
 *   default). A new number: the wait ends when a number that was not connected before the link was
 *   created is connected, a new one first, else one that was already listed (the link can take a free
 *   place the account already had). A reconnection: when that number is connected. With `--device` the
 *   CLI lists the numbers even with `--no-wait`, to know how the number connects and whether it already is.
 *
 * No QR code in the terminal: the CLI has no dependency that draws one, and the page shows the QR
 * WhatsApp scans.
 */
import { CliError, ExitCode, InterruptedError, isRecord } from '../errors.js';
import { routes } from '../generated/routes.js';
import type { Context } from '../context.js';
import { toCliError } from '../output.js';
import { opaqueId, pause, seconds } from './common.js';
import { connectionOf, deviceLabel, isConnected, listDevices } from './numbers.js';

export interface ConnectFlags {
  /** `--no-wait` sets it to false. */
  wait?: boolean;
  timeout?: string;
  /** `--us-number` (hidden): not available for now; it only says so. */
  usNumber?: boolean;
  /** `--device <id>`: reconnect this number of the account. */
  device?: string;
}

/** Why a link through Meta is not offered, and what to do instead. */
const META_UNAVAILABLE_HINT = 'No se creó ningún link. Conectar por Meta con un link todavía no está disponible; un número por QR sí: `funnelchat connect`.';

export const CONNECT_TIMEOUT_SECONDS = 15 * 60;
const POLL_MS = 5_000;

interface LinkInfo {
  id: unknown;
  url: string;
  status: unknown;
  expires_at: unknown;
}

/** What changes between the two kinds of link: what is sent, what the person is told and what ends the wait. */
interface LinkPlan {
  body: Record<string, unknown>;
  /** The lines printed with the link, before waiting. */
  instructions: (link: LinkInfo) => string[];
  /** The hint of a wait that ran out. */
  timeoutHint: string;
  /** A reconnection: the number whose connection ends the wait. */
  target: Record<string, unknown> | null;
}

const SECRET = 'Quien tenga el link puede conectar un número a tu cuenta: no lo compartas.';

function expiry(link: LinkInfo): string {
  return typeof link.expires_at === 'string' ? ` y vence el ${link.expires_at}` : '';
}

const QR_PLAN: LinkPlan = {
  body: { type: 'qr' },
  instructions: (link) => [
    'Abre este link, toca el botón y escanea el código QR con WhatsApp en el teléfono que estás conectando (Dispositivos vinculados → Vincular un dispositivo):',
    '',
    `  ${link.url}`,
    '',
    `Sirve una sola vez${expiry(link)}; después de tocar el botón hay 10 minutos para escanear el QR.`,
    SECRET,
  ],
  timeoutHint: 'Si el QR no se escaneó dentro de los 10 minutos desde que se tocó el botón, el link falló: vuelve a ejecutar `funnelchat connect`.',
  target: null,
};

/** A link that reconnects `device`, a number connected by QR. An official number reconnects through Meta: not offered. */
function reconnectPlan(device: Record<string, unknown>): LinkPlan {
  const id = String(device.id);
  const label = deviceLabel(device);
  if (connectionOf(device) !== 'qr') {
    throw new CliError(`${label}, id ${id}, es un número oficial: se reconecta por Meta, y eso todavía no está disponible con un link.`, {
      exitCode: ExitCode.USAGE,
      code: 'meta_connect_unavailable',
      hint: 'No se creó ningún link. Reconéctalo desde tu cuenta de Funnelchat.',
      details: { device_id: id },
    });
  }
  const reconnects = `Reconecta el número ${id}: no agrega uno nuevo.`;
  const secret = 'Quien tenga el link puede conectar un teléfono a ese número de tu cuenta: no lo compartas.';
  return {
    body: { type: 'qr', device_id: id },
    instructions: (link) => [
      `Abre este link, toca el botón y escanea el código QR con WhatsApp en el teléfono de ${label} (Dispositivos vinculados → Vincular un dispositivo):`,
      '',
      `  ${link.url}`,
      '',
      `Sirve una sola vez${expiry(link)}; después de tocar el botón hay 10 minutos para escanear el QR. ${reconnects}`,
      secret,
    ],
    timeoutHint: `Si el QR no se escaneó dentro de los 10 minutos desde que se tocó el botón, el link falló: vuelve a ejecutar \`funnelchat connect --device ${id}\`.`,
    target: device,
  };
}

export async function connect(ctx: Context, flags: ConnectFlags): Promise<void> {
  if (flags.usNumber) {
    throw new CliError('Un número de EE. UU. con un link todavía no está disponible.', { exitCode: ExitCode.USAGE, code: 'meta_connect_unavailable', hint: META_UNAVAILABLE_HINT });
  }
  const deviceId = flags.device === undefined ? null : opaqueId(flags.device, '--device', 'dev');
  const wait = flags.wait !== false;
  const timeout = flags.timeout === undefined ? CONNECT_TIMEOUT_SECONDS : seconds(flags.timeout, '--timeout');
  const client = ctx.client();

  // What was connected before, so the wait recognises the number this link connects. A reconnection
  // lists them even without waiting: the link takes the number's type.
  const before = wait || deviceId !== null ? await listDevices(ctx) : [];
  const known = new Set(before.map((d) => String(d.id)));
  const connectedBefore = new Set(before.filter(isConnected).map((d) => String(d.id)));

  let plan: LinkPlan;
  if (deviceId !== null) {
    const device = before.find((d) => String(d.id) === deviceId);
    if (!device) {
      throw new CliError(`El número ${deviceId} no es uno de los números de tu cuenta.`, {
        exitCode: ExitCode.NOT_FOUND,
        code: 'device_not_found',
        hint: 'No se creó ningún link. Mira tus números y sus ids con `funnelchat numbers list`.',
        details: { device_id: deviceId },
      });
    }
    if (isConnected(device)) {
      ctx.out.result({ link: null, device, already_connected: true }, () => [
        `${deviceLabel(device)}, id ${deviceId}, ya está conectado: no hay nada que reconectar y no se creó ningún link.`,
        `Envía un mensaje: funnelchat send <teléfono> "Hola desde Funnelchat" --device ${deviceId}`,
      ]);
      return;
    }
    plan = reconnectPlan(device);
  } else {
    plan = QR_PLAN;
  }

  const body = await client.post(routes.connectLinkCreate, { body: plan.body });
  const data = isRecord(body) && isRecord(body.data) ? body.data : isRecord(body) ? body : {};
  if (typeof data.url !== 'string' || data.url === '') {
    throw new CliError('La API creó el link de conexión, pero no devolvió su URL.', {
      exitCode: ExitCode.API,
      code: 'connect_link_without_url',
      hint: 'Por favor, repórtalo. El link termina solo cuando vence.',
      details: { connect_link_id: data.id ?? null },
    });
  }
  const link: LinkInfo = { id: data.id ?? null, url: data.url, status: data.status ?? null, expires_at: data.expires_at ?? null };
  const instructions = plan.instructions(link);
  const result = plan.target ? { link, device: plan.target } : { link };

  if (!wait) {
    ctx.out.result(result, () => [...instructions, '', 'Cuando esté conectado, `funnelchat numbers list` lo muestra.']);
    return;
  }

  ctx.out.prompt(instructions);
  ctx.out.progress('\nEsperando a que el número se conecte… (Ctrl+C para detener)');
  const deadline = ctx.io.clock() + timeout * 1000;
  try {
    for (;;) {
      const left = deadline - ctx.io.clock();
      if (left <= 0) {
        throw new CliError(`Ningún número se conectó en ${timeout} s.`, {
          exitCode: ExitCode.TIMEOUT,
          code: 'connect_timeout',
          hint: plan.timeoutHint,
        });
      }
      await pause(ctx, Math.min(POLL_MS, left));
      const devices = await listDevices(ctx);
      let device: Record<string, unknown> | undefined;
      if (plan.target) {
        device = devices.find((d) => String(d.id) === String(plan.target?.id) && isConnected(d));
      } else {
        const connected = devices.filter((d) => isConnected(d) && !connectedBefore.has(String(d.id)));
        device = connected.find((d) => !known.has(String(d.id))) ?? connected[0];
      }
      if (device) {
        const found = device;
        const several = devices.filter(isConnected).length > 1;
        ctx.out.result({ link, device: found }, () => [
          `${plan.target ? 'Reconectado' : 'Conectado'}: ${deviceLabel(found)}, id ${String(found.id)}.`,
          `Envía un primer mensaje: funnelchat send <teléfono> "Hola desde Funnelchat"${several ? ` --device ${String(found.id)}` : ''}`,
        ]);
        return;
      }
    }
  } catch (error) {
    throw stillOpen(error, link);
  }
}

/** An interrupted or failed wait: the link may still be used, and how to see the result. */
function stillOpen(error: unknown, link: LinkInfo): CliError {
  const cliError = error instanceof InterruptedError ? new CliError('Se dejó de esperar al número (Ctrl+C).', { exitCode: ExitCode.INTERRUPTED, code: 'interrupted' }) : toCliError(error);
  const open = `${typeof link.expires_at === 'string' ? `El link se puede seguir usando hasta el ${link.expires_at}` : 'El link se puede seguir usando hasta que venza'}: cuando el número se conecte, \`funnelchat numbers list\` lo muestra.`;
  cliError.hint = [cliError.hint, open].filter(Boolean).join('\n');
  cliError.details.connect_link_id = link.id;
  return cliError;
}
