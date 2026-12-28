import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../index.js';
import {
  MAX_HTTP_ROUTE_KEYS,
  OVERFLOW_ROUTE,
  UNMATCHED_ROUTE,
  normalizeMetricRoute,
  processMetrics,
} from '../system/metrics-collector.js';
import { clearMetricsCache } from '../system/prometheus.js';

describe('HTTP metrics cardinality and secret redaction (AUD-911)', () => {
  const token = `test-metrics-card-${randomUUID()}`;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    process.env['METRICS_BEARER_TOKEN'] = token;
    app = await buildServer();
    await app.ready();
  });

  afterAll(async () => {
    delete process.env['METRICS_BEARER_TOKEN'];
    await app.close();
  });

  beforeEach(() => {
    processMetrics.reset();
    clearMetricsCache();
  });

  describe('metrics-collector normalization and cap', () => {
    it('strips query strings and fragments from route labels', () => {
      expect(normalizeMetricRoute('/v1/me/stream?token=secret&foo=bar')).toBe('/v1/me/stream');
      expect(normalizeMetricRoute('/api/items#section?access_token=abc')).toBe('/api/items');
      expect(normalizeMetricRoute('?token=secret-only')).toBe(UNMATCHED_ROUTE);
      expect(normalizeMetricRoute('')).toBe(UNMATCHED_ROUTE);
      expect(normalizeMetricRoute(UNMATCHED_ROUTE)).toBe(UNMATCHED_ROUTE);
      expect(normalizeMetricRoute(OVERFLOW_ROUTE)).toBe(OVERFLOW_ROUTE);
    });

    it('caps unique route keys with an overflow bucket and strips secrets across 1,000 distinct URLs', () => {
      const secrets: string[] = [];

      for (let i = 0; i < 1_000; i++) {
        const secret = `secret-tok-${i}-${randomUUID().slice(0, 8)}`;
        secrets.push(secret);
        processMetrics.recordHttpRequest(
          'GET',
          `/missing/path/${i}?token=${secret}&access_token=acc-${secret}`,
          404,
          1
        );
      }

      const snapshot = processMetrics.getSnapshot();
      const keys = Object.keys(snapshot.httpRouteStats);

      expect(snapshot.httpRequestsTotal).toBe(1_000);
      expect(snapshot.httpErrorsTotal).toBe(1_000);
      expect(keys.length).toBeLessThanOrEqual(MAX_HTTP_ROUTE_KEYS);
      expect(snapshot.httpRouteStats[`OTHER ${OVERFLOW_ROUTE}`]?.requests).toBe(
        1_000 - (MAX_HTTP_ROUTE_KEYS - 1)
      );
      expect(snapshot.httpRouteStats[`OTHER ${OVERFLOW_ROUTE}`]?.errors).toBe(
        1_000 - (MAX_HTTP_ROUTE_KEYS - 1)
      );

      for (const key of keys) {
        expect(key).not.toContain('?');
        expect(key).not.toContain('#');
        expect(key).not.toContain('token=');
        expect(key).not.toContain('secret-tok-');
      }
      const serialized = JSON.stringify(snapshot.httpRouteStats);
      for (const secret of secrets) {
        expect(serialized).not.toContain(secret);
      }
    });

    it('collapses non-standard HTTP methods and never evicts __unmatched__ or __other__', () => {
      processMetrics.recordHttpRequest('GET', UNMATCHED_ROUTE, 404, 2);

      for (let i = 0; i < 300; i++) {
        processMetrics.recordHttpRequest(`BOGUS_${i}`, UNMATCHED_ROUTE, 404, 1);
      }

      // Only GET __unmatched__ and OTHER __unmatched__ exist.
      let stats = processMetrics.getSnapshot().httpRouteStats;
      expect(Object.keys(stats).sort()).toEqual([
        `GET ${UNMATCHED_ROUTE}`,
        `OTHER ${UNMATCHED_ROUTE}`,
      ]);
      expect(stats[`OTHER ${UNMATCHED_ROUTE}`]?.requests).toBe(300);

      for (let i = 0; i < 400; i++) {
        processMetrics.recordHttpRequest('GET', `/api/dynamic/${i}?k=v${i}`, 200, 1);
      }

      stats = processMetrics.getSnapshot().httpRouteStats;
      expect(Object.keys(stats).length).toBeLessThanOrEqual(MAX_HTTP_ROUTE_KEYS);
      expect(stats[`GET ${UNMATCHED_ROUTE}`]?.requests).toBe(1);
      expect(stats[`OTHER ${UNMATCHED_ROUTE}`]?.requests).toBe(300);
      expect(stats[`OTHER ${OVERFLOW_ROUTE}`]).toBeDefined();
    });

    it('keeps __unmatched__ visible even if recorded after the regular route cap is reached', () => {
      for (let i = 0; i < MAX_HTTP_ROUTE_KEYS + 50; i++) {
        processMetrics.recordHttpRequest('GET', `/api/route/${i}`, 200, 1);
      }

      processMetrics.recordHttpRequest('GET', UNMATCHED_ROUTE, 404, 3);
      processMetrics.recordHttpRequest('POST', UNMATCHED_ROUTE, 404, 4);

      const stats = processMetrics.getSnapshot().httpRouteStats;
      expect(stats[`GET ${UNMATCHED_ROUTE}`]?.requests).toBe(1);
      expect(stats[`POST ${UNMATCHED_ROUTE}`]?.requests).toBe(1);
      expect(stats[`OTHER ${OVERFLOW_ROUTE}`]?.requests).toBe(51);
      expect(Object.keys(stats).length).toBeLessThanOrEqual(MAX_HTTP_ROUTE_KEYS + 2);
    });
  });

  describe('Fastify onResponse and Prometheus rendering', () => {
    it('collapses 1,000 random 404 URLs with query-string secrets to __unmatched__ with zero leakage', async () => {
      const secrets: string[] = [];

      for (let i = 0; i < 1_000; i++) {
        const secret = `qs-secret-${i}-${randomUUID().slice(0, 8)}`;
        secrets.push(secret);
        const res = await app.inject({
          method: 'GET',
          url: `/no-such-route/${i}/${randomUUID()}?token=${secret}&access_token=${secret}`,
        });
        expect(res.statusCode).toBe(404);
      }

      // Also verify a matched route with a query string records only the route pattern.
      const healthRes = await app.inject({
        method: 'GET',
        url: '/health?token=health-secret-do-not-leak',
      });
      expect(healthRes.statusCode).toBe(200);

      const stats = processMetrics.getSnapshot().httpRouteStats;
      expect(Object.keys(stats).sort()).toEqual(['GET /health', `GET ${UNMATCHED_ROUTE}`]);
      expect(stats[`GET ${UNMATCHED_ROUTE}`]?.requests).toBe(1_000);
      expect(stats[`GET ${UNMATCHED_ROUTE}`]?.errors).toBe(1_000);
      expect(stats['GET /health']?.requests).toBe(1);

      clearMetricsCache();
      const metricsRes = await app.inject({
        method: 'GET',
        url: '/metrics',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(metricsRes.statusCode).toBe(200);
      expect(metricsRes.body).toContain(`route="${UNMATCHED_ROUTE}"`);
      expect(metricsRes.body).toContain('route="/health"');
      expect(metricsRes.body).not.toContain('no-such-route');
      expect(metricsRes.body).not.toContain('health-secret-do-not-leak');
      expect(metricsRes.body).not.toContain('qs-secret-');
      expect(metricsRes.body).not.toContain('access_token');
    }, 30_000);
  });
});
