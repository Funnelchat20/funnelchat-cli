import { describe, expect, it } from 'vitest';
import { cli, FakeAccount, requestIdOf, tempDir } from './helpers.js';

describe('X-Request-Id', () => {
  it('every API error carries the id of the answer, in human text and in --json', async () => {
    const account = new FakeAccount().hook((r) => (r.path === '/api/v1/me' ? { status: 403, body: { error: 'permission_denied', message: 'Sin permiso.' } } : undefined));
    const human = await cli(['whoami'], { fetch: account.fetch().fetch, cwd: tempDir() });
    expect(human.code).toBe(3);
    expect(human.stderr).toContain(`Request id (X-Request-Id): ${requestIdOf(1)}`);

    const json = await cli(['--json', 'whoami'], { fetch: new FakeAccount().hook(() => ({ status: 401, body: { error: 'unauthenticated' } })).fetch().fetch, cwd: tempDir() });
    expect(JSON.parse(json.stderr).error).toMatchObject({ code: 'unauthenticated', request_id: requestIdOf(1), exit_code: 3 });
  });

  it('a stop for a long Retry-After keeps the id', async () => {
    const account = new FakeAccount().hook(() => ({ status: 429, headers: { 'Retry-After': '40000' }, body: { error: 'daily_cap_exceeded' } }));
    const result = await cli(['--json', 'numbers', 'list'], { fetch: account.fetch().fetch, cwd: tempDir() });
    expect(JSON.parse(result.stderr).error).toMatchObject({ code: 'daily_cap_exceeded', request_id: requestIdOf(1) });
  });

  it('--verbose shows the id of each answer', async () => {
    const result = await cli(['-v', 'mac', 'status'], { fetch: new FakeAccount().fetch().fetch, cwd: tempDir() });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(`X-Request-Id ${requestIdOf(1)}`);
  });

  it('an error without the header says nothing about it', async () => {
    const account = new FakeAccount().hook(() => ({ status: 404, body: { message: 'No existe.' }, headers: { 'x-request-id': '' } }));
    const result = await cli(['--json', 'mac', 'status'], { fetch: account.fetch().fetch, cwd: tempDir() });
    expect(JSON.parse(result.stderr).error.request_id).toBeUndefined();
  });
});

describe("the API entry's own errors", () => {
  it('500 edge_misconfigured stops at once: waiting does not fix it', async () => {
    const account = new FakeAccount().hook(() => ({ status: 500, body: { error: 'edge_misconfigured', message: 'La API no está disponible en este momento.' } }));
    const { fetch, calls } = account.fetch();
    const result = await cli(['mac', 'status'], { fetch, cwd: tempDir() });
    expect(result.code).toBe(6);
    expect(calls).toHaveLength(1);
    expect(result.stderr).toContain('500 edge_misconfigured');
    expect(result.stderr).toContain('please report it');
    expect(result.stderr).toContain(requestIdOf(1));
  });

  it('500 gate_misconfigured stops at once too, and reads plainly', async () => {
    const account = new FakeAccount().hook(() => ({ status: 500, body: { error: 'gate_misconfigured', message: 'Error de configuración.' } }));
    const { fetch, calls } = account.fetch();
    const result = await cli(['mac', 'status'], { fetch, cwd: tempDir() });
    expect(result.code).toBe(6);
    expect(calls).toHaveLength(1);
    expect(result.stderr).toContain('its gate is not configured for this route. (500 gate_misconfigured');
    expect(result.stderr).toContain('please report it');
  });

  it('502 origin_unreachable is retried with backoff, like any 5xx of a read', async () => {
    let n = 0;
    const account = new FakeAccount().hook((r) =>
      r.path === '/api/v1/mac/status' && n++ < 2 ? { status: 502, body: { error: 'origin_unreachable', message: 'La API no está disponible en este momento.' } } : undefined,
    );
    const { fetch, calls } = account.fetch();
    const result = await cli(['mac', 'status'], { fetch, cwd: tempDir() });
    expect(result.code).toBe(0);
    expect(calls).toHaveLength(3);
  });

  it('502 origin_unreachable after every retry says so, with the id of the last answer', async () => {
    const account = new FakeAccount().hook(() => ({ status: 502, body: { error: 'origin_unreachable', message: 'La API no está disponible en este momento.' } }));
    const { fetch, calls } = account.fetch();
    const result = await cli(['--json', 'mac', 'status'], { fetch, cwd: tempDir() });
    expect(result.code).toBe(6);
    expect(JSON.parse(result.stderr).error).toMatchObject({ code: 'origin_unreachable', status: 502, request_id: requestIdOf(calls.length) });
  });

  it('404 route_not_found is not "missing in your account"', async () => {
    const account = new FakeAccount().hook(() => ({ status: 404, body: { error: 'route_not_found', message: 'La ruta no existe en la API.' } }));
    const result = await cli(['mac', 'status'], { fetch: account.fetch().fetch, cwd: tempDir() });
    expect(result.code).toBe(4);
    expect(result.stderr).toContain('The route does not exist in the API');
    expect(result.stderr).not.toContain('Not found in your account');
  });

  it('meta_error keeps Meta\'s reason, which the code alone does not say', async () => {
    const account = new FakeAccount().hook(() => ({ status: 400, body: { error: 'meta_error', message: 'El nombre de usuario ya está tomado.' } }));
    const result = await cli(['mac', 'status'], { fetch: account.fetch().fetch, cwd: tempDir() });
    expect(result.code).toBe(6);
    expect(result.stderr).toContain('error: Meta rejected the request (400 meta_error on GET /api/v1/mac/status).\n  "El nombre de usuario ya está tomado."\n');
  });

  it('the API\'s message, in Spanish, goes on a line of its own and never inside the CLI\'s sentence', async () => {
    const rejected = () => new FakeAccount().hook(() => ({ status: 401, body: { error: 'unauthenticated', message: 'Falta la API key o no es válida.' } }));
    const human = await cli(['whoami'], { fetch: rejected().fetch().fetch, cwd: tempDir() });
    expect(human.code).toBe(3);
    expect(human.stderr).toContain('error: The API rejected the key (401 on GET /api/v1/me).\n  "Falta la API key o no es válida."\n  Check that the key');
    expect(human.stderr).not.toContain('): Falta');

    const json = await cli(['--json', 'whoami'], { fetch: rejected().fetch().fetch, cwd: tempDir() });
    expect(JSON.parse(json.stderr).error).toMatchObject({
      code: 'unauthenticated',
      message: 'The API rejected the key (401 on GET /api/v1/me).',
      api_message: 'Falta la API key o no es válida.',
    });

    const forbidden = await cli(['--json', 'mac', 'status'], { fetch: new FakeAccount().hook(() => ({ status: 403, body: { error: 'permission_denied', message: 'Falta conversations:read.' } })).fetch().fetch, cwd: tempDir() });
    expect(JSON.parse(forbidden.stderr).error).toMatchObject({ message: 'The key cannot use GET /api/v1/mac/status (403 permission_denied).', api_message: 'Falta conversations:read.' });
  });

  it('keeps 422 validation details outside the CLI message', async () => {
    const errors = { name: ['El nombre es obligatorio.'] };
    const invalid = () => new FakeAccount().hook(() => ({
      status: 422,
      body: { error: 'validation_failed', message: 'El pedido no es válido.', errors },
    }));
    const human = await cli(['mac', 'status'], { fetch: invalid().fetch().fetch, cwd: tempDir() });
    expect(human.code).toBe(6);
    expect(human.stderr).toContain(
      'error: The API did not accept the request (422 on GET /api/v1/mac/status).\n  "El pedido no es válido."\n  name: El nombre es obligatorio.\n',
    );

    const json = await cli(['--json', 'mac', 'status'], { fetch: invalid().fetch().fetch, cwd: tempDir() });
    expect(JSON.parse(json.stderr).error).toMatchObject({
      message: 'The API did not accept the request (422 on GET /api/v1/mac/status).',
      api_message: 'El pedido no es válido.',
      errors,
    });
  });

  it('a long Retry-After keeps the API\'s message apart too', async () => {
    const account = new FakeAccount().hook(() => ({ status: 429, headers: { 'Retry-After': '40000' }, body: { error: 'rate_limited', message: 'Demasiadas solicitudes.' } }));
    const result = await cli(['--json', 'mac', 'status'], { fetch: account.fetch().fetch, cwd: tempDir() });
    expect(result.code).toBe(5);
    const error = JSON.parse(result.stderr).error;
    expect(error.message).toMatch(/^The API asked to wait \(429 rate_limited on GET \/api\/v1\/mac\/status\)\. The API asks to wait /);
    expect(error.api_message).toBe('Demasiadas solicitudes.');
  });

  it('402 payment_required reads plainly and is not retried', async () => {
    const account = new FakeAccount().hook(() => ({ status: 402, body: { error: 'payment_required', message: 'El pago de la cuenta está vencido.' } }));
    const { fetch, calls } = account.fetch();
    const result = await cli(['--json', 'templates', 'list'], { fetch, cwd: tempDir() });
    expect(result.code).toBe(6);
    expect(calls).toHaveLength(1);
    const error = JSON.parse(result.stderr).error;
    expect(error).toMatchObject({ code: 'payment_required', status: 402, exit_code: 6 });
    expect(error.message).toContain('of the workspace is overdue');
    expect(error.hint).toContain('Funnelchat panel');
  });
});
