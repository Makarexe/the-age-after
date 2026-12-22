import { Writable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { schema } from '../src/db/index.js';
import { createLogMailer } from '../src/lib/mailer.js';
import { createSigner, generatePrivateKeyPem } from '../src/lib/signing.js';
import { adminCookie, authenticate, createActivePlayer, createAdmin, createTestApp, register, type TestApp } from './helpers.js';

let t: TestApp;
let admin: string;
let player: string;
beforeAll(async () => {
  t = await createTestApp({ smtp: false, adminUsernames: ['boss'] });
  admin = await createAdmin(t);
  await createActivePlayer(t, admin, 'Player');
  player = (await authenticate(t.app, 'Player')).json().accessToken;
});
afterAll(() => t.close());

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const idOf = async (name: string) =>
  (await t.db.select().from(schema.users).where(eq(schema.users.username, name)))[0]!.id.replace(/-/g, '');

const ADMIN_ROUTES = [
  ['POST', '/admin/api/logout'],
  ['GET', '/admin/api/me'],
  ['GET', '/admin/api/users'],
  ['POST', '/admin/api/users/x/ban'],
  ['PUT', '/admin/api/users/x/backstory'],
  ['PUT', '/admin/api/users/x/discord'],
  ['POST', '/admin/api/users/x/reset-link'],
  ['POST', '/admin/api/users/x/backstory-review'],
  ['GET', '/admin/api/images/1'],
  ['GET', '/admin/api/news'],
  ['POST', '/admin/api/news'],
  ['DELETE', '/admin/api/news/1'],
  ['GET', '/admin/api/audit'],
] as const;

describe('admin access', () => {
  it('every admin endpoint refuses anonymous, players and an admin\'s game token', async () => {
    await register(t.app, 'Gamer', 'password123');
    await t.db.update(schema.users).set({ isAdmin: true, status: 'active' }).where(eq(schema.users.username, 'Gamer'));
    // Asking for the panel's client token must not work either.
    const game = await t.app.inject({ method: 'POST', url: '/authserver/authenticate', payload: { username: 'Gamer', password: 'password123', clientToken: 'admin-panel' } });
    expect(game.json().clientToken).not.toBe('admin-panel');
    for (const [method, url] of ADMIN_ROUTES) {
      expect((await t.app.inject({ method, url })).statusCode, url).toBe(401);
      expect((await t.app.inject({ method, url, headers: bearer(player) })).statusCode, url).toBe(403);
      expect((await t.app.inject({ method, url, headers: bearer(game.json().accessToken) })).statusCode, url).toBe(403);
    }
  });

  it('serves no panel code without an admin session', async () => {
    for (const cookie of ['', 'admin_session=forged', `admin_session=${player}`]) {
      const res = await t.app.inject({ method: 'GET', url: '/admin', headers: { cookie } });
      expect(res.body).toContain('Вход в админку');
      for (const secret of ['/users', 'reset-link', 'backstory', 'audit']) expect(res.body).not.toContain(secret);
    }
    const res = await t.app.inject({ method: 'GET', url: '/admin', headers: { cookie: `admin_session=${admin}` } });
    expect(res.body).toContain('reset-link');
    const nonce = String(res.headers['content-security-policy']).match(/'nonce-([^']+)'/)![1];
    expect(res.body).toContain(`<script nonce="${nonce}">`);
  });

  it('keeps the session in an HttpOnly cookie, refuses CSRF and cannot be refreshed', async () => {
    const login = await t.app.inject({ method: 'POST', url: '/admin/api/login', payload: { login: 'Admin', password: 'adminpass123' } });
    expect(login.json()).toEqual({ username: 'Admin' });
    expect(login.headers['set-cookie']).toMatch(/Path=\/admin; Max-Age=43200; HttpOnly; SameSite=Strict; Secure$/);
    const cookie = `admin_session=${adminCookie(login)}`;
    const news = (headers: Record<string, string>) =>
      t.app.inject({ method: 'POST', url: '/admin/api/news', headers, payload: { title: 'a', body: 'b' } });
    expect((await news({ cookie })).statusCode).toBe(403);
    expect((await news({ cookie, 'x-admin': '1' })).statusCode).toBe(201);
    expect((await t.app.inject({ method: 'POST', url: '/authserver/refresh', payload: { accessToken: adminCookie(login) } })).statusCode).toBe(403);
    const out = await t.app.inject({ method: 'POST', url: '/admin/api/logout', headers: { cookie, 'x-admin': '1' } });
    expect(out.headers['set-cookie']).toContain('Max-Age=0');
    expect((await news({ cookie, 'x-admin': '1' })).statusCode).toBe(401);
  });

  it('other admins cannot be banned, removed or have their password reset', async () => {
    const id = await idOf('Gamer');
    for (const action of ['ban', 'deactivate']) {
      expect((await t.app.inject({ method: 'POST', url: `/admin/api/users/${id}/${action}`, headers: bearer(admin), payload: {} })).statusCode).toBe(400);
    }
    expect((await t.app.inject({ method: 'POST', url: `/admin/api/users/${id}/reset-link`, headers: bearer(admin) })).statusCode).toBe(403);
  });
});

describe('getting admin rights', () => {
  it('a reserved nickname cannot be claimed once an admin exists', async () => {
    expect((await register(t.app, 'Boss')).statusCode).toBe(409);
  });

  it('extra fields in registration and profile updates are ignored', async () => {
    const extra = { isAdmin: true, is_admin: true, status: 'active', role: 'admin', backstoryStatus: 'approved' };
    await t.app.inject({ method: 'POST', url: '/launcher/register', payload: { username: 'Sneaky', email: 's@x.test', password: 'password123', ...extra } });
    await t.app.inject({ method: 'PUT', url: '/launcher/discord', headers: bearer(player), payload: { discordId: '', ...extra } });
    await t.app.inject({ method: 'PUT', url: '/launcher/backstory', headers: bearer(player), payload: { backstory: 'x', ...extra } });
    const rows = await t.db.select().from(schema.users);
    expect(rows.find((u) => u.username === 'Sneaky')).toMatchObject({ isAdmin: false, status: 'pending_approval', backstoryStatus: 'none' });
    expect(rows.find((u) => u.username === 'Player')).toMatchObject({ isAdmin: false, backstoryStatus: 'pending' });
  });
});

describe('leaks, headers, limits', () => {
  it('never returns password hashes or token hashes', async () => {
    const all = await t.app.inject({ method: 'GET', url: '/admin/api/users', headers: bearer(admin) });
    const me = await t.app.inject({ method: 'GET', url: '/launcher/me', headers: bearer(player) });
    expect(all.body + me.body).not.toMatch(/argon2|passwordHash|tokenHash/);
  });

  it('sends security headers and no CORS', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/launcher/news', headers: { origin: 'https://evil.test' } });
    expect(res.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'cache-control': 'no-store',
      'strict-transport-security': 'max-age=31536000',
    });
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('keeps one-time tokens out of the logs', async () => {
    let log = '';
    const stream = new Writable({ write: (chunk, _enc, done) => { log += chunk; done(); } });
    const mailer = createLogMailer(() => app.log, true);
    const app = await buildApp({
      config: { publicUrl: 'https://a.test', trustProxyHops: 0, serverName: 's' } as never,
      db: t.db,
      signer: createSigner(generatePrivateKeyPem(2048)),
      mailer,
      logger: { stream },
    });
    await app.inject({ method: 'GET', url: '/reset?token=SECRET123' });
    await mailer.send({ to: 'a@x.test', subject: 's', text: 'https://a.test/reset?token=SECRET456' });
    await app.close();
    expect(log).toContain('token=[redacted]');
    expect(log).not.toContain('SECRET');
  });

  it('a password change cancels a pending reset link', async () => {
    const link = await t.app.inject({ method: 'POST', url: `/admin/api/users/${await idOf('Player')}/reset-link`, headers: bearer(admin) });
    await t.app.inject({ method: 'POST', url: '/launcher/change-password', headers: bearer(player), payload: { oldPassword: 'password123', newPassword: 'password456' } });
    const res = await t.app.inject({ method: 'POST', url: '/launcher/reset-password', payload: { token: new URL(link.json().url).searchParams.get('token'), password: 'hijacked123' } });
    expect(res.statusCode).toBe(400);
  });

  it('limits uploads', async () => {
    const upload = () => t.app.inject({ method: 'POST', url: '/launcher/skin', headers: bearer(player), remoteAddress: '10.9.9.9', payload: { model: 'slim' } });
    for (let i = 0; i < 30; i++) await upload();
    expect((await upload()).statusCode).toBe(429);
  });
});
