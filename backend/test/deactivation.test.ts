import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticate, createActivePlayer, createAdmin, createTestApp, type TestApp } from './helpers.js';

let t: TestApp;
let adminToken: string;
beforeAll(async () => {
  t = await createTestApp({ smtp: false });
  adminToken = await createAdmin(t);
});
afterAll(() => t.close());

const auth = () => ({ authorization: `Bearer ${adminToken}` });
const byName = async (name: string) =>
  (await t.app.inject({ method: 'GET', url: '/admin/api/users', headers: auth() })).json().find((u: { username: string }) => u.username === name);
const act = (id: string, action: string) => t.app.inject({ method: 'POST', url: `/admin/api/users/${id}/${action}`, headers: auth(), payload: {} });
const post = (url: string, payload: object) => t.app.inject({ method: 'POST', url, payload });
const request = (password = 'password123') => post('/launcher/request-activation', { login: 'Sleeper', password });

describe('account deactivation', () => {
  it('blocks every way in, takes one request and lets an admin reactivate', async () => {
    await createActivePlayer(t, adminToken, 'Sleeper');
    const { id, lastSeenAt } = await byName('Sleeper');
    expect(lastSeenAt).toBeNull();
    const { accessToken } = (await authenticate(t.app, 'Sleeper')).json();
    await t.app.inject({ method: 'PUT', url: '/launcher/backstory', headers: { authorization: `Bearer ${accessToken}` }, payload: { backstory: 'Жил-был.' } });
    await t.app.inject({ method: 'POST', url: `/admin/api/users/${id}/backstory-review`, headers: auth(), payload: { decision: 'approve' } });
    const join = () => post('/sessionserver/session/minecraft/join', { accessToken, selectedProfile: id, serverId: 'srv' });
    const hasJoined = () => t.app.inject({ method: 'GET', url: '/sessionserver/session/minecraft/hasJoined?username=Sleeper&serverId=srv' });
    expect((await join()).statusCode).toBe(204);
    expect((await byName('Sleeper')).lastSeenAt).not.toBeNull();
    expect((await request()).statusCode).toBe(400);

    expect((await act(id, 'deactivate')).json().status).toBe('deactivated');
    // A join that was accepted a moment before the deactivation must not get through either.
    expect((await hasJoined()).statusCode).toBe(204);
    expect((await join()).json().errorMessage).toContain('деактивирован');
    expect((await authenticate(t.app, 'Sleeper')).json().errorMessage).toContain('деактивирован');
    expect((await post('/authserver/validate', { accessToken })).statusCode).toBe(403);
    expect((await post('/authserver/refresh', { accessToken })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/launcher/me', headers: { authorization: `Bearer ${accessToken}` } })).statusCode).toBe(401);

    expect((await request('wrong-password')).statusCode).toBe(403);
    const before = t.mails.length;
    expect((await request()).statusCode).toBe(204);
    const first = (await byName('Sleeper')).reactivationRequestedAt;
    expect((await request()).statusCode).toBe(204);
    expect((await byName('Sleeper')).reactivationRequestedAt).toBe(first);
    expect(t.mails.slice(before).map((m) => m.to)).toEqual(['admin@example.test']);

    expect((await act(id, 'activate')).json()).toMatchObject({ status: 'active', reactivationRequestedAt: null, backstory: 'Жил-был.' });
    expect((await authenticate(t.app, 'Sleeper')).statusCode).toBe(200);
  });

  it('never deactivates admins', async () => {
    await createActivePlayer(t, adminToken, 'Second');
    const { promoteAdmins } = await import('../src/services/users.js');
    await promoteAdmins(t.db, ['second']);
    expect((await act((await byName('Second')).id, 'deactivate')).statusCode).toBe(400);
    expect((await act((await byName('Admin')).id, 'deactivate')).statusCode).toBe(400);
  });
});
