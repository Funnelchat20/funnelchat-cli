/**
 * `funnelchat contacts export`: every contact of the account, with its tags and custom fields, in CSV
 * or JSONL.
 *
 * Routes (all conversations, no daily cap): `GET /api/v1/contacts` (page numbers, ordered by id
 * ascending so a resume never repeats a row), and, per contact, `GET /api/v1/contacts/{contact}/tags`
 * and `GET /api/v1/contacts/{contact}/custom-fields`: the listing brings neither (conversations
 * origin/main @ 3b0326e4f, ContactController::index only eager-loads whatsappIdentity and leadScore).
 * For CSV, `GET /api/v1/custom-fields` gives one column per custom field of the account.
 */
import { ApiError, InterruptedError, isRecord, usageError } from '../errors.js';
import { routes, type RouteInfo } from '../generated/routes.js';
import type { ApiClient } from '../http/client.js';
import { mergeNext } from '../http/client.js';
import { totalOf, type PageQuery } from '../http/pagination.js';
import type { Context } from '../context.js';
import { parseContactBound, timestampForName } from '../dates.js';
import { CSV_BOM, csvRow } from '../export/csv.js';
import { type FileEntry, PartFile, type PartPosition } from '../export/files.js';
import { baseManifest, type BaseState, ExportSession, type Manifest, quote } from '../export/session.js';
import { VERSION } from '../version.js';
import { idList } from './common.js';
import { countOf, finishExport, formatCount, withResumeHint } from './export-common.js';

export interface ContactsExportFlags {
  outputDir?: string;
  format?: string;
  tag?: string[];
  tagMode?: string;
  createdFrom?: string;
  createdTo?: string;
  onlyWithPhone?: boolean;
  tags?: boolean;
  customFields?: boolean;
  resume?: boolean;
}

interface ContactsOptions extends Record<string, unknown> {
  format: 'csv' | 'jsonl';
  tag_ids: string[];
  tag_mode: 'any' | 'all' | 'exclude' | null;
  created_from: string | null;
  created_to: string | null;
  only_with_phone: boolean;
  with_tags: boolean;
  with_custom_fields: boolean;
}

interface ContactsState extends BaseState {
  kind: 'contacts';
  options: ContactsOptions;
  /** CSV columns of custom fields; `null` until listed. */
  columns: { id: string; name: string }[] | null;
  /** Query of the next page; `null` before the first one. */
  next: PageQuery | null;
  done: boolean;
  file: PartPosition;
  header_written: boolean;
  api_total_at_start: number | null;
  vanished: number;
  observed: { first_created_at: string | null; last_created_at: string | null };
}

/** Flag name (commander) -> option name in the state. */
const OPTION_NAMES: Record<string, string> = {
  format: 'format',
  tag: 'tag_ids',
  tagMode: 'tag_mode',
  createdFrom: 'created_from',
  createdTo: 'created_to',
  onlyWithPhone: 'only_with_phone',
  tags: 'with_tags',
  customFields: 'with_custom_fields',
};
export const CONTACTS_FLAG_NAMES = Object.keys(OPTION_NAMES);

const BASE_COLUMNS = [
  'id',
  'name',
  'phone',
  'email',
  'whatsapp_id',
  'whatsapp_username',
  'country_code',
  'status',
  'created_at',
  'device_id',
  'adviser_id',
  'active_conversation',
  'unread_messages',
  'favorite',
  'lead_score',
  'lead_score_category',
] as const;

const PER_PAGE = 100;

function normalize(flags: ContactsExportFlags): ContactsOptions {
  const format = (flags.format ?? 'csv').toLowerCase();
  if (format !== 'csv' && format !== 'jsonl') throw usageError(`--format debe ser csv o jsonl: ${flags.format}`);
  const tagMode = flags.tagMode?.toLowerCase() ?? null;
  if (tagMode !== null && !['any', 'all', 'exclude'].includes(tagMode)) throw usageError(`--tag-mode debe ser any, all o exclude: ${flags.tagMode}`);
  const tagIds = idList(flags.tag, '--tag', 'tag');
  if (tagMode !== null && tagIds.length === 0) throw usageError('--tag-mode necesita al menos un --tag.');
  if (Boolean(flags.createdFrom) !== Boolean(flags.createdTo)) {
    throw usageError('--created-from y --created-to van juntas: la API necesita las dos.', 'Para «desde una fecha hasta hoy», pon la fecha de hoy en --created-to.');
  }
  return {
    format,
    tag_ids: tagIds,
    tag_mode: tagMode as ContactsOptions['tag_mode'],
    created_from: flags.createdFrom ? parseContactBound(flags.createdFrom, '--created-from') : null,
    created_to: flags.createdTo ? parseContactBound(flags.createdTo, '--created-to') : null,
    only_with_phone: flags.onlyWithPhone === true,
    with_tags: flags.tags !== false,
    with_custom_fields: flags.customFields !== false,
  };
}

function listQuery(options: ContactsOptions): Record<string, unknown> {
  return {
    perPage: PER_PAGE,
    orderBy: 'id',
    orderByMethod: 'asc',
    ...(options.tag_ids.length ? { 'tag_ids[]': options.tag_ids } : {}),
    ...(options.tag_mode ? { tag_mode: options.tag_mode } : {}),
    ...(options.created_from ? { created_from: options.created_from, created_to: options.created_to } : {}),
    ...(options.only_with_phone ? { only_with_phone: true } : {}),
  };
}

export async function contactsExport(ctx: Context, flags: ContactsExportFlags, explicitFlags: Set<string>): Promise<void> {
  const resume = flags.resume === true;
  if (resume && !flags.outputDir) throw usageError('--resume necesita el --output-dir de la exportación que se interrumpió.');
  const options = normalize(flags);
  const { baseUrl } = ctx.credentials();
  const client = ctx.client();
  const dir = flags.outputDir ?? `funnelchat-contacts-export-${timestampForName(ctx.io.clock())}`;

  const opened = ExportSession.open<ContactsState>({
    dir,
    cwd: ctx.io.cwd,
    kind: 'contacts',
    resume,
    baseUrl,
    options,
    explicit: new Set([...explicitFlags].map((flag) => OPTION_NAMES[flag]).filter((name): name is string => Boolean(name))),
    initial: () => ({
      state_version: 1,
      kind: 'contacts',
      cli_version: VERSION,
      base_url: baseUrl,
      options,
      started_at: new Date(ctx.io.clock()).toISOString(),
      runs: 1,
      api_calls: 0,
      columns: null,
      next: null,
      done: false,
      file: { offset: 0, rows: 0 },
      header_written: false,
      api_total_at_start: null,
      vanished: 0,
      observed: { first_created_at: null, last_created_at: null },
    }),
  });
  if ('alreadyComplete' in opened) {
    ctx.out.result({ status: 'already_complete', manifest: opened.alreadyComplete }, () => `La exportación ya estaba completa: ${opened.alreadyComplete}`);
    return;
  }

  const session = opened.session;
  const state = session.state;
  const o = state.options;
  const callsBefore = state.api_calls;
  const countCalls = () => {
    state.api_calls = callsBefore + client.requests;
  };
  const resumeCommand = `funnelchat contacts export --output-dir ${quote(dir)} --resume`;
  const fileName = o.format === 'csv' ? 'contacts.csv' : 'contacts.jsonl';
  let file: PartFile | null = null;

  try {
    ctx.out.progress(resume ? `Reanudando la exportación de contactos en ${session.dir}` : `Exportando contactos a ${session.dir}`);

    if (o.format === 'csv' && o.with_custom_fields && state.columns === null) {
      const columns: { id: string; name: string }[] = [];
      for await (const field of client.all<Record<string, unknown>>(routes.customFieldsList, { query: { perPage: PER_PAGE, orderBy: 'created_at', orderByMethod: 'asc' } })) {
        if (typeof field.id === 'string') columns.push({ id: field.id, name: typeof field.name === 'string' ? field.name : String(field.id) });
      }
      state.columns = columns;
      countCalls();
      session.save();
    }

    const opened = state.file.offset === 0 && !state.header_written ? PartFile.create(session.path(fileName)) : PartFile.resume(session.path(fileName), state.file);
    let entry: FileEntry;
    if (opened instanceof PartFile) {
      file = opened;
      if (o.format === 'csv' && !state.header_written) {
        file.append(CSV_BOM + csvRow(csvHeader(o, state.columns ?? [])), 0);
        file.sync();
        state.header_written = true;
        state.file = file.position;
        session.save();
      }
      const baseQuery = listQuery(o);
      while (!state.done) {
        if (ctx.io.signal?.aborted) throw new InterruptedError();
        const query = mergeNext(baseQuery, state.next ?? { page: 1 });
        const page = await client.page<Record<string, unknown>>(routes.contactsList, { query });
        if (state.api_total_at_start === null) state.api_total_at_start = totalOf(page.body);

        let text = '';
        let rows = 0;
        for (const contact of page.items) {
          // The page and the file position are saved together, so a resume never repeats a row: ids are opaque, there is no order to compare.
          const id = String(contact.id);
          const enriched = await enrich(client, contact, id, o);
          if (enriched === null) {
            state.vanished++;
          } else {
            text += o.format === 'csv' ? csvRow(csvValues(enriched, o, state.columns ?? [])) : `${JSON.stringify(enriched)}\n`;
            rows++;
            observe(state, contact.created_at);
          }
        }
        file.append(text, rows);
        file.sync();
        state.file = file.position;
        state.next = page.next;
        state.done = page.next === null;
        countCalls();
        session.save();
        ctx.out.progress(`  contactos: ${formatCount(state.file.rows)}${state.api_total_at_start !== null ? ` de ${formatCount(state.api_total_at_start)}` : ''}`);
      }
      entry = file.finalize();
      file = null;
    } else {
      entry = opened;
    }

    const manifest: Manifest = {
      ...baseManifest(state, usedRoutes(o), new Date(ctx.io.clock()).toISOString()),
      range: {
        created_from: o.created_from,
        created_to: o.created_to,
        observed_first_created_at: state.observed.first_created_at,
        observed_last_created_at: state.observed.last_created_at,
      },
      counts: {
        contacts: entry.rows,
        ...(state.api_total_at_start !== null ? { api_total_at_start: state.api_total_at_start } : {}),
        vanished_during_export: state.vanished,
      },
      files: [entry],
      notes: [
        'Contactos en el orden del listado (orderBy id, ascendente), como los pagina GET /api/v1/contacts (por número de página).',
        'Si se borran contactos durante la exportación, paginar por número de página puede saltarse algunos: compara counts.contacts con counts.api_total_at_start.',
        ...(o.with_tags ? ['Etiquetas: GET /api/v1/contacts/{contact}/tags, una solicitud por contacto (el listado no las incluye).'] : []),
        ...(o.with_custom_fields
          ? ['Campos personalizados: GET /api/v1/contacts/{contact}/custom-fields, una solicitud por contacto (el listado no los incluye).']
          : []),
        ...(o.format === 'csv'
          ? ["CSV con BOM UTF-8 y fin de línea CRLF. A una celda que empieza con =, +, - o @ (y no es un número) se le antepone un ' para que la planilla no la ejecute como fórmula."]
          : []),
      ],
    };
    finishExport(ctx, session, manifest, `${countOf(entry.rows, 'contacto')} en ${session.path(entry.path)}`);
  } catch (error) {
    throw withResumeHint(error, resumeCommand);
  } finally {
    file?.close();
    session.release();
  }
}

/** The contact with its tags and custom fields; `null` when it was deleted after being listed. */
async function enrich(client: ApiClient, contact: Record<string, unknown>, id: string, o: ContactsOptions): Promise<Record<string, unknown> | null> {
  try {
    const tags = o.with_tags ? await all(client, routes.contactTags, id) : undefined;
    const customFields = o.with_custom_fields ? await all(client, routes.contactCustomFields, id) : undefined;
    return { ...contact, ...(tags ? { tags } : {}), ...(customFields ? { custom_fields: customFields } : {}) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.apiCode !== 'route_not_found') return null;
    throw error;
  }
}

async function all(client: ApiClient, route: RouteInfo, contact: string): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  for await (const item of client.all<Record<string, unknown>>(route, { path: { contact }, query: { perPage: PER_PAGE } })) items.push(item);
  return items;
}

function observe(state: ContactsState, createdAt: unknown): void {
  if (typeof createdAt !== 'string' || createdAt === '') return;
  const o = state.observed;
  if (o.first_created_at === null || createdAt < o.first_created_at) o.first_created_at = createdAt;
  if (o.last_created_at === null || createdAt > o.last_created_at) o.last_created_at = createdAt;
}

function csvHeader(o: ContactsOptions, columns: { id: string; name: string }[]): string[] {
  return [...BASE_COLUMNS, ...(o.with_tags ? ['tags', 'tag_ids'] : []), ...columns.map((c) => `custom_field:${c.name}`)];
}

function csvValues(contact: Record<string, unknown>, o: ContactsOptions, columns: { id: string; name: string }[]): unknown[] {
  const leadScore = isRecord(contact.lead_score) ? contact.lead_score : undefined;
  const base = BASE_COLUMNS.map((column) => {
    if (column === 'lead_score') return leadScore?.score;
    if (column === 'lead_score_category') return leadScore?.category;
    return contact[column];
  });
  const tags = Array.isArray(contact.tags) ? (contact.tags as Record<string, unknown>[]) : [];
  const tagCells = o.with_tags ? [tags.map((t) => t.name).join('; '), tags.map((t) => t.id).join(';')] : [];
  const fields = Array.isArray(contact.custom_fields) ? (contact.custom_fields as Record<string, unknown>[]) : [];
  const fieldCells = columns.map((column) => {
    const field = fields.find((f) => f.id === column.id) ?? fields.find((f) => f.name === column.name);
    return field?.value;
  });
  return [...base, ...tagCells, ...fieldCells];
}

function usedRoutes(o: ContactsOptions): RouteInfo[] {
  return [
    routes.contactsList,
    ...(o.with_tags ? [routes.contactTags] : []),
    ...(o.with_custom_fields ? [routes.contactCustomFields] : []),
    ...(o.with_custom_fields && o.format === 'csv' ? [routes.customFieldsList] : []),
  ];
}
