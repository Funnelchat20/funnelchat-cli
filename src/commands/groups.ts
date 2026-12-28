/**
 * `groups` and `groups follow` (communities: these calls count toward its daily cap of 10,000 per key).
 *
 * - `GET /api/v1/devices/{device}/groups` (communities:read): the number's groups as WhatsApp has them,
 *   also the ones not in the account yet; read live and reused for one minute per number. Pages of
 *   `pageSize` (at most 100 with a key). A group already in the account brings `device_id`.
 * - `POST /api/v1/groups/{group}/import` with `{device_id}` (communities:operate): follows the group as
 *   importing it in the panel does; from then on its joins and leaves arrive as webhook events. `201`
 *   when this call imported it, `200` when it was already in the account; `is_admin` either way. Only
 *   numbers connected by QR (`422 provider_unsupported`), 5 groups per number per minute (`429
 *   import_rate_limited`). Sent once: a write is never retried.
 *
 * Without `--device`, the only number of the account connected by QR.
 */
import { isRecord, usageError } from '../errors.js';
import { routes } from '../generated/routes.js';
import type { Context } from '../context.js';
import { table } from '../output.js';
import { deviceLabel, pickDevice } from './numbers.js';

export interface GroupsFlags {
  device?: string;
}

const PAGE_SIZE = 100;

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : null);

export async function groupsList(ctx: Context, flags: GroupsFlags): Promise<void> {
  const picked = await pickDevice(ctx, flags.device, { qrOnly: true, retry: (id) => `funnelchat groups list --device ${id}` });
  const groups: Record<string, unknown>[] = [];
  for await (const group of ctx.client().all<Record<string, unknown>>(routes.deviceGroups, { path: { device: picked.id }, query: { pageSize: PAGE_SIZE } })) {
    groups.push(group);
  }
  const label = picked.device ? deviceLabel(picked.device) : null;
  const device = flags.device !== undefined ? ` --device ${picked.id}` : '';
  ctx.out.result({ device_id: picked.id, groups }, () =>
    groups.length === 0
      ? `${label ?? `El número ${picked.id}`} no está en ningún grupo de WhatsApp (la lista se reutiliza hasta por un minuto: un grupo recién creado puede tardar eso en aparecer).`
      : [
          ...table(
            ['uid', 'nombre', 'seguido'],
            groups.map((g) => [text(g.uid), text(g.name), text(g.device_id) ? 'sí' : 'no']),
          ),
          '',
          `Grupos ${label ? `de ${label}` : `del número ${picked.id}`}, como los tiene WhatsApp (se reutilizan hasta por un minuto). Sigue uno con: funnelchat groups follow <uid>${device}`,
        ],
  );
}

export async function groupsFollow(ctx: Context, group: string, flags: GroupsFlags): Promise<void> {
  const uid = group.trim();
  if (uid === '') throw usageError('El grupo necesita su uid, como lo muestra `funnelchat groups`.');
  const picked = await pickDevice(ctx, flags.device, { qrOnly: true, retry: (id) => `funnelchat groups follow ${uid} --device ${id}` });
  const body = await ctx.client().post(routes.groupImport, { path: { group: uid }, body: { device_id: picked.id } });
  const data = isRecord(body) && isRecord(body.data) ? body.data : isRecord(body) ? body : {};
  const name = text(data.name) ? `"${text(data.name)}" (${text(data.uid) ?? uid})` : (text(data.uid) ?? uid);
  if (data.is_admin === false) ctx.out.warn('el número no es administrador de este grupo: no puede enviarle mensajes ni gestionarlo.');
  ctx.out.result({ device_id: picked.id, group: data }, () => [
    data.imported === false ? `Ya sigues ${name}: estaba en tu cuenta.` : `Ahora sigues ${name}.`,
    'Quién entra y quién sale llega como los eventos de webhook group_participant.joined y group_participant.left.',
  ]);
}
