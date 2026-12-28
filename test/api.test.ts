import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asksConfirmation, confirmationReason, SENDS_WHATSAPP } from '../src/commands/api.js';
import { operations, type OperationInfo } from '../src/generated/operations.js';
import { cli, fakeFetch, oid, requestIdOf, tempDir } from './helpers.js';

const spec = JSON.parse(readFileSync(new URL('../spec/funnelchat.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
const specOperations = Object.values(spec.paths).flatMap((item) => ['get', 'put', 'post', 'delete', 'patch'].filter((method) => item[method]));

describe('funnelchat api', () => {
  it('api list shows every operation of the spec, by group, and filters by text', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 500 }));
    const all = await cli(['--json', 'api', 'list'], { fetch, cwd: tempDir() });
    expect(all.code, all.stderr).toBe(0);
    const listed = JSON.parse(all.stdout) as { count: number; functions: Record<string, unknown>[] };
    expect(listed.count).toBe(specOperations.length);
    expect(listed.functions.find((f) => f.name === 'broadcast.index')).toMatchObject({
      method: 'GET',
      path: '/api/v1/broadcasts',
      summary: 'Ver tus difusiones',
      category: 'funnelchat',
      category_title: 'Funciones de la plataforma',
      group: 'Difusiones',
      pagination: 'page',
    });

    const found = await cli(['api', 'list', 'borrar', 'numero'], { fetch, cwd: tempDir() });
    expect(found.code, found.stderr).toBe(0);
    expect(found.stdout).toContain('Funciones de WhatsApp · https://developers-portal.funnelchat.app/docs/mas-funciones/whatsapp/\n  Números\n');
    expect(found.stdout).toMatch(/device\.destroy +DELETE +\/api\/v1\/devices\/\{device\} +Borrar un número {2}\(pide confirmación\)/);
    expect(found.stdout).not.toContain('broadcast.index');
    expect(calls).toEqual([]);
  });

  it('calls a read with its query parameters as options, and --all follows every page', async () => {
    const { fetch, calls } = fakeFetch((request) => {
      const page = Number(request.query.get('page') ?? 1);
      return { body: { data: [{ id: page }], meta: { current_page: page, last_page: 2 } } };
    });
    const one = await cli(['api', 'broadcast.index', '--status', '1', '--status', '2', '--device_id', oid('dev', 3)], { fetch, cwd: tempDir() });
    expect(one.code, one.stderr).toBe(0);
    expect(JSON.parse(one.stdout)).toEqual({ data: [{ id: 1 }], meta: { current_page: 1, last_page: 2 } });
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/v1/broadcasts' });
    expect(calls[0]?.query.getAll('status[]')).toEqual(['1', '2']);
    expect(calls[0]?.query.get('device_id')).toBe(oid('dev', 3));

    const every = await cli(['api', 'broadcast.index', '--all'], { fetch, cwd: tempDir() });
    expect(every.code, every.stderr).toBe(0);
    expect(JSON.parse(every.stdout)).toEqual([{ id: 1 }, { id: 2 }]);
    expect(calls.slice(1).map((c) => c.url.search)).toEqual(['?perPage=100', '?perPage=100&page=2']);
  });

  it('sends a write with a body typed as the spec says, only once, and its error carries the X-Request-Id', async () => {
    let fail = false;
    const { fetch, calls } = fakeFetch(() => (fail ? { status: 500, body: { message: 'Error interno' } } : { status: 201, body: { data: { id: 99 } } }));
    const cwd = tempDir();
    const fields = ['--field', `device_id=${oid('dev', 3)}`, '--field', 'phone=5491122334455', '--field', 'text=Hola', '--field', `mentions=${oid('usr', 7)}`, '--field', `mentions=${oid('usr', 8)}`];
    const sent = await cli(['api', 'message.sendMessage', '--yes', ...fields], { fetch, cwd });
    expect(sent.code, sent.stderr).toBe(0);
    expect(JSON.parse(sent.stdout)).toEqual({ data: { id: 99 } });
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/message/send-message', body: { device_id: oid('dev', 3), phone: '5491122334455', text: 'Hola', mentions: [oid('usr', 7), oid('usr', 8)] } });

    writeFileSync(join(cwd, 'body.json'), JSON.stringify({ device_id: oid('dev', 3), phone: '5491122334455', text: 'Hola' }));
    const fromFile = await cli(['api', 'message.sendMessage', '--yes', '--body', '@body.json', '--field', 'text=Chau'], { fetch, cwd });
    expect(fromFile.code, fromFile.stderr).toBe(0);
    expect(calls[1]?.body).toEqual({ device_id: oid('dev', 3), phone: '5491122334455', text: 'Chau' });

    fail = true;
    const failed = await cli(['api', 'message.sendMessage', '--yes', ...fields], { fetch, cwd });
    expect(failed.code).toBe(6);
    expect(calls).toHaveLength(3);
    expect(failed.stderr).toContain('puede que Funnelchat la haya recibido');
    expect(failed.stderr).toContain(requestIdOf(3));
  });

  it('asks for confirmation before what cannot be undone; without a terminal it needs --yes', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 204 }));
    const cwd = tempDir();
    const device = oid('dev', 12);
    const args = ['api', 'device.destroy', '--device', device];

    const refused = await cli(args, { fetch, cwd });
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain(`device.destroy (DELETE /api/v1/devices/${device}) no se puede deshacer`);
    expect(refused.stderr).not.toContain('Borrar un número');
    expect(refused.stderr).toContain(`vuelve a ejecutarlo con --yes (DELETE /api/v1/devices/${device})`);
    const declined = await cli(args, { fetch, cwd, tty: true, stdin: 'no\n' });
    expect(declined.code).toBe(2);
    expect(calls).toEqual([]);

    const confirmed = await cli(args, { fetch, cwd, tty: true, stdin: 'yes\n' });
    expect(confirmed.code, confirmed.stderr).toBe(0);
    expect(confirmed.stderr).toContain(`Borrar un número\ndevice.destroy: DELETE /api/v1/devices/${device}\nNo se puede deshacer. Escribe "sí" para continuar:`);
    const yes = await cli([...args, '--yes'], { fetch, cwd });
    expect(yes.code, yes.stderr).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE /api/v1/devices/${device}`, `DELETE /api/v1/devices/${device}`]);
  });

  it('the help of a function keeps the spec\'s texts on lines of their own, apart from the CLI\'s', async () => {
    const { fetch } = fakeFetch(() => ({ status: 500 }));
    const help = await cli(['api', 'messageTemplate.templates', '--help'], { fetch, cwd: tempDir() });
    expect(help.code, help.stderr).toBe(0);
    expect(help.stdout).toMatch(/--name <texto> +En la query, texto o null\.\n +Parte del nombre\n/);
    expect(help.stdout).toMatch(/--perPage <entero> +En la query, entero\.\n +Plantillas por página\n/);
    expect(help.stdout).not.toMatch(/En la query, [^\n]*\. \p{Lu}/u);
  });

  it('shows the spec group and body descriptions on their own lines in contact.store help', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 500 }));
    const help = await cli(['api', 'contact.store', '--help'], { fetch, cwd: tempDir() });
    expect(help.code, help.stderr).toBe(0);
    expect(help.stdout).toMatch(/^Crear un contacto$/m);
    expect(help.stdout).toMatch(/^Grupo:\n +Funciones de WhatsApp › Contactos$/m);
    expect(help.stdout).toMatch(/^ +name +texto o null\n +Nombre del contacto$/m);
    expect(help.stdout).toMatch(/^Una escritura: se envía una vez y nunca se reintenta sola\.$/m);
    expect(calls).toHaveLength(0);
  });

  it('a deletion sent by POST or PUT asks too: contact.destroy --field all=true without a terminal sends nothing', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {} }));
    const cwd = tempDir();
    for (const args of [
      ['api', 'contact.destroy', '--field', 'all=true'],
      ['api', 'tag.destroy', '--field', `tagIds=${oid('tag', 1)}`],
      ['api', 'customField.destroy', '--body', '{"customFieldIds":[]}'],
      ['api', 'broadcast.cancel', '--broadcast', oid('brd', 4)],
      ['api', 'flow.cancelContactFlow', '--contactFlowId', '7'],
    ]) {
      const refused = await cli(['--json', ...args], { fetch, cwd, stdin: '' });
      expect(refused.code, `${args[1]}: ${refused.stderr}`).toBe(2);
      expect(JSON.parse(refused.stderr)).toMatchObject({ error: { code: 'confirmation_required', exit_code: 2, function: args[1] } });
    }
    expect(calls).toEqual([]);

    const yes = await cli(['api', 'contact.destroy', '--field', 'all=true', '--yes'], { fetch, cwd });
    expect(yes.code, yes.stderr).toBe(0);
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([['POST', '/api/v1/contacts/delete', { all: true }]]);
  });

  it('what sends a WhatsApp message asks too (Funnelchat#6242): without a terminal and without --yes nothing is sent', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { message: { id: oid('msg', 1), status: 'queued' } } }));
    const cwd = tempDir();
    const sends = [...SENDS_WHATSAPP].map((name) => operations.find((o) => o.name === name));
    // Every name is a function of the spec this CLI carries: one it renames or drops fails here, not in silence.
    expect(sends.map((o) => o?.name)).toEqual([...SENDS_WHATSAPP]);
    for (const name of ['message.sendMessage', 'messageTemplate.send', 'apiGroupAction.sendMessage', 'contactCard.store', 'conversation.sendMessage', 'forwardMessage.store', 'whatsappFormSend.store', 'scheduledMessage.store', 'scheduledMessage.update']) {
      expect(SENDS_WHATSAPP.has(name), name).toBe(true);
    }

    const listed = JSON.parse((await cli(['--json', 'api', 'list'], { fetch, cwd })).stdout) as { functions: { name: string; destructive: boolean | null; asks_confirmation: boolean }[] };
    for (const op of sends) {
      const args = ['api', op!.name, ...op!.params.filter((p) => p.in === 'path').flatMap((p) => [`--${p.option}`, 'x1'])];
      const refused = await cli(['--json', ...args], { fetch, cwd, stdin: '' });
      expect(refused.code, `${op!.name}: ${refused.stderr}`).toBe(2);
      expect(JSON.parse(refused.stderr)).toMatchObject({ error: { code: 'confirmation_required', exit_code: 2, function: op!.name } });
      // The spec still says false; only whether it asks changes.
      expect(listed.functions.find((f) => f.name === op!.name)).toMatchObject({ destructive: op!.destructive, asks_confirmation: true });
      expect(confirmationReason(op!)).toBe('sends');
    }
    expect(calls).toEqual([]);

    const args = ['api', 'message.sendMessage', '--field', `device_id=${oid('dev', 3)}`, '--field', 'phone=5491122334455', '--field', 'text=Hola'];
    const human = await cli(args, { fetch, cwd });
    expect(human.stderr).toContain('message.sendMessage (POST /api/v1/message/send-message) envía un mensaje de WhatsApp, que no se puede deshacer una vez que sale');
    expect(human.stderr).not.toContain('Mandar un mensaje');
    expect(human.stderr).toContain('vuelve a ejecutarlo con --yes (POST /api/v1/message/send-message)');
    const declined = await cli(args, { fetch, cwd, tty: true, stdin: 'no\n' });
    expect(declined.code).toBe(2);
    expect(declined.stderr).toContain('No se confirmó: no se envió nada.');
    expect(calls).toEqual([]);

    const confirmed = await cli(args, { fetch, cwd, tty: true, stdin: 'sí\n' });
    expect(confirmed.code, confirmed.stderr).toBe(0);
    expect(confirmed.stderr).toContain('Mandar un mensaje\nmessage.sendMessage: POST /api/v1/message/send-message\nEnvía un mensaje de WhatsApp, que no se puede deshacer una vez que sale. Escribe "sí" para continuar:');
    const yes = await cli([...args, '--yes'], { fetch, cwd });
    expect(yes.code, yes.stderr).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/v1/message/send-message', 'POST /api/v1/message/send-message']);

    const help = await cli(['api', 'message.sendMessage', '--help'], { fetch, cwd });
    expect(help.stdout).toContain('Envía un mensaje de WhatsApp, que no se puede deshacer una vez que sale: pide confirmación antes, y sin terminal necesita --yes.');
  });

  it('needs --yes when the body has consumed terminal input through EOF', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {} }));
    const cwd = tempDir();
    const args = ['--json', 'api', 'message.sendMessage', '--body', '@-'];
    const body = { device_id: oid('dev', 3), phone: '12025550199', text: 'Hola' };
    const options = { fetch, cwd, tty: true, stdin: JSON.stringify(body) };

    const refused = await cli(args, options);
    expect(refused.code).toBe(2);
    expect(JSON.parse(refused.stderr).error).toMatchObject({ code: 'confirmation_required' });
    expect(calls).toEqual([]);

    const approved = await cli([...args, '--yes'], options);
    expect(approved.code, approved.stderr).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'POST', body });
  });

  it('what does not send a message, or only reads, keeps not asking', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {} }));
    const cwd = tempDir();
    for (const name of ['message.markMessageRead', 'message.typingIndicator', 'messageReaction.update', 'contact.addTags', 'scheduledMessage.index', 'scheduledMessage.show', 'campaign.store']) {
      const op = operations.find((o) => o.name === name);
      expect(op, name).toBeDefined();
      expect(asksConfirmation(op!), name).toBe(false);
    }
    const read = await cli(['api', 'scheduledMessage.show', '--scheduledMessage', 'x1'], { fetch, cwd, stdin: '' });
    expect(read.code, read.stderr).toBe(0);
    const write = await cli(['api', 'message.markMessageRead', '--contact', oid('ctc', 1), '--message', oid('msg', 1)], { fetch, cwd, stdin: '' });
    expect(write.code, write.stderr).toBe(0);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    // Deleting a scheduled message still asks because the spec marks it, not because it is a send.
    expect(confirmationReason(operations.find((o) => o.name === 'scheduledMessage.destroy')!)).toBe('destructive');
  });

  it('the safety net: a name that deletes or cancels, and a body with all=true, ask even if the spec does not mark them', () => {
    const base = { summary: null, purpose: null, category: null, group: null, tag: null, domain: null, permission: null, pagination: 'none', pageSize: null, params: [] } as const;
    const op = (name: string, method: OperationInfo['method'], destructive: boolean | null) => ({ ...base, name, method, path: '/api/v1/x', destructive, body: null });
    expect(confirmationReason(op('whatsappForm.destroy', 'DELETE', false))).toBe('by_name');
    expect(confirmationReason(op('messageTemplate.delete', 'POST', false))).toBe('by_name');
    expect(confirmationReason(op('device.deleteMessageQueue', 'POST', false))).toBe('by_name');
    expect(confirmationReason(op('broadcast.cancel', 'PUT', false))).toBe('by_name');
    expect(confirmationReason(op('item.remove', 'DELETE', null))).toBe('unmarked_delete');
    expect(confirmationReason(op('item.remove', 'DELETE', false))).toBeNull();
    expect(confirmationReason(op('contact.destroyed', 'GET', false))).toBeNull();
    expect(confirmationReason(op('contact.update', 'POST', false), { all: true })).toBe('all');
    expect(confirmationReason(op('contact.update', 'POST', false), { all: 'true' })).toBe('all');
    expect(confirmationReason(op('contact.update', 'POST', false), { all: false })).toBeNull();
    expect(operations.filter((o) => o.destructive === true).every((o) => asksConfirmation(o))).toBe(true);
  });
});
