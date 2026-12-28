import { projectAlertRoutes } from './projects/alerts.js';
import { errorFormatHook } from './middleware/error-format.js';
import { addUserResolution } from './middleware/resolve-user.js';
import { endUserRoutes } from './public/end-user.js';
import { publicApiRoutes } from './public/gateway.js';
import { startBackupScheduler } from './admin/backups/backup-scheduler.js';
import { unsubscribeRoutes } from './notifications/unsubscribe.js';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { defaultConfig, product, validateProductionConfig, createLogger } from '@gami/config';
import { checkDatabaseHealth, runMigrations } from '@gami/database';
import { checkRedisHealth } from '@gami/queue';
import Fastify from 'fastify';
import { achievementRoutes } from './achievements/index.js';
import { streakRoutes } from './streaks/index.js';
import { realtimeRoutes } from './realtime/index.js';
import { lifecycleRoutes } from './lifecycle/index.js';
import { ruleVersionRoutes } from './rules/versions.js';
import { xpPolicyRoutes } from './xp-policy/index.js';
import { storeRoutes } from './store/index.js';
import { boxRoutes } from './mechanics/boxes.js';
import { passRoutes } from './mechanics/passes.js';
import { teamRoutes } from './mechanics/teams.js';
import { cosmeticRoutes } from './mechanics/cosmetics.js';
import { leaderboardPrizeRoutes } from './mechanics/leaderboard-prizes.js';
import { journeyRoutes } from './mechanics/journeys.js';
import { endUserMechanicRoutes } from './public/end-user-mechanics.js';
import { localizePlayerResponse } from './public/localize.js';
import { translationRoutes } from './translations/index.js';
import { loadPlugins } from '@gami/rules/node';
import { segmentRoutes } from './segments/index.js';
import { leagueRoutes } from './engagement/leagues.js';
import { socialRoutes } from './engagement/social.js';
import { referralRoutes } from './engagement/referrals.js';
import { connectorRoutes } from './connectors/index.js';
import { environmentRoutes } from './environments/index.js';
import { designRoutes } from './environments/design.js';
import { pluginRoutes } from './plugins/index.js';
import { adminControlRoutes } from './admin/controls/index.js';
import { abuseRoutes } from './xp-policy/abuse.js';
import { projectFeatureRoutes } from './projects/features.js';
import { endUserSocialRoutes } from './public/end-user-social.js';
import { registerPushProviders } from '@gami/integrations';
import { adminAuditLogRoutes } from './admin/audit-logs/index.js';
import { adminBackupRoutes } from './admin/backups/index.js';
import { adminBootstrapRoutes } from './admin/bootstrap/index.js';
import { adminConfigRoutes } from './admin/config/index.js';
import { adminDiagnosticsRoutes } from './admin/diagnostics/index.js';
import { adminOrganizationRoutes } from './admin/organizations/index.js';
import { adminSecurityRoutes } from './admin/security/index.js';
import { adminSessionRoutes } from './admin/sessions/index.js';
import { adminSmtpRoutes } from './admin/smtp/index.js';
import { adminStorageRoutes } from './admin/storage/index.js';
import { adminSystemRoutes } from './admin/system/index.js';
import { apiKeyManagementRoutes } from './api-keys/index.js';
import { auditLogRoutes } from './audit-logs/index.js';
import { authRoutes } from './auth/index.js';
import { otpRoutes } from './auth/otp.js';
import { userProfileRoutes } from './user/profile.js';
import { challengeRoutes } from './challenges/index.js';
import { eventRoutes } from './events/index.js';
import { leaderboardRoutes } from './leaderboards/index.js';
import { levelRoutes } from './levels/index.js';
import { emailDeliveryRoutes } from './notifications/deliveries/index.js';
import { notificationRoutes } from './notifications/index.js';
import { notificationPreferenceRoutes } from './notifications/preferences/index.js';
import { organizationRoutes } from './organizations/index.js';
import { organizationDataRoutes } from './organizations/data.js';
import { projectOnboardingRoutes } from './projects/onboarding.js';
import { projectOverviewRoutes } from './projects/overview.js';
import { bootstrapRoutes } from './organizations/bootstrap.js';
import { projectRoutes } from './projects/index.js';
import { ruleRoutes } from './rules/index.js';
import { systemObservabilityRoutes } from './system/index.js';
import { UNMATCHED_ROUTE, processMetrics } from './system/metrics-collector.js';
import { metricsRoutes } from './system/prometheus.js';
import { integrationRoutes } from './integrations/index.js';
import { userRoutes } from './users/index.js';
import { webhookRoutes } from './webhooks/index.js';
import { xpRoutes } from './xp/index.js';

const log = createLogger('API');

import fs from 'fs';
import { isIP } from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { analyticsRoutes } from './analytics/index.js';
import { demoRoutes } from './demo/index.js';
import { globalErrorHandler } from './middleware/error-handler.js';
import { ipRateLimitHook } from './middleware/rate-limiter.js';
import { redactUrl, requestTracingHook } from './middleware/request-tracing.js';

/**
 * Reads `TRUST_PROXY`. `true` trusts every proxy in the chain, a number trusts that many proxies
 * in front of the API, and a list of addresses or ranges trusts only those. Anything else trusts none.
 */
export function trustProxySetting(value: string | undefined): boolean | number | string {
  const setting = (value ?? '').trim();
  if (setting === '' || setting.toLowerCase() === 'false') return false;
  if (setting.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(setting)) return Number(setting);
  const entries = setting.split(',').map((entry) => entry.trim()).filter(Boolean);
  const valid = entries.every((entry) => {
    const [address, bits] = entry.split('/');
    return isIP(address ?? '') !== 0 && (bits === undefined || /^\d{1,3}$/.test(bits));
  });
  if (!valid) {
    log.warn(`TRUST_PROXY "${setting}" is not true, false, a number or a list of addresses, so no proxy is trusted`);
    return false;
  }
  return entries.join(',');
}

/** Routes registered by the most recent `buildServer` call, used to generate documentation. */
export const registeredRoutes: { method: string; url: string }[] = [];

let cachedOpenApiSpec: string | null = null;

export async function buildServer() {
  registeredRoutes.length = 0;
  // Rules that use plugin actions are checked against the plugins installed here.
  await loadPlugins();
  const fastify = Fastify({
    logger: {
      level: process.env.NODE_ENV === 'test' ? 'silent' : 'info',
      // Player streams and unsubscribe links carry a token in the address, which must not reach the logs.
      serializers: {
        req: (request) => ({
          method: request.method,
          url: redactUrl(request.url),
          host: request.host,
          remoteAddress: request.ip,
        }),
      },
    },
    bodyLimit: 65536, // Enforce 64KB max request body limit across API
    // Only honour X-Forwarded-* when a trusted reverse proxy sets them.
    // The cast only picks Fastify's plain-HTTP overload; a number and a list are valid values too.
    trustProxy: trustProxySetting(process.env.TRUST_PROXY) as boolean,
  });

  // Remember every route so documentation can be generated from what is actually registered
  fastify.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) registeredRoutes.push({ method, url: route.url });
  });

  // Request tracing & correlation ID propagation
  fastify.addHook('onRequest', requestTracingHook);

  // Per-IP ceiling for all routes except health checks
  fastify.addHook('onRequest', ipRateLimitHook);

  // Global standardized API error handler
  fastify.setErrorHandler(globalErrorHandler);

  // Track low-cardinality HTTP metrics & duration histograms
  fastify.addHook('onRequest', async (request) => {
    (request as unknown as { startTime: number }).startTime = Date.now();
  });

  fastify.addHook('onResponse', async (request, reply) => {
    const startTime = (request as unknown as { startTime?: number }).startTime || Date.now();
    const durationMs = Date.now() - startTime;
    const route = request.routeOptions?.url || UNMATCHED_ROUTE;
    processMetrics.recordHttpRequest(request.method, route, reply.statusCode, durationMs);
  });

  await fastify.register(helmet);

  // Both apply to routes registered below.
  fastify.addHook('onRoute', addUserResolution);
  fastify.addHook('onSend', errorFormatHook);
  // Player answers go out in the player's language, when the project has text in it.
  fastify.addHook('preSerialization', localizePlayerResponse);

  // Register CORS for Dashboard and external clients
  const dashboardCors = {
    origin: getAllowedOrigins(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-api-key',
      'x-request-id',
      'Idempotency-Key',
      'Cookie',
    ],
  };
  // End-user tokens are made for customers' sites. A preflight carries no token, so the site is
  // checked against the project's allowlist on the real request.
  // Players also redeem rewards, add friends and register devices, so the write methods are allowed too.
  const endUserCors = { origin: true, credentials: false, methods: ['GET', 'POST', 'DELETE', 'OPTIONS'] };

  await fastify.register(
    cors,
    () => (request: { url?: string }, callback: (error: Error | null, options: object) => void) => {
      callback(null, request.url?.startsWith('/v1/me') ? endUserCors : dashboardCors);
    }
  );

  // Serve OpenAPI 3.1 Specification JSON (cached in memory after first load)
  fastify.get('/openapi.json', async (_request, reply) => {
    try {
      if (cachedOpenApiSpec !== null) {
        return reply.type('application/json').send(cachedOpenApiSpec);
      }

      const __dirname = path.dirname(fileURLToPath(import.meta.url));
      const possiblePaths = [
        path.resolve(__dirname, '../../../../docs/openapi.json'),
        path.resolve(process.cwd(), 'docs/openapi.json'),
        path.resolve(process.cwd(), '../../docs/openapi.json'),
      ];

      for (const p of possiblePaths) {
        try {
          const content = await fs.promises.readFile(p, 'utf-8');
          cachedOpenApiSpec = content;
          return reply.type('application/json').send(content);
        } catch {
          // Try next candidate path
        }
      }

      return reply.status(404).send({
        error: { code: 'NOT_FOUND', message: 'OpenAPI specification document not found' },
        message: 'OpenAPI specification document not found',
        code: 'NOT_FOUND',
      });
    } catch {
      return reply.status(500).send({
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load OpenAPI specification' },
        message: 'Failed to load OpenAPI specification',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }
  });

  // Root route
  fastify.get('/', async (_request, reply) => {
    return reply.status(200).send({
      name: 'Gami.Fied Community Engine API',
      version: product.version,
      status: 'online',
      health: '/health',
      ready: '/ready',
      openapi: '/openapi.json',
    });
  });

  // Lightweight process liveness health check (No auth, no external I/O)
  fastify.get('/health', async (_request, reply) => {
    return reply.status(200).send({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  // Deep dependency readiness check (Probes PostgreSQL & Redis ONLY)
  fastify.get('/ready', async (_request, reply) => {
    const [dbHealthy, redisHealthy] = await Promise.all([
      checkDatabaseHealth(),
      checkRedisHealth(),
    ]);

    if (!dbHealthy || !redisHealthy) {
      return reply.status(503).send({
        status: 'not_ready',
        postgres: dbHealthy ? 'connected' : 'disconnected',
        redis: redisHealthy ? 'connected' : 'disconnected',
        timestamp: new Date().toISOString(),
      });
    }

    return reply.status(200).send({
      status: 'ready',
      postgres: 'connected',
      redis: 'connected',
      timestamp: new Date().toISOString(),
    });
  });

  // Register Better Auth handler & auth endpoints
  await fastify.register(authRoutes);

  // Live demos without an account, on a demo instance only.
  await fastify.register(demoRoutes);

  // Register Organization management endpoints
  await fastify.register(organizationRoutes);
  await fastify.register(organizationDataRoutes);

  // Register Dashboard Project endpoints
  await fastify.register(projectRoutes);

  // Register API Key management endpoints
  await fastify.register(apiKeyManagementRoutes);

  // Register Event ingestion & inspection endpoints
  await fastify.register(eventRoutes);

  // Register Rules Engine Management & Preview endpoints
  await fastify.register(ruleRoutes);

  // Register Users API management endpoints
  await fastify.register(userRoutes);

  // Register XP System endpoints
  await fastify.register(xpRoutes);

  // Register Achievement System endpoints
  await fastify.register(achievementRoutes);
  await fastify.register(streakRoutes);
  await fastify.register(realtimeRoutes);
  await fastify.register(lifecycleRoutes);
  await fastify.register(ruleVersionRoutes);
  await fastify.register(xpPolicyRoutes);
  await fastify.register(abuseRoutes);
  await fastify.register(storeRoutes);
  await fastify.register(boxRoutes);
  await fastify.register(passRoutes);
  await fastify.register(teamRoutes);
  await fastify.register(cosmeticRoutes);
  await fastify.register(leaderboardPrizeRoutes);
  await fastify.register(journeyRoutes);
  await fastify.register(translationRoutes);
  await fastify.register(segmentRoutes);
  await fastify.register(leagueRoutes);
  await fastify.register(socialRoutes);
  await fastify.register(referralRoutes);
  await fastify.register(connectorRoutes);
  await fastify.register(environmentRoutes);
  await fastify.register(designRoutes);
  await fastify.register(pluginRoutes);
  await fastify.register(projectFeatureRoutes);
  registerPushProviders();

  // Register Level & Progression System endpoints
  await fastify.register(levelRoutes);

  // Register Leaderboard & Ranking System endpoints
  await fastify.register(leaderboardRoutes);

  // Register Challenges & Quests endpoints
  await fastify.register(challengeRoutes);

  // Register Notification System & In-App Outbox endpoints
  await fastify.register(notificationRoutes);

  // Register Notification Preference endpoints
  await fastify.register(notificationPreferenceRoutes);

  // Register Email Deliveries endpoints
  await fastify.register(emailDeliveryRoutes);

  // Register Platform Admin endpoints (/api/admin/*)
  await fastify.register(adminBootstrapRoutes);
  await fastify.register(adminSystemRoutes);
  await fastify.register(adminOrganizationRoutes);
  await fastify.register(adminConfigRoutes);
  await fastify.register(adminSecurityRoutes);
  await fastify.register(adminAuditLogRoutes);
  await fastify.register(adminSessionRoutes);
  await fastify.register(adminSmtpRoutes);
  await fastify.register(adminStorageRoutes);
  await fastify.register(adminDiagnosticsRoutes);
  await fastify.register(adminBackupRoutes);
  await fastify.register(adminControlRoutes);

  // Register Webhooks & External Event Delivery endpoints
  await fastify.register(webhookRoutes);

  // Register External Integration Framework endpoints (Discord, etc.)
  await fastify.register(integrationRoutes);

  // Register Audit Logs endpoints
  await fastify.register(auditLogRoutes);

  // Register System Observability & Metrics endpoints
  await fastify.register(systemObservabilityRoutes);
  await fastify.register(metricsRoutes);

  // Register Project Onboarding Checklist backend endpoint
  await fastify.register(projectOnboardingRoutes);
  await fastify.register(projectOverviewRoutes);
  await fastify.register(bootstrapRoutes);
  await fastify.register(projectAlertRoutes);

  // Register Email OTP Verification & User Profile endpoints
  await fastify.register(otpRoutes);
  await fastify.register(userProfileRoutes);
  await fastify.register(unsubscribeRoutes);
  await fastify.register(publicApiRoutes);
  await fastify.register(endUserRoutes);
  await fastify.register(endUserSocialRoutes);
  await fastify.register(endUserMechanicRoutes);

  // Register Project Analytics & Reporting endpoints (/api/projects/:projectId/analytics/*)
  await fastify.register(analyticsRoutes);

  return fastify;
}

export const buildApp = buildServer;

/** The dashboard's address, anything in TRUSTED_ORIGINS, and localhost outside production. */
function getAllowedOrigins(): string[] {
  const configured = [
    process.env['NEXT_PUBLIC_APP_URL'],
    ...(process.env['TRUSTED_ORIGINS']?.split(',') ?? []),
  ];
  const local =
    process.env['NODE_ENV'] === 'production'
      ? []
      : ['http://localhost:3000', 'http://localhost:3001'];

  return [
    ...new Set([...local, ...configured.map((origin) => origin?.trim()).filter(Boolean)]),
  ] as string[];
}

async function start() {
  validateProductionConfig();

  // A failed migration means the code and schema disagree, so the API must not serve traffic.
  try {
    await runMigrations();
  } catch (err) {
    log.error('Migration failed, refusing to start:', err);
    process.exit(1);
  }
  const app = await buildServer();
  try {
    await app.listen({ port: defaultConfig.port, host: '0.0.0.0' });
    app.log.info(`🚀 API server listening on http://0.0.0.0:${defaultConfig.port}`);
    startBackupScheduler();

    const handleShutdown = async (signal: string) => {
      app.log.info(`[API] Received ${signal}, closing Fastify server gracefully...`);
      await app.close();
      process.exit(0);
    };

    process.on('SIGTERM', () => handleShutdown('SIGTERM'));
    process.on('SIGINT', () => handleShutdown('SIGINT'));
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

if (process.env.NODE_ENV !== 'test') {
  start();
}
