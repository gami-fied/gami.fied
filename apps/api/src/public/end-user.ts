import crypto, { createHmac, timingSafeEqual } from 'crypto';
import {
  achievements,
  challenges,
  db,
  endUsers,
  featuresFor,
  getAuthSecret,
  organizations,
  policyFor,
  levels,
  notifications,
  currencies,
  projects,
  pushDevices,
  integrations,
  redemptions,
  rewards,
  streakDefinitions,
  userAchievements,
  userStreaks,
  userChallengeProgress,
  userXpBalances,
} from '@gami/database';
import { periodEnd, periodKey, type ChallengeRecurrence, type ChallengeStep } from '@gami/challenges';
import { walletBalances } from '@gami/rewards';
import { localeFromHeader, normalizeLocale } from '@gami/database';
import { publishRealtime } from '@gami/queue';
import { isPushEndpoint } from '@gami/integrations';
import { getLeaderboard, getUserRank, isSegmentField, segmentWhere, usersWhere, type LeaderboardPeriod } from '@gami/leaderboards';
import { calculateLevel, streakStatus, type StreakCadence } from '@gami/progression';
import { and, count, desc, eq, isNull, lt, or, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hasScope } from '../authorization/permissions.js';
import { featureDisabledBody, featureForPlayerPath } from '../authorization/features.js';
import { ipAllowed } from '../authorization/index.js';
import { checkCallerRateLimit } from '../middleware/rate-limiter.js';
import { authenticateApiKey } from '../services/api-key.service.js';
import { loadAchievementProgress } from '../achievements/progress.js';
import { redeemReward, StoreError } from '../store/redeem.js';
import { friendCircle } from '../leaderboards/index.js';
import { NOTHING_WORN, wornBy } from '../mechanics/cosmetics.js';
import { lockedChallengeIds } from '@gami/rewards';
import { loadSegmentFilter } from '../segments/index.js';
import { MAX_STREAMS_PER_PROCESS, MAX_STREAMS_PER_USER, realtimeHub, startPlayerStream } from '../realtime/index.js';

const TOKEN_PREFIX = 'geu_';
const DEFAULT_TOKEN_SECONDS = 900;
const MAX_TOKEN_SECONDS = 3600;

interface EndUserContext {
  projectId: string;
  userId: string;
  /** Whether the token may change things for its player, such as buying a reward or adding a friend. */
  canWrite: boolean;
  /** The player's token version when the token was made. */
  tokenVersion: number;
}

export type EndUserAccess = 'read' | 'write';

const createTokenSchema = z.object({
  userId: z.string().min(1).max(128),
  expiresInSeconds: z.number().int().min(60).max(MAX_TOKEN_SECONDS).default(DEFAULT_TOKEN_SECONDS),
  /** `read` only reads the player's data. `write` also lets the player spend points, add friends and register a device. */
  access: z.enum(['read', 'write']).default('read'),
});

function sign(payload: string): string {
  return createHmac('sha256', getAuthSecret()).update(`end-user:${payload}`).digest('base64url');
}

export function createEndUserToken(context: { projectId: string; userId: string; access?: EndUserAccess; tokenVersion?: number }, expiresAt: Date): string {
  const claims = [context.projectId, context.userId, Math.floor(expiresAt.getTime() / 1000), context.access === 'write' ? 'w' : 'r', context.tokenVersion ?? 0];
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${TOKEN_PREFIX}${payload}.${sign(payload)}`;
}

export function verifyEndUserToken(token: string): EndUserContext | null {
  if (!token.startsWith(TOKEN_PREFIX)) return null;

  const [payload, signature] = token.slice(TOKEN_PREFIX.length).split('.');
  if (!payload || !signature) return null;

  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  // Tokens made before the access claim existed have three parts, and only read.
  const [projectId, userId, expiry, access, tokenVersion] = JSON.parse(
    Buffer.from(payload, 'base64url').toString()
  ) as [string, string, number, string?, number?];
  return expiry * 1000 > Date.now() ? { projectId, userId, canWrite: access === 'w', tokenVersion: tokenVersion ?? 0 } : null;
}

/**
 * A token acts for one player only. It reads their data, and changes things for them only when
 * it was created with `access: "write"`. A project's allowlist also limits which sites can use it.
 */
export async function authenticateEndUser(
  request: FastifyRequest,
  reply: FastifyReply,
  /** `allowReadToken` lets a read-only token through on a route that changes nothing of value, such as marking a notification read. */
  options: { allowReadToken?: boolean } = {}
): Promise<EndUserContext | null> {
  const header = request.headers.authorization ?? '';
  const context = header.startsWith('Bearer ') ? verifyEndUserToken(header.slice(7)) : null;
  if (!context) {
    await reply
      .status(401)
      .send({ code: 'UNAUTHORIZED', message: 'A valid end-user token is required' });
    return null;
  }

  const [project] = await db
    .select({ allowedOrigins: projects.allowedOrigins, organizationId: projects.organizationId, orgStatus: organizations.status })
    .from(projects)
    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
    .where(eq(projects.id, context.projectId));
  if (!project || project.orgStatus === 'suspended') {
    await reply.status(403).send({ code: 'FORBIDDEN', message: 'Organization account is suspended' });
    return null;
  }

  const feature = featureForPlayerPath(request.url);
  if (feature && !(await featuresFor(project.organizationId))[feature]) {
    await reply.status(403).send(featureDisabledBody(feature));
    return null;
  }

  const origin = request.headers.origin;
  const allowed = (project.allowedOrigins ?? []) as string[];
  // The administrator can require every project to list its sites before players can use tokens.
  if (allowed.length === 0 && (await policyFor(project.organizationId)).requireAllowedOrigins) {
    await reply.status(403).send({ code: 'ORIGINS_REQUIRED', message: 'This project must list the sites allowed to use player tokens' });
    return null;
  }
  if (origin && allowed.length > 0 && !allowed.includes(origin)) {
    await reply
      .status(403)
      .send({ code: 'ORIGIN_NOT_ALLOWED', message: 'This site is not allowed for this project' });
    return null;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD' && !context.canWrite && !options.allowReadToken) {
    await reply.status(403).send({
      code: 'TOKEN_READ_ONLY',
      message: 'This token can only read. Create it with access "write" to let the player make changes.',
    });
    return null;
  }

  // A token is good for up to an hour, so the player is checked on every call, not only when it was made.
  const [player] = await db
    .select({ active: endUsers.active, tokenVersion: endUsers.tokenVersion, locale: endUsers.locale })
    .from(endUsers)
    .where(and(eq(endUsers.id, context.userId), eq(endUsers.projectId, context.projectId)));
  if (!player) {
    await reply.status(404).send({ code: 'NOT_FOUND', message: 'User not found' });
    return null;
  }
  if (!player.active) {
    await reply.status(403).send({ code: 'USER_DEACTIVATED', message: 'This user is deactivated' });
    return null;
  }
  // Your server ended this player's tokens, for example when they signed out.
  if (player.tokenVersion !== context.tokenVersion) {
    await reply.status(401).send({ code: 'TOKEN_REVOKED', message: 'This token has been ended. Create a new one.' });
    return null;
  }
  if (!(await checkCallerRateLimit(reply, 'player', context.userId))) return null;

  // The language for this answer: asked for in the address, saved on the player, or the browser's own.
  const asked = (request.query as { locale?: unknown } | undefined)?.locale;
  request.playerLocale = {
    projectId: context.projectId,
    organizationId: project.organizationId,
    locale: normalizeLocale(asked) ?? player.locale ?? localeFromHeader(request.headers['accept-language']),
  };

  return context;
}

export async function endUserRoutes(fastify: FastifyInstance) {
  fastify.post('/v1/end-user-tokens', async (request, reply) => {
    const auth = await authenticateApiKey(String(request.headers['x-api-key'] ?? ''));
    if (!auth) {
      return reply
        .status(401)
        .send({ code: 'UNAUTHORIZED', message: 'A valid x-api-key header is required' });
    }
    if (auth.isSuspended) {
      return reply
        .status(403)
        .send({ code: 'FORBIDDEN', message: 'Organization account is suspended' });
    }
    if (!hasScope((auth.key.scopes as string[]) ?? [], 'users:write')) {
      return reply
        .status(403)
        .send({ code: 'FORBIDDEN', message: 'API key lacks required scope "users:write"' });
    }
    if (!ipAllowed(request.ip, (await policyFor(auth.project.organizationId)).apiIpAllowlist)) {
      return reply.status(403).send({ code: 'IP_NOT_ALLOWED', message: 'This API key cannot be used from this address' });
    }
    if (!(await checkCallerRateLimit(reply, 'key', auth.key.id))) return;

    const parsed = createTokenSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        code: 'BAD_REQUEST',
        message: 'Invalid token request',
        details: parsed.error.format(),
      });
    }

    const { userId, expiresInSeconds, access } = parsed.data;
    const [user] = await db
      .select({ id: endUsers.id, active: endUsers.active, tokenVersion: endUsers.tokenVersion })
      .from(endUsers)
      .where(
        and(
          eq(endUsers.projectId, auth.project.id),
          or(eq(endUsers.id, userId), eq(endUsers.externalId, userId))
        )
      );
    if (!user?.active) {
      return reply.status(404).send({ code: 'NOT_FOUND', message: 'User not found' });
    }

    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    const token = createEndUserToken({ projectId: auth.project.id, userId: user.id, access, tokenVersion: user.tokenVersion }, expiresAt);
    return reply.status(201).send({ token, expiresAt, access });
  });

  fastify.get('/v1/me', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    const { projectId, userId } = context;

    const [[user], [balance], projectLevels] = await Promise.all([
      db
        .select({ externalId: endUsers.externalId, name: endUsers.name, locale: endUsers.locale })
        .from(endUsers)
        .where(and(eq(endUsers.id, userId), eq(endUsers.projectId, projectId))),
      db
        .select({ totalXp: userXpBalances.totalXp })
        .from(userXpBalances)
        .where(and(eq(userXpBalances.userId, userId), eq(userXpBalances.projectId, projectId))),
      db
        .select()
        .from(levels)
        .where(and(eq(levels.projectId, projectId), eq(levels.enabled, true))),
    ]);
    if (!user) return reply.status(404).send({ code: 'NOT_FOUND', message: 'User not found' });

    const totalXp = balance?.totalXp ?? 0;
    const level = projectLevels.length > 0 ? calculateLevel(totalXp, projectLevels) : null;
    const worn = (await wornBy(projectId, [userId])).get(userId) ?? NOTHING_WORN;
    return reply.send({
      externalId: user.externalId,
      name: user.name,
      locale: user.locale,
      cosmetics: worn,
      totalXp,
      level: level && { number: level.level, name: level.name },
      xpToNextLevel: level?.xpToNextLevel ?? null,
      progressPercent: level?.progressPercent ?? null,
    });
  });

  // The player's language, for the text they read and the notifications and emails they are sent.
  fastify.post<{ Body: { locale?: unknown } }>('/v1/me/locale', async (request, reply) => {
    const context = await authenticateEndUser(request, reply, { allowReadToken: true });
    if (!context) return;
    const raw = request.body?.locale;
    const locale = raw === null || raw === '' ? null : normalizeLocale(raw);
    if (raw !== null && raw !== '' && !locale) {
      return reply.status(400).send({ code: 'BAD_REQUEST', message: 'Send a language tag such as fr or pt-BR, or null to clear it' });
    }
    await db.update(endUsers).set({ locale, updatedAt: new Date() }).where(and(eq(endUsers.id, context.userId), eq(endUsers.projectId, context.projectId)));
    return reply.send({ locale });
  });

  fastify.get('/v1/me/achievements', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    const data = await db
      .select({
        key: achievements.key,
        name: achievements.name,
        description: achievements.description,
        iconUrl: achievements.iconUrl,
        awardedAt: userAchievements.awardedAt,
      })
      .from(userAchievements)
      .innerJoin(achievements, eq(userAchievements.achievementId, achievements.id))
      .where(
        and(
          eq(userAchievements.projectId, context.projectId),
          eq(userAchievements.userId, context.userId)
        )
      )
      .orderBy(desc(userAchievements.awardedAt));
    return reply.send({ data });
  });

  // A live stream of this player's notifications and XP. Browsers' EventSource cannot send an
  // Authorization header, so the short-lived token may also come as ?access_token=.
  fastify.get<{ Querystring: { access_token?: string } }>('/v1/me/stream', async (request, reply) => {
    const queryToken = request.query.access_token;
    if (queryToken && !request.headers.authorization) {
      request.headers.authorization = `Bearer ${queryToken}`;
    }
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    if (realtimeHub.count() >= MAX_STREAMS_PER_PROCESS || realtimeHub.count(context.userId) >= MAX_STREAMS_PER_USER) {
      return reply.status(429).send({ code: 'TOO_MANY_STREAMS', message: 'Too many live connections for this user' });
    }
    startPlayerStream(request, reply, context);
  });

  fastify.get('/v1/me/wallets', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    const list = await db.select().from(currencies).where(and(eq(currencies.projectId, context.projectId), eq(currencies.enabled, true))).orderBy(currencies.createdAt);
    const balances = await walletBalances(db, context.projectId, context.userId);
    const data = list.map((currency) => ({
      currency: currency.key,
      name: currency.name,
      symbol: currency.symbol,
      balance: balances.get(currency.id) ?? 0,
    }));
    return reply.send({ data });
  });

  // The catalogue, with what this player can afford, so a store screen needs one call.
  fastify.get('/v1/me/rewards', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    const list = await db
      .select({ reward: rewards, currencyKey: currencies.key, currencyName: currencies.name, symbol: currencies.symbol })
      .from(rewards)
      .innerJoin(currencies, eq(currencies.id, rewards.currencyId))
      .where(and(eq(rewards.projectId, context.projectId), eq(rewards.enabled, true), eq(currencies.enabled, true)))
      .orderBy(rewards.cost, rewards.id);
    const balances = await walletBalances(db, context.projectId, context.userId);
    const data = list.map(({ reward, currencyKey, currencyName, symbol }) => ({
      key: reward.key,
      name: reward.name,
      description: reward.description,
      imageUrl: reward.imageUrl,
      currency: currencyKey,
      currencyName,
      currencySymbol: symbol,
      cost: reward.cost,
      inStock: reward.stock === null || reward.stock > 0,
      affordable: (balances.get(reward.currencyId) ?? 0) >= reward.cost,
    }));
    return reply.send({ data });
  });

  fastify.post<{ Params: { rewardKey: string }; Body: { idempotencyKey?: string } }>('/v1/me/rewards/:rewardKey/redeem', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    try {
      const { redemption, duplicate } = await redeemReward({
        projectId: context.projectId,
        user: context.userId,
        rewardKey: request.params.rewardKey,
        idempotencyKey: typeof request.body?.idempotencyKey === 'string' ? request.body.idempotencyKey.slice(0, 128) : undefined,
      });
      return reply.status(duplicate ? 200 : 201).send({ id: redemption.id, reward: redemption.rewardName, cost: redemption.cost, status: redemption.status, code: redemption.code, duplicate });
    } catch (err) {
      if (err instanceof StoreError) return reply.status(err.status).send({ code: err.code, message: err.message });
      throw err;
    }
  });

  fastify.get('/v1/me/redemptions', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    const data = await db
      .select({ id: redemptions.id, reward: redemptions.rewardName, cost: redemptions.cost, status: redemptions.status, code: redemptions.code, createdAt: redemptions.createdAt })
      .from(redemptions)
      .where(and(eq(redemptions.projectId, context.projectId), eq(redemptions.userId, context.userId)))
      .orderBy(desc(redemptions.createdAt))
      .limit(50);
    return reply.send({ data });
  });

  // The key a browser subscribes with. It is the public half of the project's key pair, so it is safe to hand out.
  fastify.get('/v1/me/push/web-key', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    const rows = await db
      .select({ config: integrations.config })
      .from(integrations)
      .where(and(eq(integrations.projectId, context.projectId), eq(integrations.provider, 'webpush'), eq(integrations.enabled, true)));
    const publicKey = rows.map((row) => (row.config as Record<string, unknown> | null)?.['vapidPublicKey']).find((key): key is string => typeof key === 'string');
    if (!publicKey) return reply.status(404).send({ code: 'WEB_PUSH_NOT_SET_UP', message: 'This project has no web push integration' });
    return reply.send({ publicKey });
  });

  // Phones and browsers register themselves here so the server can send them push notifications.
  const deviceSchema = z.union([
    z.object({ token: z.string().min(16).max(4096), platform: z.enum(['ios', 'android']) }),
    z.object({
      platform: z.literal('web'),
      // What `PushSubscription.toJSON()` gives in a browser.
      subscription: z.object({ endpoint: z.string().url().max(2048), keys: z.object({ p256dh: z.string().min(80).max(100), auth: z.string().min(16).max(40) }) }),
    }),
  ]);

  fastify.post('/v1/me/devices', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    const parsed = deviceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ code: 'BAD_REQUEST', message: 'Send a device token and a platform of ios or android, or a browser subscription with platform web' });
    }
    const device = parsed.data;
    // The server sends requests to a browser's push address, so it must be a real push service.
    if (device.platform === 'web' && !isPushEndpoint(device.subscription.endpoint)) {
      return reply.status(400).send({ code: 'PUSH_ENDPOINT_NOT_ALLOWED', message: 'That subscription does not point at a browser push service' });
    }
    const token = device.platform === 'web' ? device.subscription.endpoint : device.token;
    const keys = device.platform === 'web' ? device.subscription.keys : null;

    // A device belongs to one player. If it changed hands, it follows the new signed-in player.
    await db
      .insert(pushDevices)
      .values({ id: `pdv_${crypto.randomUUID()}`, projectId: context.projectId, userId: context.userId, platform: device.platform, token, keys })
      .onConflictDoUpdate({
        target: [pushDevices.projectId, pushDevices.token],
        set: { userId: context.userId, platform: device.platform, keys, active: true, lastSeenAt: new Date() },
      });
    return reply.status(201).send({ registered: true });
  });

  const removeDevice = (context: EndUserContext, token: string) =>
    db.delete(pushDevices).where(and(eq(pushDevices.projectId, context.projectId), eq(pushDevices.userId, context.userId), eq(pushDevices.token, token)));

  fastify.delete<{ Params: { token: string } }>('/v1/me/devices/:token', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    await removeDevice(context, request.params.token);
    return reply.send({ removed: true });
  });

  // The same, with the token in the body. A browser's push address, and many phone tokens, are too long for a path.
  fastify.post<{ Body: { token?: unknown } }>('/v1/me/devices/remove', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    const token = request.body?.token;
    if (typeof token !== 'string' || token.length < 16 || token.length > 4096) {
      return reply.status(400).send({ code: 'BAD_REQUEST', message: 'Send the device token, or the browser subscription\'s endpoint, as { "token": "..." }' });
    }
    await removeDevice(context, token);
    return reply.send({ removed: true });
  });

  fastify.get('/v1/me/achievements/progress', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    // Players never see a secret achievement, or how close they are to it, until they earn it.
    const entries = await loadAchievementProgress(context.projectId, context.userId, { includeHidden: false });
    const data = entries.map((entry) => ({
      key: entry.key,
      name: entry.name,
      description: entry.description,
      iconUrl: entry.iconUrl,
      earned: entry.earned,
      tier: entry.tier,
      tierCount: entry.tierCount,
      tierName: entry.tierName,
      value: entry.value,
      nextTarget: entry.nextTarget,
      fraction: entry.fraction,
      complete: entry.complete,
    }));
    return reply.send({ data });
  });

  fastify.get('/v1/me/streaks', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    const [definitions, states, [user]] = await Promise.all([
      db
        .select()
        .from(streakDefinitions)
        .where(and(eq(streakDefinitions.projectId, context.projectId), eq(streakDefinitions.enabled, true)))
        .orderBy(streakDefinitions.createdAt, streakDefinitions.id),
      db
        .select()
        .from(userStreaks)
        .where(and(eq(userStreaks.projectId, context.projectId), eq(userStreaks.userId, context.userId))),
      db.select({ id: endUsers.id }).from(endUsers).where(eq(endUsers.id, context.userId)),
    ]);
    if (!user) return reply.status(404).send({ code: 'NOT_FOUND', message: 'User not found' });

    const byDefinition = new Map(states.map((state) => [state.definitionId, state]));
    const now = new Date();
    const data = definitions.map((definition) => {
      const row = byDefinition.get(definition.id);
      const zone = row?.timeZone ?? definition.timeZone;
      const status = row
        ? streakStatus(
            { current: row.current, longest: row.longest, lastPeriod: row.lastPeriod, freezes: row.freezes },
            now,
            {
              cadence: definition.cadence as StreakCadence,
              timeZone: definition.timeZone,
              freezeEvery: definition.freezeEvery,
              maxFreezes: definition.maxFreezes,
            },
            zone
          )
        : { alive: false, atRisk: false, current: 0 };
      return {
        key: definition.key,
        name: definition.name,
        cadence: definition.cadence,
        current: status.current,
        longest: row?.longest ?? 0,
        freezes: row?.freezes ?? 0,
        atRisk: status.atRisk,
        timeZone: zone,
        lastActivityAt: row?.lastActivityAt ?? null,
      };
    });
    return reply.send({ data });
  });

  fastify.get('/v1/me/challenges', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    // Open challenges, started or not, so a daily quest shows up before the player begins it.
    const now = new Date();
    const [open, rows, locked] = await Promise.all([
      db
        .select()
        .from(challenges)
        .where(and(eq(challenges.projectId, context.projectId), eq(challenges.enabled, true)))
        .orderBy(challenges.createdAt, challenges.id),
      db
        .select()
        .from(userChallengeProgress)
        .where(
          and(
            eq(userChallengeProgress.projectId, context.projectId),
            eq(userChallengeProgress.userId, context.userId)
          )
        ),
      lockedChallengeIds(context.projectId, context.userId),
    ]);

    const data = open
      .filter((challenge) => !(challenge.startAt && challenge.startAt > now) && !(challenge.endAt && challenge.endAt <= now))
      .map((challenge) => {
        const recurrence = challenge.recurrence as ChallengeRecurrence | null;
        const period = periodKey(recurrence, now);
        const current = rows.find((row) => row.challengeId === challenge.id && row.periodKey === period);
        const progress = current?.progress ?? 0;
        const steps = (challenge.steps as ChallengeStep[] | null) ?? null;
        return {
          key: challenge.key,
          name: challenge.name,
          description: challenge.description,
          iconUrl: challenge.iconUrl,
          type: challenge.type,
          recurrence,
          target: challenge.target,
          progress,
          completed: current?.completed ?? false,
          /** True for a step of a journey whose earlier steps are not finished. Events do not count yet. */
          locked: locked.has(challenge.id),
          periodEndsAt: recurrence ? periodEnd(recurrence, now) : challenge.endAt,
          steps: steps?.map((step, index) => ({ name: step.name, done: index < progress })) ?? null,
        };
      });
    return reply.send({ data });
  });

  // The player's inbox: newest first, with what is unread. `before` pages back through older ones.
  fastify.get<{ Querystring: { unread?: string; limit?: string; before?: string } }>('/v1/me/notifications', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    const limit = Math.min(100, Math.max(1, Number(request.query.limit) || 50));
    const before = request.query.before ? new Date(request.query.before) : null;
    if (before && Number.isNaN(before.getTime())) {
      return reply.status(400).send({ code: 'BAD_REQUEST', message: '`before` must be a date, such as the createdAt of the last notification you have' });
    }
    const mine = and(eq(notifications.projectId, context.projectId), eq(notifications.userId, context.userId));

    const [rows, [unread]] = await Promise.all([
      db
        .select({
          id: notifications.id,
          type: notifications.type,
          title: notifications.title,
          message: notifications.message,
          readAt: notifications.readAt,
          createdAt: notifications.createdAt,
        })
        .from(notifications)
        .where(and(mine, request.query.unread === 'true' ? isNull(notifications.readAt) : undefined, before ? lt(notifications.createdAt, before) : undefined))
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(limit + 1),
      db.select({ total: count() }).from(notifications).where(and(mine, isNull(notifications.readAt))),
    ]);
    const data = rows.slice(0, limit).map((row) => ({ ...row, read: row.readAt !== null }));
    return reply.send({ data, unreadCount: unread?.total ?? 0, hasMore: rows.length > limit });
  });

  fastify.get('/v1/me/notifications/unread-count', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;
    const [unread] = await db
      .select({ total: count() })
      .from(notifications)
      .where(and(eq(notifications.projectId, context.projectId), eq(notifications.userId, context.userId), isNull(notifications.readAt)));
    return reply.send({ unreadCount: unread?.total ?? 0 });
  });

  // Reading a notification changes nothing of value, so a read-only token may do it.
  const markRead = async (context: EndUserContext, only?: string) => {
    const changed = await db
      .update(notifications)
      .set({ readAt: new Date(), updatedAt: new Date() })
      .where(and(eq(notifications.projectId, context.projectId), eq(notifications.userId, context.userId), isNull(notifications.readAt), only ? eq(notifications.id, only) : undefined))
      .returning({ id: notifications.id });
    const [unread] = await db
      .select({ total: count() })
      .from(notifications)
      .where(and(eq(notifications.projectId, context.projectId), eq(notifications.userId, context.userId), isNull(notifications.readAt)));
    // The player's other tabs and devices hear about it, so their unread counts follow.
    if (changed.length > 0) void publishRealtime({ projectId: context.projectId, userId: context.userId });
    return { marked: changed.length, unreadCount: unread?.total ?? 0 };
  };

  fastify.post('/v1/me/notifications/read-all', async (request, reply) => {
    const context = await authenticateEndUser(request, reply, { allowReadToken: true });
    if (!context) return;
    return reply.send(await markRead(context));
  });

  fastify.post<{ Params: { notificationId: string } }>('/v1/me/notifications/:notificationId/read', async (request, reply) => {
    const context = await authenticateEndUser(request, reply, { allowReadToken: true });
    if (!context) return;
    const [exists] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.id, request.params.notificationId), eq(notifications.projectId, context.projectId), eq(notifications.userId, context.userId)));
    // Someone else's notification answers the same as one that does not exist.
    if (!exists) return reply.status(404).send({ code: 'NOT_FOUND', message: 'Notification not found' });
    return reply.send(await markRead(context, exists.id));
  });

  // A board a player can be shown. It leaves out the project's own IDs and any email address.
  fastify.get<{ Querystring: { period?: string; limit?: string; scope?: string; segment?: string; sameAs?: string } }>('/v1/me/leaderboard', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    const periods = ['all_time', 'daily', 'weekly', 'monthly'];
    const period = (periods.includes(request.query.period ?? '') ? request.query.period : 'all_time') as LeaderboardPeriod;
    const limit = Math.min(50, Math.max(1, Number(request.query.limit) || 10));

    // `scope=friends` ranks the player and their friends. `segment` uses a saved segment's key.
    // `sameAs=metadata.country` ranks people who share the player's own value, such as their country.
    const filters: SQL[] = [];
    if (request.query.scope === 'friends') filters.push(usersWhere(await friendCircle(context.projectId, context.userId)));
    if (request.query.segment) {
      const segment = await loadSegmentFilter(context.projectId, request.query.segment);
      if (!segment) return reply.status(404).send({ code: 'NOT_FOUND', message: `There is no segment "${request.query.segment}"` });
      filters.push(segmentWhere(segment));
    }
    if (request.query.sameAs) {
      const field = request.query.sameAs;
      if (!field.startsWith('metadata.') || !isSegmentField(field)) {
        return reply.status(400).send({ code: 'BAD_REQUEST', message: 'sameAs must be a metadata field, such as metadata.country' });
      }
      const [me] = await db.select({ metadata: endUsers.metadata }).from(endUsers).where(eq(endUsers.id, context.userId));
      const own = field
        .slice('metadata.'.length)
        .split('.')
        .reduce<unknown>((value, part) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined), me?.metadata);
      if (own === undefined || own === null || typeof own === 'object') {
        return reply.send({ period, total: 0, entries: [], me: null });
      }
      filters.push(segmentWhere({ match: 'all', conditions: [{ field, operator: 'equals', value: String(own) }] }));
    }
    const filter = filters.length === 0 ? undefined : filters.length === 1 ? filters[0] : and(...filters);

    const [board, mine] = await Promise.all([
      getLeaderboard(context.projectId, { period, page: 1, limit, filter }),
      getUserRank(context.projectId, context.userId, { period, filter }),
    ]);

    const worn = await wornBy(context.projectId, [...board.entries.map((entry) => entry.userId), ...(mine.entry ? [mine.entry.userId] : [])]);
    const shape = (entry: { rank: number; name: string | null; avatarUrl: string | null; xp: number; levelName?: string; userId: string }) => ({
      rank: entry.rank,
      name: entry.name,
      avatarUrl: entry.avatarUrl,
      title: worn.get(entry.userId)?.title?.name ?? null,
      frameUrl: worn.get(entry.userId)?.frame?.imageUrl ?? null,
      xp: entry.xp,
      levelName: entry.levelName ?? null,
      isMe: entry.userId === context.userId,
    });

    return reply.send({
      period,
      total: board.total,
      entries: board.entries.map(shape),
      me: mine.entry ? shape(mine.entry) : null,
    });
  });

  fastify.get('/v1/me/rank', async (request, reply) => {
    const context = await authenticateEndUser(request, reply);
    if (!context) return;

    const { rank, totalUsers } = await getUserRank(context.projectId, context.userId);
    return reply.send({ rank, totalUsers });
  });
}
