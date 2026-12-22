import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { auditLog, backstoryImages, news, users, type User, type UserStatus } from '../db/schema.js';
import { undashed } from '../lib/crypto.js';
import { badRequest, forbidden, INVALID_CREDENTIALS, notFound, unauthorized } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { approvedMail } from '../services/mails.js';
import { verifyPassword } from '../services/passwords.js';
import { sendSafely } from '../services/registration.js';
import {
  ADMIN_CLIENT_TOKEN,
  ADMIN_TOKEN_TTL_MS,
  createEmailToken,
  findSession,
  issueAccessToken,
  revokeAllTokens,
  revokeToken,
} from '../services/tokens.js';
import { findUserById, findUserByLogin } from '../services/users.js';
import { adminPage } from './admin-page.js';
import { backstorySchema, discordSchema } from './launcher.js';

const loginBody = z.object({ login: z.string().trim().min(1).max(254), password: z.string().min(1).max(256) });
const actionBody = z.object({ reason: z.string().trim().max(500).optional() });
const newsBody = z.object({
  title: z.string().trim().min(1, 'Нужен заголовок.').max(200, 'Заголовок слишком длинный.'),
  body: z.string().trim().min(1, 'Нужен текст.').max(5000, 'Текст слишком длинный.'),
});

const reviewBody = z.object({ decision: z.enum(['approve', 'reject']), reason: z.string().trim().max(500).optional() });

type Action = 'approve' | 'reject' | 'ban' | 'unban' | 'delete' | 'deactivate' | 'activate';

/** Which statuses each action may start from. */
const ALLOWED_FROM: Record<Action, UserStatus[]> = {
  approve: ['pending_email', 'pending_approval', 'rejected'],
  reject: ['pending_email', 'pending_approval'],
  ban: ['pending_email', 'pending_approval', 'active', 'rejected', 'deactivated'],
  unban: ['banned'],
  delete: ['pending_email', 'pending_approval', 'rejected'],
  deactivate: ['active'],
  activate: ['deactivated'],
};

function userRow(u: User, images: number[] = []) {
  return {
    id: undashed(u.id),
    username: u.username,
    email: u.email,
    status: u.status,
    isAdmin: u.isAdmin,
    statusReason: u.statusReason,
    backstory: u.backstory,
    discordId: u.discordId,
    backstoryStatus: u.backstoryStatus,
    backstoryReview: u.backstoryReview,
    images,
    createdAt: u.createdAt.toISOString(),
    emailVerifiedAt: u.emailVerifiedAt?.toISOString() ?? null,
    approvedAt: u.approvedAt?.toISOString() ?? null,
    lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
    reactivationRequestedAt: u.reactivationRequestedAt?.toISOString() ?? null,
  };
}

const COOKIE = 'admin_session';
const bearerToken = (req: FastifyRequest) => req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
const cookieToken = (req: FastifyRequest) => req.headers.cookie?.match(/(?:^|;\s*)admin_session=([\w-]+)/)?.[1];

export function adminRoutes(ctx: AppContext): FastifyPluginAsync {
  const { db, config } = ctx;

  /** HttpOnly: page scripts can't read the session. SameSite=Strict: other sites can't use it. */
  const sessionCookie = (value: string, maxAgeSeconds: number) =>
    `${COOKIE}=${value}; Path=/admin; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Strict` +
    (config.publicUrl.startsWith('https:') ? '; Secure' : '');

  async function adminSession(token: string | undefined) {
    const session = token ? await findSession(db, token) : null;
    if (!session) throw unauthorized();
    if (!session.user.isAdmin || session.clientToken !== ADMIN_CLIENT_TOKEN) throw forbidden('Нужны права администратора.');
    return session;
  }

  async function requireAdmin(req: FastifyRequest) {
    const bearer = bearerToken(req);
    const session = await adminSession(bearer ?? cookieToken(req));
    // CSRF, on top of SameSite: another origin can't add a custom header without CORS, which we don't allow.
    if (!bearer && req.method !== 'GET' && req.headers['x-admin'] !== '1') throw forbidden('Запрос отклонён.');
    return session;
  }

  async function audit(adminId: string, action: string, target: User | null, details: Record<string, unknown> = {}) {
    await db.insert(auditLog).values({
      adminId,
      action,
      targetUserId: target?.id ?? null,
      details: target ? { username: target.username, ...details } : details,
    });
  }

  return async (app) => {
    // Fail closed: a new admin route is protected even if its handler forgets to check.
    app.addHook('onRequest', async (req) => {
      const url = req.routeOptions.url;
      if (url?.startsWith('/admin/api/') && url !== '/admin/api/login') await requireAdmin(req);
    });

    app.get('/admin', async (req, reply) => {
      // Anonymous visitors get the login form only: none of the panel's markup or scripts.
      const session = await adminSession(cookieToken(req)).catch(() => null);
      const nonce = randomBytes(16).toString('base64');
      return reply
        .header('Content-Type', 'text/html; charset=utf-8')
        .header('Cache-Control', 'no-store')
        .header(
          'Content-Security-Policy',
          `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
        )
        .send(adminPage(config.serverName, nonce, session?.user.username));
    });

    app.post('/admin/api/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
      const body = parse(loginBody, req.body);
      const user = await findUserByLogin(db, body.login);
      if (!user || !(await verifyPassword(user.passwordHash, body.password))) throw forbidden(INVALID_CREDENTIALS);
      if (!user.isAdmin || user.status !== 'active') throw forbidden('Нужны права администратора.');
      const token = await issueAccessToken(db, user.id, ADMIN_CLIENT_TOKEN);
      reply.header('Set-Cookie', sessionCookie(token, ADMIN_TOKEN_TTL_MS / 1000));
      return { username: user.username };
    });

    app.post('/admin/api/logout', async (req, reply) => {
      await requireAdmin(req);
      await revokeToken(db, (bearerToken(req) ?? cookieToken(req))!);
      return reply.header('Set-Cookie', sessionCookie('', 0)).status(204).send();
    });

    app.get('/admin/api/me', async (req) => {
      const { user } = await requireAdmin(req);
      return { username: user.username };
    });

    app.get('/admin/api/users', async (req) => {
      await requireAdmin(req);
      const rows = await db.select().from(users).orderBy(desc(users.createdAt)).limit(1000);
      const imgs = await db.select({ id: backstoryImages.id, userId: backstoryImages.userId }).from(backstoryImages).orderBy(backstoryImages.id);
      return rows.map((u) => userRow(u, imgs.filter((i) => i.userId === u.id).map((i) => i.id)));
    });

    app.post('/admin/api/users/:id/:action', async (req) => {
      const { user: admin } = await requireAdmin(req);
      const { id, action } = req.params as { id: string; action: string };
      if (!Object.hasOwn(ALLOWED_FROM, action)) throw notFound();
      const act = action as Action;
      const { reason } = parse(actionBody, req.body);
      const target = await findUserById(db, id);
      if (!target) throw notFound('Пользователь не найден.');
      if (!ALLOWED_FROM[act].includes(target.status)) {
        throw badRequest('Это действие недоступно для аккаунта в текущем статусе.');
      }
      if (target.id === admin.id) throw badRequest('Нельзя применить это к своему аккаунту.');
      // Admins are managed on the server itself (make-admin), so one stolen admin account can't remove the rest.
      if (target.isAdmin) throw badRequest('Это действие нельзя применить к администратору.');

      if (act === 'delete') {
        await audit(admin.id, 'delete', target, { email: target.email, status: target.status });
        await db.delete(users).where(eq(users.id, target.id));
        return { deleted: true };
      }

      const now = new Date();
      const patch: Partial<typeof users.$inferInsert> =
        act === 'approve' || act === 'unban' || act === 'activate'
          ? { status: 'active', statusReason: null, ...(act === 'approve' ? { approvedAt: now } : {}) }
          : { status: act === 'ban' ? 'banned' : act === 'reject' ? 'rejected' : 'deactivated', statusReason: reason || null };
      // A request answers one deactivation only.
      patch.reactivationRequestedAt = null;
      const [updated] = await db.update(users).set(patch).where(eq(users.id, target.id)).returning();
      if (act === 'ban' || act === 'reject' || act === 'deactivate') await revokeAllTokens(db, target.id);
      await audit(admin.id, act, target, reason ? { reason } : {});
      if (act === 'approve' || act === 'activate') void sendSafely(ctx, req.log, approvedMail(config, target.email, target.username));
      return userRow(updated!);
    });

    app.put('/admin/api/users/:id/backstory', async (req) => {
      const { user: admin } = await requireAdmin(req);
      const target = await findUserById(db, (req.params as { id: string }).id);
      if (!target) throw notFound('Пользователь не найден.');
      const { backstory } = parse(backstorySchema, req.body);
      const [updated] = await db.update(users).set({ backstory }).where(eq(users.id, target.id)).returning();
      await audit(admin.id, 'backstory_edit', target);
      return userRow(updated!);
    });

    app.put('/admin/api/users/:id/discord', async (req) => {
      const { user: admin } = await requireAdmin(req);
      const target = await findUserById(db, (req.params as { id: string }).id);
      if (!target) throw notFound('Пользователь не найден.');
      const discordId = parse(discordSchema, req.body).discordId || null;
      const [updated] = await db.update(users).set({ discordId }).where(eq(users.id, target.id)).returning();
      await audit(admin.id, 'discord_edit', target, { discordId });
      return userRow(updated!);
    });

    // For a player who can't get the reset mail: the admin passes the link on by hand. The password stays unknown to the admin.
    app.post('/admin/api/users/:id/reset-link', async (req) => {
      const { user: admin } = await requireAdmin(req);
      const target = await findUserById(db, (req.params as { id: string }).id);
      if (!target) throw notFound('Пользователь не найден.');
      // The link sets a new password, so for another admin it would be a takeover.
      if (target.isAdmin && target.id !== admin.id) throw forbidden('Пароль другого администратора сбросить нельзя.');
      const token = await createEmailToken(db, target.id, 'reset');
      await audit(admin.id, 'reset_link', target);
      return { url: `${config.publicUrl}/reset?token=${token}` };
    });

    app.post('/admin/api/users/:id/backstory-review', async (req) => {
      const { user: admin } = await requireAdmin(req);
      const target = await findUserById(db, (req.params as { id: string }).id);
      if (!target) throw notFound('Пользователь не найден.');
      const { decision, reason } = parse(reviewBody, req.body);
      if (target.backstoryStatus === 'none') throw badRequest('Игрок ещё не заполнил квенту.');
      if (decision === 'reject' && !reason) throw badRequest('Укажите причину отказа: игрок увидит её в лаунчере.');
      const [updated] = await db
        .update(users)
        .set(decision === 'approve' ? { backstoryStatus: 'approved', backstoryReview: null } : { backstoryStatus: 'rejected', backstoryReview: reason })
        .where(eq(users.id, target.id))
        .returning();
      await audit(admin.id, decision === 'approve' ? 'backstory_approve' : 'backstory_reject', target, reason ? { reason } : {});
      const imgs = await db.select({ id: backstoryImages.id }).from(backstoryImages).where(eq(backstoryImages.userId, target.id));
      return userRow(updated!, imgs.map((i) => i.id));
    });

    app.get('/admin/api/images/:id', async (req, reply) => {
      await requireAdmin(req);
      const id = Number((req.params as { id: string }).id);
      const [img] = Number.isInteger(id) ? await db.select().from(backstoryImages).where(eq(backstoryImages.id, id)).limit(1) : [];
      if (!img) throw notFound('Изображение не найдено.');
      return reply
        .header('Content-Type', img.mime)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'")
        .header('Cache-Control', 'private, max-age=3600')
        .send(img.data);
    });

    app.get('/admin/api/news', async (req) => {
      await requireAdmin(req);
      const rows = await db.select().from(news).orderBy(desc(news.createdAt)).limit(100);
      return rows.map((r) => ({ id: r.id, title: r.title, body: r.body, createdAt: r.createdAt.toISOString() }));
    });

    app.post('/admin/api/news', async (req, reply) => {
      const { user: admin } = await requireAdmin(req);
      const body = parse(newsBody, req.body);
      const [item] = await db.insert(news).values({ ...body, authorId: admin.id }).returning();
      await audit(admin.id, 'news_create', null, { newsId: item!.id, title: item!.title });
      return reply.status(201).send({ id: item!.id, title: item!.title, body: item!.body, createdAt: item!.createdAt.toISOString() });
    });

    app.delete('/admin/api/news/:id', async (req, reply) => {
      const { user: admin } = await requireAdmin(req);
      const id = Number((req.params as { id: string }).id);
      if (!Number.isInteger(id)) throw notFound();
      const [item] = await db.delete(news).where(eq(news.id, id)).returning();
      if (!item) throw notFound('Новость не найдена.');
      await audit(admin.id, 'news_delete', null, { newsId: id, title: item.title });
      return reply.status(204).send();
    });

    app.get('/admin/api/audit', async (req) => {
      await requireAdmin(req);
      const rows = await db
        .select({
          id: auditLog.id,
          action: auditLog.action,
          details: auditLog.details,
          createdAt: auditLog.createdAt,
          admin: sql<string | null>`(select ${users.username} from ${users} where ${users.id} = ${auditLog.adminId})`,
        })
        .from(auditLog)
        .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
        .limit(200);
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  };
}
