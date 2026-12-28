/**
 * `funnelchat api list` and `funnelchat api <function>`: every operation of the spec the CLI carries, from
 * the catalog `npm run generate` writes from spec/funnelchat.json (src/generated/operations.ts). Nothing here
 * is written for one operation: a function the spec adds is one `api` lists and calls, and one it drops is gone.
 *
 * The rules are the rest of the CLI's: the key as always; anything but a `GET` is a write, sent once and never
 * retried; an error carries its `X-Request-Id`; a listing pages with `--page`/`--cursor`, or `--all`.
 * What cannot be undone asks for confirmation first, unless `--yes`: what the spec marks with `x-fc-destructive:
 * true`; what sends a WhatsApp message ({@link SENDS_WHATSAPP}); and, as a safety net in case the spec misses one,
 * a `DELETE` it does not mark either way, a function named `.destroy…`, `.delete…` or `.cancel…`, and a body with
 * `all` set to true. Without a terminal and without `--yes` it is refused with exit code 2 and
 * `confirmation_required`: nothing is sent.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Command, Option } from 'commander';
import type { Context, Stdin } from '../context.js';
import { CliError, ExitCode, InterruptedError, isRecord, usageError } from '../errors.js';
import { categories, operations, OPERATIONS_SOURCE, type CategoryInfo, type OperationInfo, type ParamInfo } from '../generated/operations.js';
import { mergeNext } from '../http/client.js';
import { interpolatePath } from '../http/url.js';
import { readAll } from './account.js';
import { collect } from './common.js';

type Action = (ctx: Context, command: Command, ...args: unknown[]) => Promise<void> | void;
type Wrap = (fn: Action) => (...args: unknown[]) => Promise<void>;

/** A type as the catalog gives it: `integer`, `string|integer`, `array` of `items`, `any`. */
interface Typed {
  readonly type: string;
  readonly items?: string;
  readonly nullable?: true;
}

const API_HELP = `
Busca una función y después llámala:
  funnelchat api list                          todas las funciones, por grupo
  funnelchat api list difusiones               solo las que mencionan un texto (nombre, ruta, grupo, resumen)
  funnelchat api broadcast.index --help        lo que recibe una: sus opciones y los campos de su cuerpo
  funnelchat api broadcast.index --perPage 50 --all
  funnelchat api message.sendMessage --field device_id=dev_ABsza6Ialu1BCUyPFZ8WJvV --field phone=5491122334455 --field text="Hola"

Los parámetros de la ruta y de la query son opciones (--broadcast 12); el cuerpo JSON va como --field campo=valor
(se puede repetir) y/o --body @archivo.json. La respuesta se imprime en JSON. Una función que no es un GET es una
escritura: se envía una vez y nunca se reintenta. Una que no se puede deshacer pide confirmación; --yes la salta.`;

/** Adds `api`, `api list` and one hidden command per operation of the catalog. */
export function addApiCommands(program: Command, action: Wrap): Command {
  const api = program
    .command('api')
    .usage('list [texto...] | <función> [opciones]')
    .description(`Todas las funciones de la API de Funnelchat (${operations.length}, de la spec que trae esta CLI): lístalas y llama a cualquiera.`)
    .argument('[función]', 'La función que se llama, con el nombre que le da `funnelchat api list`.')
    .allowUnknownOption()
    .addHelpText('after', API_HELP)
    .action(action((ctx, command, name) => unknownFunction(ctx, command, name as string | undefined)));

  api
    .command('list')
    .argument('[texto...]', 'Solo las funciones que mencionan todas las palabras (en el nombre, el método, la ruta, el grupo o lo que hacen).')
    .description('Lista las funciones, por grupo, con su método, su ruta y lo que hacen.')
    .action(action((ctx, _command, words) => apiList(ctx, (words as string[] | undefined) ?? [])));

  for (const op of operations) addOperation(api, op, action);
  return api;
}

function addOperation(api: Command, op: OperationInfo, action: Wrap): void {
  const command = api.command(op.name, { hidden: true }).description([op.summary ?? op.name, op.purpose].filter(Boolean).join('\n\n'));
  const options = new Map<ParamInfo, Option>();
  for (const param of op.params) {
    const option = new Option(`--${param.option} <${placeholder(param)}>`, paramHelp(param));
    if (isArray(param)) option.argParser(collect);
    if (param.in === 'path') option.makeOptionMandatory();
    command.addOption(option);
    options.set(param, option);
  }
  if (op.body) {
    command.option('--field <campo=valor>', 'Un campo del cuerpo JSON (se puede repetir), con el tipo que dice la spec: 3 es un número, true un booleano, [..] o {..} JSON.', collect);
    command.option('--body <json>', 'El cuerpo JSON entero: en línea, @archivo.json, o @- para la entrada estándar. --field se le suma.');
  }
  if (op.pagination !== 'none') command.option('--all', 'Todas las páginas, desde la primera: los elementos de todas, en una sola lista JSON.');
  command.option('-y, --yes', 'No pide confirmación antes de lo que no se puede deshacer.');
  command.addHelpText('after', () => operationHelp(op));
  command.action(
    action((ctx, cmd) => {
      const opts = cmd.opts();
      const path: Record<string, string> = {};
      const query: Record<string, unknown> = {};
      for (const [param, option] of options) {
        const raw: unknown = opts[option.attributeName()];
        if (raw === undefined) continue;
        if (param.in === 'path') path[param.name] = String(raw);
        else query[param.name] = queryValue(param, raw as string | string[]);
      }
      return apiCall(ctx, op, {
        path,
        query,
        fields: (opts.field as string[] | undefined) ?? [],
        body: opts.body as string | undefined,
        all: opts.all === true,
        yes: opts.yes === true,
      });
    }),
  );
}

// --- api list ------------------------------------------------------------------------------------

const categoryById = new Map<string, CategoryInfo>(categories.map((c) => [c.id, c]));

/** The category of an operation, with its title and link (`x-fc-categorias`). */
function categoryOf(op: OperationInfo): CategoryInfo | null {
  return op.category === null ? null : (categoryById.get(op.category) ?? null);
}

export function apiList(ctx: Context, words: string[]): void {
  const terms = fold(words.join(' ')).split(/\s+/).filter(Boolean);
  const found = operations.filter((op) => {
    const haystack = fold([op.name, op.method, op.path, op.summary, op.purpose, op.category, categoryOf(op)?.title, op.group, op.tag].filter(Boolean).join(' '));
    return terms.every((term) => haystack.includes(term));
  });
  const data = {
    spec: OPERATIONS_SOURCE,
    filter: words.length ? words.join(' ') : null,
    count: found.length,
    categories: categories
      .map((c) => ({ ...c, count: found.filter((op) => op.category === c.id).length }))
      .filter((c) => c.count > 0),
    functions: found.map((op) => ({
      name: op.name,
      method: op.method,
      path: op.path,
      summary: op.summary,
      purpose: op.purpose,
      category: op.category,
      category_title: categoryOf(op)?.title ?? null,
      group: op.group,
      domain: op.domain,
      permission: op.permission,
      destructive: op.destructive,
      asks_confirmation: asksConfirmation(op),
      pagination: op.pagination,
    })),
  };
  ctx.out.result(data, () => {
    if (found.length === 0) return `Ninguna función menciona "${words.join(' ')}". \`funnelchat api list\` las muestra todas.`;
    const nameWidth = Math.max(...found.map((op) => op.name.length));
    const pathWidth = Math.max(...found.map((op) => op.path.length));
    const lines = [
      `${found.length} de ${operations.length} funciones${words.length ? ` mencionan "${words.join(' ')}"` : ''}. Lo que recibe una: \`funnelchat api <función> --help\`.`,
    ];
    let section: string | null | undefined;
    let group: string | null | undefined;
    for (const op of found) {
      if (op.category !== section) {
        const category = categoryOf(op);
        lines.push('', category ? `${category.title}${category.url ? ` · ${category.url}` : ''}` : 'Otras');
        section = op.category;
        group = undefined;
      }
      if (op.group !== group) {
        lines.push(`  ${op.group ?? 'Otras'}`);
        group = op.group;
      }
      const note = asksConfirmation(op) ? '  (pide confirmación)' : '';
      lines.push(`    ${op.name.padEnd(nameWidth)}  ${op.method.padEnd(6)}  ${op.path.padEnd(pathWidth)}  ${op.summary ?? ''}${note}`);
    }
    return lines;
  });
}

// --- api <function> ------------------------------------------------------------------------------

export interface CallInput {
  path: Record<string, string>;
  query: Record<string, unknown>;
  /** `--field key=value`, in order. */
  fields: string[];
  /** `--body`: inline JSON, `@file` or `@-`. */
  body: string | undefined;
  all: boolean;
  yes: boolean;
}

export async function apiCall(ctx: Context, op: OperationInfo, input: CallInput): Promise<void> {
  const body = op.body ? await requestBody(ctx, op, input) : undefined;
  if (input.all && (input.query.page !== undefined || input.query.cursor !== undefined)) {
    throw usageError('--all empieza desde la primera página: no va con --page ni con --cursor.');
  }
  const client = ctx.client();
  const reason = confirmationReason(op, body);
  if (reason !== null && !input.yes) {
    const bodyFromStdin = op.body !== null && input.body === '@-';
    await confirm(ctx, op, input.path, reason, bodyFromStdin);
  }

  if (!input.all) {
    const result = await client.request(op, { path: input.path, query: input.query, ...(body !== undefined ? { body } : {}) });
    if (result === null || result === undefined) ctx.out.note('Listo: la API respondió sin cuerpo.');
    else ctx.out.result(result, () => JSON.stringify(result, null, 2));
    return;
  }

  let query = { ...input.query };
  if (op.pageSize?.max && query[op.pageSize.param] === undefined) query[op.pageSize.param] = op.pageSize.max;
  const items: unknown[] = [];
  for (let pages = 1; ; pages++) {
    const page = await client.page(op, { path: input.path, query });
    items.push(...page.items);
    ctx.out.progress(`página ${pages}: ${items.length} elementos`);
    if (!page.next) break;
    query = mergeNext(query, page.next);
  }
  ctx.out.result(items, () => JSON.stringify(items, null, 2));
}

/** A function named as a deletion or a cancellation: `contact.destroy`, `messageTemplate.delete`, `broadcast.cancel`, `device.deleteMessageQueue`… */
const DELETES_BY_NAME = /\.(destroy|delete|cancel)([A-Z]|$)/;

/**
 * The functions that send a WhatsApp message to someone (a phone, a contact or a group), now or when scheduled:
 * it reaches them as soon as it goes out and cannot be taken back, although the spec marks them `x-fc-destructive:
 * false`; as `funnelchat send` does, and the MCP (`@funnelchat-hq/mcp`) since Funnelchat#2336. A name the spec no
 * longer has fails the tests (test/api.test.ts).
 */
export const SENDS_WHATSAPP: ReadonlySet<string> = new Set([
  'message.sendMessage',
  'conversation.sendMessage',
  'messageTemplate.send',
  'contactCard.store',
  'forwardMessage.store',
  'whatsappFormSend.store',
  'apiGroupAction.sendMessage',
  'scheduledMessage.store',
  'scheduledMessage.update',
]);

/** Why a call asks for confirmation, or `null` when it does not. */
type ConfirmationReason = 'destructive' | 'sends' | 'unmarked_delete' | 'by_name' | 'all';

/**
 * What asks before it is sent, and why: what the spec marks as not undoable (`x-fc-destructive: true`); what sends
 * a WhatsApp message ({@link SENDS_WHATSAPP}); and, as a safety net, a `DELETE` the spec does not mark either way, a
 * function named `.destroy…`, `.delete…` or `.cancel…` (even if the spec marks it `false`) and a body with `all`
 * set to true (it acts on every record that matches).
 */
export function confirmationReason(op: OperationInfo, body?: unknown): ConfirmationReason | null {
  if (op.destructive === true) return 'destructive';
  if (SENDS_WHATSAPP.has(op.name)) return 'sends';
  if (op.destructive === null && op.method === 'DELETE') return 'unmarked_delete';
  if (DELETES_BY_NAME.test(op.name)) return 'by_name';
  if (isRecord(body) && isTrue(body.all)) return 'all';
  return null;
}

/** Whether `funnelchat api list` says the function asks for confirmation (a body with `all` is only known at call time). */
export function asksConfirmation(op: OperationInfo): boolean {
  return confirmationReason(op) !== null;
}

function isTrue(value: unknown): boolean {
  return value === true || value === 1 || (typeof value === 'string' && /^(true|1)$/i.test(value.trim()));
}

const WHY: Record<ConfirmationReason, string> = {
  destructive: 'no se puede deshacer',
  sends: 'envía un mensaje de WhatsApp, que no se puede deshacer una vez que sale',
  unmarked_delete: 'borra, y la spec no dice que se pueda deshacer',
  by_name: 'borra o cancela, y puede que no se pueda deshacer',
  all: 'actúa sobre todos los registros que coinciden (all=true), y puede que no se pueda deshacer',
};

async function confirm(
  ctx: Context,
  op: OperationInfo,
  path: Record<string, string>,
  reason: ConfirmationReason,
  bodyFromStdin: boolean,
): Promise<void> {
  const target = `${op.method} ${interpolatePath(op.path, path)}`;
  const why = WHY[reason];
  if (bodyFromStdin || !ctx.io.stdin.isTTY) {
    const unavailable = bodyFromStdin ? '--body @- ya consumió la entrada estándar' : 'no hay terminal para darla';
    throw new CliError(`${op.name} (${target}) ${why}: necesita una confirmación, y ${unavailable}.`, {
      exitCode: ExitCode.USAGE,
      code: 'confirmation_required',
      hint: bodyFromStdin
        ? 'No se envió nada. Usa --body @archivo.json para confirmar en la terminal, o agrega --yes si estás seguro.'
        : `No se envió nada. Si estás seguro, vuelve a ejecutarlo con --yes (${target}).`,
      details: { function: op.name, route: target },
    });
  }
  // The summary is the spec's: alone on its line, before the CLI's question.
  const answer = await promptLine(ctx.io.stdin, ctx.io.stderr, `${op.summary ? `${op.summary}\n` : ''}${op.name}: ${target}\n${capitalize(why)}. Escribe "sí" para continuar: `, ctx.io.signal);
  if (!isYes(answer)) throw new CliError('No se confirmó: no se envió nada.', { exitCode: ExitCode.USAGE, code: 'not_confirmed' });
}

/**
 * Whether what was typed at a confirmation says yes: «sí» (also «si» and «s», without the accent) or, as before
 * 0.9.0, «yes» and «y». Nothing else, and never an empty answer.
 */
export function isYes(answer: string): boolean {
  return ['sí', 'si', 's', 'yes', 'y'].includes(answer.normalize('NFC').trim().toLowerCase());
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Reads one line from the terminal (it shows what is typed). Ctrl+C ends it with an {@link InterruptedError}. */
export function promptLine(stdin: Stdin, stderr: { write(chunk: string): unknown }, question: string, signal?: AbortSignal): Promise<string> {
  stderr.write(question);
  return new Promise((resolve, reject) => {
    let value = '';
    const onAbort = () => finish(new InterruptedError());
    const finish = (error?: Error) => {
      signal?.removeEventListener('abort', onAbort);
      stdin.pause();
      stdin.removeAllListeners('data');
      stdin.removeAllListeners('end');
      if (error) reject(error);
      else resolve(value);
    };
    if (signal?.aborted) return finish(new InterruptedError());
    signal?.addEventListener('abort', onAbort, { once: true });
    stdin.setEncoding?.('utf8');
    stdin.on('data', (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === '\n' || ch === '\r') return finish();
        if (ch === '\u0003') return finish(new InterruptedError());
        value += ch;
      }
    });
    stdin.on('end', () => finish());
    stdin.resume();
  });
}

// --- the body ------------------------------------------------------------------------------------

async function requestBody(ctx: Context, op: OperationInfo, input: CallInput): Promise<unknown> {
  const spec = op.body!;
  let body: unknown = input.body === undefined ? undefined : parseJson(await bodySource(ctx, input.body), '--body');
  if (input.fields.length) {
    if (spec.type === 'array') throw usageError(`El cuerpo de ${op.name} es una lista JSON: pásalo entero con --body.`);
    if (body !== undefined && !isRecord(body)) throw usageError('--field se suma a un objeto JSON, y el --body que se pasó no lo es.');
    const out: Record<string, unknown> = isRecord(body) ? { ...body } : {};
    const accumulated = new Set<string>();
    for (const raw of input.fields) {
      const at = raw.indexOf('=');
      if (at <= 0) throw usageError(`--field recibe campo=valor: ${raw}`);
      const key = raw.slice(0, at);
      const value = raw.slice(at + 1);
      const field = spec.fields.find((f) => f.name === key);
      if (!field && spec.fields.length) {
        throw usageError(`El cuerpo de ${op.name} no tiene el campo "${key}".`, `Sus campos: ${spec.fields.map((f) => f.name).join(', ')}.`);
      }
      const typed: Typed = field ?? { type: 'any' };
      if (typed.type === 'array' && !value.trimStart().startsWith('[') && value !== 'null') {
        // `--field ids=1 --field ids=2` is `[1, 2]`.
        const before = accumulated.has(key) && Array.isArray(out[key]) ? (out[key] as unknown[]) : [];
        out[key] = [...before, typedValue({ type: typed.items ?? 'any' }, value, key)];
        accumulated.add(key);
      } else {
        out[key] = typedValue(typed, value, key);
      }
    }
    body = out;
  }
  // A body the spec requires goes out even when empty, so the API says which fields are missing.
  if (body === undefined && spec.required) body = spec.type === 'array' ? [] : {};
  return body;
}

async function bodySource(ctx: Context, value: string): Promise<string> {
  if (value === '@-') return readAll(ctx.io.stdin);
  if (!value.startsWith('@')) return value;
  const file = resolve(ctx.io.cwd, value.slice(1));
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    throw usageError(`No se pudo leer el cuerpo de ${value.slice(1)}: ${readProblem(error)}.`);
  }
}

/** Why a file could not be read, in words (Node says it in English): `ENOENT` is «no existe»… */
function readProblem(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') return 'no existe';
  if (code === 'EACCES' || code === 'EPERM') return 'no hay permiso para leerlo';
  if (code === 'EISDIR') return 'es una carpeta';
  return code ?? 'error al leerlo';
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    // Node explains it in English: only where it broke is kept.
    const position = error instanceof Error ? /position (\d+)/.exec(error.message)?.[1] : undefined;
    throw usageError(`${label} no es un JSON válido${position !== undefined ? ` (falla en la posición ${position})` : ''}.`);
  }
}

/** A `--field` value with the type the spec gives the field: `3` is a number only where it says integer or number. */
function typedValue(typed: Typed, value: string, key: string): unknown {
  const types = typed.type.split('|');
  if (value === 'null' && (typed.nullable || typed.type === 'any')) return null;
  if (typed.type === 'any') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  if (types.includes('array') || types.includes('object')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed) ? types.includes('array') : isRecord(parsed) && types.includes('object')) return parsed;
    } catch {
      // not JSON: another of its types may take it
    }
  }
  if ((types.includes('integer') || types.includes('number')) && /^-?\d+(\.\d+)?$/.test(value)) {
    const n = Number(value);
    if (types.includes('number') || Number.isInteger(n)) return n;
  }
  if (types.includes('boolean') && /^(true|false|1|0)$/i.test(value)) return /^(true|1)$/i.test(value);
  if (types.includes('string')) return value;
  throw usageError(`--field ${key} recibe ${typeText(typed)}: ${value}`);
}

// --- parameters ----------------------------------------------------------------------------------

function isArray(param: ParamInfo): boolean {
  return param.type === 'array' || param.name.endsWith('[]');
}

/** A query value: `true`/`false` become booleans where the spec says boolean (the query sends them as 1/0). */
function queryValue(param: ParamInfo, raw: string | string[]): unknown {
  const one = (value: string, typed: Typed): unknown => {
    if (typed.type === 'boolean') {
      if (!/^(true|false|1|0)$/i.test(value)) throw usageError(`--${param.option} recibe true o false: ${value}`);
      return /^(true|1)$/i.test(value);
    }
    return value;
  };
  if (Array.isArray(raw)) return raw.map((value) => one(value, { type: param.items ?? 'any' }));
  return one(raw, param);
}

/** The spec's types in words: `integer` is «entero»… A type the CLI does not know stays as the spec names it. */
const TYPE_WORDS: Record<string, string> = {
  integer: 'entero',
  number: 'número',
  boolean: 'booleano',
  string: 'texto',
  array: 'lista',
  object: 'objeto',
  any: 'cualquier valor',
  null: 'null',
};

function typeWord(type: string): string {
  return TYPE_WORDS[type] ?? type;
}

/** The items of a list: «una lista de enteros». */
const ITEM_WORDS: Record<string, string> = {
  integer: 'enteros',
  number: 'números',
  boolean: 'booleanos',
  string: 'textos',
  array: 'listas',
  object: 'objetos',
  any: 'cualquier tipo',
};

/** `<entero>`, `<texto>`…: what an option or a field takes, in one word. */
function placeholder(typed: Typed & { readonly name: string }): string {
  const type = typed.type === 'array' || typed.name.endsWith('[]') ? (typed.items ?? 'value') : typed.type;
  return ['integer', 'number', 'boolean', 'string'].includes(type) ? typeWord(type) : 'valor';
}

function typeText(typed: Typed): string {
  const base = typed.type === 'array' ? `una lista de ${ITEM_WORDS[typed.items ?? 'any'] ?? typed.items}` : typed.type.split('|').map(typeWord).join(' o ');
  return typed.nullable ? `${base} o null` : base;
}

function paramHelp(param: ParamInfo): string {
  const parts = [`${param.in === 'path' ? 'En la ruta' : 'En la query'}, ${typeText(param)}`];
  if (param.required) parts.push('obligatorio');
  if (isArray(param)) parts.push('repítelo para varios');
  if (param.enum?.length) parts.push(`uno de: ${param.enum.join(', ')}`);
  // The description is the spec's: on a line of its own, not inside the CLI's.
  return `${parts.join('; ')}.${param.description ? `\n${param.description}` : ''}`;
}

/** What `funnelchat api <function> --help` says after the options. */
function operationHelp(op: OperationInfo): string {
  const lines = ['', `${op.method} ${op.path}`];
  const place = [categoryOf(op)?.title, op.group].filter(Boolean).join(' › ');
  if (place) lines.push('Grupo:', `  ${place}`);
  if (op.permission) lines.push(`Permiso: ${op.permission}${op.domain ? ` (lo atiende ${op.domain})` : ''}`);
  if (op.method !== 'GET') lines.push('Una escritura: se envía una vez y nunca se reintenta sola.');
  const reason = confirmationReason(op);
  if (reason !== null) {
    lines.push(`${capitalize(WHY[reason])}: pide confirmación antes, y sin terminal necesita --yes.`);
  } else if (op.body?.fields.some((f) => f.name === 'all')) {
    lines.push('Con all=true actúa sobre todos los registros que coinciden: pide confirmación antes, y sin terminal necesita --yes.');
  }
  if (op.pagination !== 'none') {
    const one = op.pagination === 'page' ? '--page <n>' : '--cursor <next_cursor>';
    const size = op.pageSize?.max ? ` (pide ${op.pageSize.max} por página)` : '';
    lines.push(`Pagina${op.pagination === 'cursor' ? ' por cursor' : ''}: ${one} para una página, --all para todas${size}.`);
  }
  if (op.body) {
    const body = op.body;
    lines.push('', `Cuerpo (${body.type === 'array' ? 'lista JSON' : 'JSON'}${body.required ? ', obligatorio' : ''}): ${body.type === 'array' ? 'pásalo con --body.' : 'cada campo con --field campo=valor, o todo junto con --body @archivo.json.'}`);
    if (body.fields.length) {
      const width = Math.max(...body.fields.map((f) => f.name.length));
      for (const field of body.fields) {
        const parts = [typeText(field), ...(field.required ? ['obligatorio'] : []), ...(field.enum?.length ? [`uno de: ${field.enum.join(', ')}`] : [])];
        lines.push(`  ${field.name.padEnd(width)}  ${parts.join('; ')}`);
        if (field.description) lines.push(`  ${' '.repeat(width)}  ${field.description}`);
      }
    }
  }
  const example = [
    `funnelchat api ${op.name}`,
    ...op.params.filter((p) => p.required).map((p) => `--${p.option} <${placeholder(p)}>`),
    ...(op.body?.type === 'array' ? ['--body @cuerpo.json'] : (op.body?.fields ?? []).filter((f) => f.required).map((f) => `--field ${f.name}=<${placeholder(f)}>`)),
  ];
  lines.push('', 'Ejemplo:', `  ${example.join(' ')}`);
  return lines.join('\n');
}

// --- an unknown function -------------------------------------------------------------------------

function unknownFunction(_ctx: Context, command: Command, name: string | undefined): void {
  if (name === undefined) {
    command.outputHelp();
    return;
  }
  const near = similar(name);
  throw usageError(
    `No existe la función "${name}" en la spec que trae esta CLI.`,
    `${near.length ? `¿Quisiste decir ${near.join(', ')}? ` : ''}Búscala con \`funnelchat api list <texto>\`.`,
  );
}

/** Up to three names close to `name`: the same but for case, a few letters away, or containing it. */
function similar(name: string): string[] {
  const wanted = name.toLowerCase();
  const scored = operations
    .map((op) => {
      const candidate = op.name.toLowerCase();
      const distance = candidate === wanted ? 0 : candidate.includes(wanted) ? 1 : editDistance(candidate, wanted);
      return { name: op.name, distance };
    })
    .filter((c) => c.distance <= Math.max(2, Math.floor(wanted.length / 4)))
    .sort((a, b) => a.distance - b.distance);
  return scored.slice(0, 3).map((c) => c.name);
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** Lower case and without accents, so `difusion` finds «difusión». */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}
