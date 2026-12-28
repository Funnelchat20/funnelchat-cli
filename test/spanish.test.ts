/**
 * The CLI speaks Spanish (Funnelchat#6243): this walks the help of every command and of every function of
 * `funnelchat api`, the errors the commands and commander can give, the human results and the notes of a manifest,
 * and fails if a text of the CLI's own is left in English.
 *
 * What is not the CLI's is taken out before looking: the spec's texts (summaries, purposes, descriptions, groups),
 * the API's quoted `message`, code spans, flags, placeholders, URLs, paths and identifiers (`message.status_changed`,
 * `conversations:read`). What is left is looked at word by word against common English words that Spanish does not
 * have.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KNOWN_API_ERRORS } from '../src/errors.js';
import { categories, operations } from '../src/generated/operations.js';
import { cli, fakeFetch, FakeAccount, type FakeReply, oid, tempDir } from './helpers.js';

const ENGLISH = new Set(
  `the and with for you your are not this that these from which when its it be been an of to by or on in at if will can cannot
  was were there what how only every each does than may must before after until without also into
  usage options commands arguments argument option command unknown missing required invalid expected got mean did
  shows lists saves deletes sends creates prints waits exports reads nothing something done again try please report check
  wait key account number message contact found file folder yes`.split(/\s+/).filter(Boolean),
);

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/** The spec's own texts: they are the portal's, not the CLI's. */
const SPEC_TEXTS = [
  ...operations.flatMap((op) => [
    op.summary,
    op.purpose,
    op.group,
    op.tag,
    ...op.params.map((p) => p.description),
    ...(op.body?.fields ?? []).map((f) => f.description),
  ]),
  ...categories.map((c) => c.title),
]
  .filter((text): text is string => typeof text === 'string' && text.trim() !== '')
  .map(collapse)
  .sort((a, b) => b.length - a.length);

/** Names the spec gives parameters, fields and values: `name`, `phone`, `all`, `asc`… */
const SPEC_NAMES = new Set(
  operations
    .flatMap((op) => [...op.params.flatMap((p) => [p.name, p.option, ...(p.enum ?? [])]), ...(op.body?.fields ?? []).flatMap((f) => [f.name, ...(f.enum ?? [])])])
    .flatMap((name) => String(name).toLowerCase().split(/[^\p{L}]+/u)),
);

/**
 * The English words left in `text` once what is not the CLI's own is taken out. With `specNames` (the help of a
 * function of `funnelchat api`), the names the spec gives its parameters and fields are not looked at either.
 */
function englishWords(text: string, specNames = false): string[] {
  // The help wraps long lines: the spec's texts are found with their spaces collapsed.
  let own = collapse(text);
  for (const spec of SPEC_TEXTS) own = own.split(spec).join(' ');
  own = own
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/"[^"\n]*"/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>\n]*>|\[[^\]\n]*\]/g, ' ')
    .replace(/(?<![\p{L}\w-])--?\w[\w-]*/gu, ' ')
    .replace(/\b[A-Z][a-z]*(-[A-Z][a-z]*)+\b/g, ' ')
    .replace(/\S*\w[/._:|=@]\w\S*/g, ' ');
  const words = own.toLowerCase().match(/\p{L}+/gu) ?? [];
  return [...new Set(words.filter((word) => ENGLISH.has(word) && !(specNames && SPEC_NAMES.has(word))))];
}

interface Seen {
  what: string;
  text: string;
}

async function run(what: string, args: string[], options: { fetch?: typeof fetch; stdin?: string; tty?: boolean; env?: Record<string, string | undefined>; cwd?: string } = {}): Promise<Seen> {
  const { fetch } = fakeFetch(() => ({ status: 500, body: { message: 'Error interno.' } }));
  const result = await cli(args, { fetch: options.fetch ?? fetch, cwd: options.cwd ?? tempDir(), ...options });
  return { what, text: `${result.stdout}\n${result.stderr}` };
}

/** The names under «Comandos:» of a help. */
function subcommands(help: string): string[] {
  const section = help.split(/^Comandos:$/m)[1]?.split(/\n\s*\n/)[0] ?? '';
  return [...section.matchAll(/^ {2}(\S+)/gm)].map((match) => match[1] as string).filter((name) => name !== 'help');
}

function check(seen: Seen[]): void {
  const found = seen.map((s) => ({ what: s.what, words: englishWords(s.text, s.what.startsWith('api ')) })).filter((s) => s.words.length > 0);
  expect(found, found.map((f) => `${f.what}: ${f.words.join(', ')}`).join('\n')).toEqual([]);
}

const answering = (reply: FakeReply) => fakeFetch(() => reply).fetch;

describe('the CLI speaks Spanish (Funnelchat#6243)', () => {
  it('englishWords finds English and lets Spanish, code and the spec through', () => {
    expect(englishWords('error: The API rejected the key (401 on GET /api/v1/me).')).toEqual(expect.arrayContaining(['the', 'key', 'on']));
    expect(englishWords('Usage: funnelchat [options]\nOptions:')).toEqual(['usage', 'options']);
    expect(englishWords('error: La API rechazó la clave (401 en GET /api/v1/me).\n  "Falta the key."\n  Usa `--json` con message.status_changed.')).toEqual([]);
  });

  it('the help of every command, subcommand and function of the API', async () => {
    const seen: Seen[] = [await run('--help', ['--help']), await run('help', ['help'])];
    check(seen);
    const top = subcommands(seen[0]?.text ?? '');
    expect(top).toEqual(expect.arrayContaining(['login', 'connect', 'send', 'groups', 'numbers', 'contacts', 'conversations', 'templates', 'mac', 'api']));
    for (const command of top) {
      const help = await run(`${command} --help`, [command, '--help']);
      seen.push(help, await run(`help ${command}`, ['help', command]));
      for (const sub of subcommands(help.text)) seen.push(await run(`${command} ${sub} --help`, [command, sub, '--help']));
    }
    seen.push(await run('numbers (no subcommand)', ['numbers']), await run('api (no function)', ['api']));
    for (const op of operations) seen.push(await run(`api ${op.name} --help`, ['api', op.name, '--help']));
    expect(seen.length).toBeGreaterThan(operations.length + 20);
    check(seen);
  });

  it('the usage errors of commander and of the CLI', async () => {
    const account = () => new FakeAccount().fetch().fetch;
    check([
      await run('unknown option', ['--nada']),
      await run('unknown option, suggested', ['--jsn']),
      await run('unknown command, suggested', ['whoam']),
      await run('missing argument', ['send']),
      await run('option without its value', ['send', '1', 'a', '--device']),
      await run('mandatory option', ['api', 'contact.show']),
      await run('unknown function', ['api', 'contact.storee']),
      await run('--rate', ['--rate', '0', 'whoami']),
      await run('--max-wait', ['--max-wait', 'x', 'whoami']),
      await run('--base-url http', ['--base-url', 'http://ejemplo.com', 'whoami']),
      await run('--base-url and --staging', ['--base-url', 'https://a.com', '--staging', 'whoami']),
      await run('--base-url not a URL', ['--base-url', 'nada', 'whoami']),
      await run('no key', ['whoami'], { env: { FUNNELCHAT_API_KEY: undefined } }),
      await run('malformed key', ['whoami'], { env: { FUNNELCHAT_API_KEY: 'nada' } }),
      await run('profiles use', ['profiles', 'use', 'x']),
      await run('numbers health id', ['numbers', 'health', '12'], { fetch: account() }),
      await run('templates --status', ['templates', 'list', '--status', 'x'], { fetch: account() }),
      await run('send phone', ['send', '12', 'hola'], { fetch: account() }),
      await run('send empty text', ['send', '5491122334455', ' '], { fetch: account() }),
      await run('send several numbers', ['send', '5491122334455', 'hola', '--yes'], { fetch: account() }),
      await run('send without a terminal', ['send', '5491122334455', 'hola', '--device', oid('dev', 4)], { fetch: account() }),
      await run('send declined', ['send', '5491122334455', 'hola', '--device', oid('dev', 4)], { fetch: account(), tty: true, stdin: 'no\n' }),
      await run('send asks', ['send', '5491122334455', 'hola', '--device', oid('dev', 4)], { fetch: account(), tty: true, stdin: '\n' }),
      await run('connect --us-number', ['connect', '--us-number'], { fetch: account() }),
      await run('connect --device unknown', ['connect', '--device', oid('dev', 77)], { fetch: account() }),
      await run('connect --device official', ['connect', '--device', oid('dev', 3), '--no-wait'], { fetch: account() }),
      await run('connect --timeout', ['connect', '--timeout', 'x'], { fetch: account() }),
      await run('contacts --format', ['contacts', 'export', '--format', 'xml'], { fetch: account() }),
      await run('contacts --tag-mode', ['contacts', 'export', '--tag-mode', 'x'], { fetch: account() }),
      await run('contacts --tag-mode alone', ['contacts', 'export', '--tag-mode', 'all'], { fetch: account() }),
      await run('contacts --created-from alone', ['contacts', 'export', '--created-from', '2026-01-01'], { fetch: account() }),
      await run('contacts --created-from', ['contacts', 'export', '--created-from', 'ayer', '--created-to', 'hoy'], { fetch: account() }),
      await run('contacts --resume', ['contacts', 'export', '--resume'], { fetch: account() }),
      await run('contacts --resume nothing', ['contacts', 'export', '--resume', '-o', 'nada'], { fetch: account() }),
      await run('conversations --since', ['conversations', 'export', '--since', 'ayer'], { fetch: account() }),
      await run('conversations --part-size', ['conversations', 'export', '--part-size', '0'], { fetch: account() }),
      await run('conversations --contact', ['conversations', 'export', '--contact', '12'], { fetch: account() }),
      await run('conversations unknown contact', ['conversations', 'export', '-o', 'w', '--contact', oid('ctc', 9)], { fetch: account() }),
      await run('api without a terminal', ['api', 'device.destroy', '--device', oid('dev', 1)]),
      await run('api asks and is declined', ['api', 'message.sendMessage', '--field', 'text=hola'], { tty: true, stdin: 'no\n' }),
      await run('api --body @-', ['api', 'contact.destroy', '--body', '@-'], { stdin: '{"all":true}' }),
      await run('api --field unknown', ['api', 'message.sendMessage', '--yes', '--field', 'nada=1']),
      await run('api --field without =', ['api', 'message.sendMessage', '--yes', '--field', 'nada']),
      await run('api --field typed', ['api', 'contact.store', '--field', 'custom_fields=3']),
      await run('api --body', ['api', 'message.sendMessage', '--yes', '--body', '{']),
      await run('api --body file', ['api', 'message.sendMessage', '--yes', '--body', '@no-existe.json']),
      await run('api --all and --page', ['api', 'broadcast.index', '--all', '--page', '2']),
      await run('api query boolean', ['api', 'contact.index', '--only_with_phone', 'x']),
    ]);
  });

  it('every answer of the API the CLI explains, and the network', async () => {
    const seen: Seen[] = [];
    const replies: [string, FakeReply, string[]?][] = [
      ['401', { status: 401, body: { error: 'unauthenticated', message: 'Falta la API key o no es válida.' } }],
      ['403', { status: 403, body: { error: 'permission_denied', message: 'Sin permiso.' } }],
      ['403 route_not_available', { status: 403, body: { error: 'route_not_available' } }],
      ['404', { status: 404, body: { message: 'No existe.' } }],
      ['404 route_not_found', { status: 404, body: { error: 'route_not_found' } }],
      ['422', { status: 422, body: { message: 'Datos inválidos.', errors: { phone: ['Falta.'] } } }],
      ['429', { status: 429, body: { error: 'rate_limited' }, headers: { 'retry-after': '1' } }],
      ['429 daily cap', { status: 429, body: { error: 'daily_cap_exceeded' }, headers: { 'retry-after': '7200' } }],
      ['429 long', { status: 429, body: { error: 'rate_limited', message: 'Espera.' }, headers: { 'retry-after': '7200' } }],
      ['500', { status: 500, body: { message: 'Error interno.' } }],
      ['500 edge_misconfigured', { status: 500, body: { error: 'edge_misconfigured' } }],
      ['502 origin_unreachable', { status: 502, body: { error: 'origin_unreachable' } }],
      ['204', { status: 204 }],
      ['network', new TypeError('fetch failed')],
      ...Object.keys(KNOWN_API_ERRORS).map((code): [string, FakeReply] => [code, { status: 422, body: { error: code, message: 'Mensaje de la API.' } }]),
    ];
    for (const [what, reply] of replies) {
      seen.push(await run(`api write: ${what}`, ['api', 'message.sendMessage', '--yes', '--field', 'text=hola'], { fetch: answering(reply) }));
      seen.push(await run(`api read: ${what}`, ['-v', 'api', 'broadcast.index'], { fetch: answering(reply) }));
    }
    for (const [what, reply] of replies.slice(0, 6)) {
      seen.push(await run(`send: ${what}`, ['send', '5491122334455', 'hola', '--yes', '--device', oid('dev', 4)], { fetch: answering(reply) }));
    }
    check(seen);
  });

  it('the results of the commands, their progress and the notes of a manifest', async () => {
    const account = () =>
      new FakeAccount()
        .hook((request) => {
          if (request.method === 'POST' && request.path === '/api/v1/connect-links') {
            return { status: 201, body: { data: { id: oid('lnk', 1), url: 'https://funnelchat.app/c/x', expires_at: '2026-10-16T12:30:00+00:00' } } };
          }
          if (request.method === 'POST' && request.path === '/api/v1/message/send-message') {
            return { body: { message: { id: oid('msg', 1), contact_id: oid('ctc', 1), status: 'queued' } } };
          }
          if (request.path === `/api/v1/contacts/${oid('ctc', 1)}/messages/${oid('msg', 1)}`) return { body: { data: { id: oid('msg', 1), status: 'delivered' } } };
          if (request.path.endsWith('/groups')) return { body: { data: [{ uid: '1203@g.us', name: 'Grupo', device_id: null }], meta: { current_page: 1, last_page: 1 } } };
          if (request.path.endsWith('/import')) return { body: { data: { uid: '1203@g.us', name: 'Grupo', imported: true, is_admin: false } } };
          return undefined;
        })
        .fetch().fetch;
    const cwd = tempDir();
    const seen = [
      await run('whoami', ['whoami'], { fetch: account() }),
      await run('login', ['login'], { fetch: account(), stdin: '7|fc_live_TestOnlyNotARealKey0123456789abcdef01', cwd }),
      await run('login --no-verify', ['login', '--no-verify', '--profile', 'otro'], { fetch: account(), stdin: '7|fc_live_TestOnlyNotARealKey0123456789abcdef01', cwd }),
      await run('profiles', ['profiles'], { fetch: account(), cwd }),
      await run('profiles use', ['profiles', 'use', 'otro'], { fetch: account(), cwd }),
      await run('logout', ['logout'], { fetch: account(), cwd }),
      await run('logout again', ['logout'], { fetch: account(), cwd }),
      await run('profiles empty', ['profiles'], { fetch: account() }),
      await run('numbers list', ['numbers', 'list'], { fetch: account() }),
      await run('numbers health', ['numbers', 'health', oid('dev', 3), oid('dev', 4)], { fetch: account() }),
      await run('mac status', ['mac', 'status'], { fetch: account() }),
      await run('templates list', ['templates', 'list'], { fetch: account() }),
      await run('templates none', ['templates', 'list', '--status', 'paused', '--device', oid('dev', 9)], { fetch: answering({ body: { data: [] } }) }),
      await run('groups', ['groups', '--device', oid('dev', 4)], { fetch: account() }),
      await run('groups follow', ['groups', 'follow', '1203@g.us', '--device', oid('dev', 4)], { fetch: account() }),
      await run('connect --no-wait', ['connect', '--no-wait'], { fetch: account() }),
      await run('connect waits', ['connect', '--timeout', '6'], { fetch: account() }),
      await run('connect --device connected', ['connect', '--device', oid('dev', 4)], { fetch: account() }),
      await run('send', ['send', '5491122334455', 'hola', '--yes', '--timeout', '3', '--device', oid('dev', 4)], { fetch: account() }),
      await run('send --timeout 0', ['send', '5491122334455', 'hola', '--yes', '--timeout', '0', '--device', oid('dev', 4)], { fetch: account() }),
      await run('api list', ['api', 'list']),
      await run('api list nothing', ['api', 'list', 'zzzz']),
      await run('contacts export', ['contacts', 'export', '-o', 'c'], { fetch: account(), cwd }),
      await run('contacts export done', ['contacts', 'export', '-o', 'c', '--resume'], { fetch: account(), cwd }),
      await run('contacts export exists', ['contacts', 'export', '-o', 'c'], { fetch: account(), cwd }),
      await run('conversations export', ['conversations', 'export', '-o', 'v', '--since', '2026-01-01', '--device', oid('dev', 3)], { fetch: account(), cwd }),
      await run('conversations resume of contacts', ['conversations', 'export', '-o', 'c', '--resume'], { fetch: account(), cwd }),
    ];
    for (const folder of ['c', 'v']) {
      const manifest = JSON.parse(readFileSync(join(cwd, folder, 'manifest.json'), 'utf8')) as { notes: string[] };
      seen.push({ what: `manifest notes of ${folder}`, text: manifest.notes.join('\n') });
    }
    check(seen);
  });
});
