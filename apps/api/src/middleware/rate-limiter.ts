import crypto from 'crypto';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { getAuthSecret, getPlatformSettings } from '@gami/database';
import { getRedisConnection } from '@gami/queue';
import { isInternalCall } from '../public/internal-call.js';

/**
 * Adds `weight` to a counter that expires. The expiry is set before the count, in one transaction, so a
 * counter can never be left behind without one and block someone for good.
 */
export async function countWithExpiry(
  redis: ReturnType<typeof getRedisConnection>,
  key: string,
  windowSeconds: number,
  weight = 1
): Promise<number> {
  const results = await redis.multi().set(key, 0, 'EX', windowSeconds, 'NX').incrby(key, weight).exec();
  const [error, value] = results?.[1] ?? [new Error('Redis did not answer'), null];
  if (error) throw error;
  return Number(value);
}

/**
 * Computes sliding-window count across the previous and current fixed buckets so boundary
 * spikes cannot double the effective rate limit.
 */
async function slidingWindowCount(
  redis: ReturnType<typeof getRedisConnection>,
  prefix: string,
  windowSeconds: number,
  weight = 1
): Promise<{ count: number; bucket: number; elapsedSeconds: number }> {
  const nowSec = Date.now() / 1000;
  const bucket = Math.floor(nowSec / windowSeconds);
  const elapsedSeconds = nowSec - bucket * windowSeconds;
  const prevWeight = Math.max(0, (windowSeconds - elapsedSeconds) / windowSeconds);

  const currKey = `ratelimit:${prefix}:${bucket}`;
  const prevKey = `ratelimit:${prefix}:${bucket - 1}`;

  const [currCount, prevRaw] = await Promise.all([
    countWithExpiry(redis, currKey, windowSeconds * 2, weight),
    redis.get(prevKey),
  ]);
  const prevCount = prevRaw ? Number(prevRaw) || 0 : 0;
  return {
    count: Math.floor(prevCount * prevWeight) + currCount,
    bucket,
    elapsedSeconds,
  };
}

/**
 * Counts a hit against a named limit and reports whether it is still within the limit.
 * Fails open if Redis is down, because losing the limiter must not take the API down.
 */
export async function consumeRateLimit(
  name: string,
  max: number,
  windowSeconds: number,
  weight = 1
): Promise<boolean> {
  try {
    const redis = getRedisConnection();
    const key = `ratelimit:${name}`;
    return (await countWithExpiry(redis, key, windowSeconds, weight)) <= max;
  } catch {
    return true;
  }
}

async function consumeSlidingRateLimit(
  prefix: string,
  max: number,
  windowSeconds: number,
  weight = 1
): Promise<{ allowed: boolean; count: number; retryAfter: number }> {
  try {
    const redis = getRedisConnection();
    const { count, elapsedSeconds } = await slidingWindowCount(redis, prefix, windowSeconds, weight);
    return {
      allowed: count <= max,
      count,
      retryAfter: Math.max(1, Math.ceil(windowSeconds - elapsedSeconds)),
    };
  } catch {
    return { allowed: true, count: 0, retryAfter: windowSeconds };
  }
}

/**
 * A ceiling for one caller: an API key, or one player's tokens. It sits under the limit per
 * address, so a single key or player cannot use up what an address is allowed. Returns false after
 * answering 429.
 */
export async function checkCallerRateLimit(reply: FastifyReply, kind: 'key' | 'player', id: string): Promise<boolean> {
  // Tests share a few keys across many calls, so they opt in by setting the limit.
  const variable = kind === 'key' ? 'RATE_LIMIT_KEY_MAX' : 'RATE_LIMIT_PLAYER_MAX';
  if (process.env['NODE_ENV'] === 'test' && !process.env[variable]) return true;

  const settings = await getPlatformSettings('rate_limits');
  const max = kind === 'key' ? settings.perApiKeyLimit : settings.perPlayerLimit;
  const windowSeconds = Math.ceil(settings.windowMs / 1000);
  const { allowed, retryAfter } = await consumeSlidingRateLimit(`${kind}:${id}`, max, windowSeconds);
  if (allowed) return true;

  const message = kind === 'key' ? 'Too many requests with this API key' : 'Too many requests for this user';
  reply.header('Retry-After', retryAfter);
  await reply.status(429).send({ error: { code: 'TOO_MANY_REQUESTS', message }, message, code: 'TOO_MANY_REQUESTS' });
  return false;
}

const IP_LIMIT_EXEMPT_ROUTES = new Set(['/health', '/ready', '/metrics']);

export function extractSessionLimitKey(request: FastifyRequest): string | null {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const match = cookieHeader.match(/(?:^|;\s*)(?:__Secure-|__Host-)?better-auth\.session_token=([^;]+)/);
  if (!match?.[1]) return null;

  let raw = match[1].trim();
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    raw = raw.slice(1, -1);
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }

  // Better Auth / better-call signs cookies as `<token>.<base64-hmac-sha256>` (44 chars ending with '=').
  const dotIdx = decoded.lastIndexOf('.');
  if (dotIdx < 1) return null;
  const signedValue = decoded.slice(0, dotIdx);
  const signature = decoded.slice(dotIdx + 1);
  if (signature.length !== 44 || !signature.endsWith('=')) return null;

  const expected = crypto
    .createHmac('sha256', getAuthSecret())
    .update(signedValue)
    .digest('base64');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  const hash = crypto.createHash('sha256').update(signedValue).digest('hex').slice(0, 16);
  return `session:${hash}`;
}

/** Global per-IP (or per-session for dashboard proxy) ceiling that sits above per-project limits. */
export async function ipRateLimitHook(request: FastifyRequest, reply: FastifyReply) {
  if (process.env['NODE_ENV'] === 'test' && !process.env['RATE_LIMIT_IP_MAX']) return;
  const path = request.url.split('?')[0] ?? '';
  if (IP_LIMIT_EXEMPT_ROUTES.has(path)) return;
  // The /v1 gateway calls the project route inside this process. The outer request was already counted.
  if (isInternalCall(request)) return;

  const { perIpLimit: max, windowMs } = await getPlatformSettings('rate_limits');
  const windowSeconds = Math.ceil(windowMs / 1000);
  // Key authenticated dashboard proxy calls by session hash so team members don't collide on one container IP.
  const subject = (!request.headers['x-api-key'] && extractSessionLimitKey(request)) || `ip:${request.ip}`;

  const { allowed, retryAfter } = await consumeSlidingRateLimit(subject, max, windowSeconds);
  if (!allowed) {
    reply.header('Retry-After', retryAfter);
    return reply.status(429).send({
      error: {
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many requests from this address',
        requestId: (request as FastifyRequest & { requestId?: string }).requestId,
      },
      message: 'Too many requests from this address',
      code: 'TOO_MANY_REQUESTS',
    });
  }
}

/**
 * An organization's own ceiling on event requests per project per minute, set by the platform
 * administrator. It sits under the instance-wide limit. Fails open if Redis is down, like the rest.
 */
export async function checkPolicyRateLimit(
  request: FastifyRequest,
  reply: FastifyReply,
  projectId: string,
  perMinute: number | null,
  weight = 1
): Promise<boolean> {
  if (!perMinute) return true;
  try {
    const redis = getRedisConnection();
    const { count, elapsedSeconds } = await slidingWindowCount(redis, `policy:${projectId}`, 60, weight);
    if (count > perMinute) {
      const retryAfter = Math.max(1, Math.ceil(60 - elapsedSeconds));
      const message = `This organization may send at most ${perMinute} event requests a minute per project`;
      reply.header('Retry-After', retryAfter);
      reply.status(429).send({
        error: { code: 'TOO_MANY_REQUESTS', message },
        code: 'TOO_MANY_REQUESTS',
        message,
      });
      return false;
    }
  } catch (err: unknown) {
    request.log.warn({ err }, '[RateLimiter] Redis unavailable for the organization limit, failing open');
  }
  return true;
}

export async function checkRateLimit(
  request: FastifyRequest,
  reply: FastifyReply,
  projectId: string,
  weight = 1
): Promise<boolean> {
  const { perProjectLimit: maxRequests, windowMs } = await getPlatformSettings('rate_limits');
  const windowSeconds = Math.ceil(windowMs / 1000);

  try {
    const redis = getRedisConnection();
    const { count, bucket, elapsedSeconds } = await slidingWindowCount(
      redis,
      `project:${projectId}`,
      windowSeconds,
      weight
    );

    const remaining = Math.max(0, maxRequests - count);
    const resetTime = (bucket + 1) * windowSeconds;

    reply.header('X-RateLimit-Limit', maxRequests);
    reply.header('X-RateLimit-Remaining', remaining);
    reply.header('X-RateLimit-Reset', resetTime);

    if (count > maxRequests) {
      const retryAfter = Math.max(1, Math.ceil(windowSeconds - elapsedSeconds));
      const message = `Rate limit of ${maxRequests} requests per ${windowSeconds}s exceeded`;
      reply.header('Retry-After', retryAfter);
      reply.status(429).send({
        error: { code: 'TOO_MANY_REQUESTS', message },
        code: 'TOO_MANY_REQUESTS',
        message,
      });
      return false;
    }
  } catch (err: unknown) {
    // FAIL-OPEN: If Redis is unavailable, allow the request to proceed to PostgreSQL outbox
    request.log.warn(
      { err },
      '[RateLimiter] Redis unavailable — failing open to ensure event acceptance'
    );
  }

  return true;
}
