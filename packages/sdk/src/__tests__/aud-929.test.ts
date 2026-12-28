import { afterEach, describe, expect, it, vi } from 'vitest';
import { Gami } from '../client.js';
import {
  GamiError,
  GamiNetworkError,
  GamiRateLimitError,
  GamiServerError,
  GamiValidationError,
} from '../errors.js';
import { connectLive, createEventParser } from '../stream.js';

const jsonResponse = (body: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const waitFor = async (condition: () => boolean, ms = 3000) => {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error('Timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('AUD-929 SDK fixes', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const server = (opts?: { retry?: { maxRetries?: number; initialDelayMs?: number; maxDelayMs?: number } }) =>
    new Gami({
      apiKey: 'gami_live_test_key',
      baseUrl: 'http://api.test',
      retry: opts?.retry ?? { maxRetries: 0 },
    });

  const player = (opts?: { retry?: { maxRetries?: number; initialDelayMs?: number; maxDelayMs?: number } }) =>
    new Gami({
      endUserToken: 'geu_test_token',
      baseUrl: 'http://api.test',
      retry: opts?.retry ?? { maxRetries: 0 },
    });

  describe('1. HttpClient error code and nested details preservation', () => {
    it('preserves nested error.code and error.details on 409', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: 'INSUFFICIENT_POINTS',
              message: 'Not enough points',
              details: { required: 500, balance: 120 },
            },
          },
          409
        )
      );

      try {
        await server().store.redeem({ userId: 'u1', rewardKey: 'mug' });
        expect.fail('Expected GamiError');
      } catch (err) {
        expect(err).toBeInstanceOf(GamiError);
        const gamiErr = err as GamiError;
        expect(gamiErr.status).toBe(409);
        expect(gamiErr.code).toBe('INSUFFICIENT_POINTS');
        expect(gamiErr.message).toBe('Not enough points');
        expect(gamiErr.details).toEqual({ required: 500, balance: 120 });
      }
    });

    it('preserves flat code and details on 409', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        jsonResponse(
          {
            code: 'IDEMPOTENCY_KEY_MISMATCH',
            message: 'Key reused with different payload',
            details: { key: 'k_1' },
          },
          409
        )
      );

      await expect(
        server().events.track({ userId: 'u1', type: 'test', idempotencyKey: 'k_1' })
      ).rejects.toMatchObject({
        status: 409,
        code: 'IDEMPOTENCY_KEY_MISMATCH',
        details: { key: 'k_1' },
      });
    });

    it('preserves nested error.code and error.details on 429 and 5xx', async () => {
      global.fetch = vi.fn().mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'POLICY_RATE_LIMITED',
              message: 'Too many events',
              details: { limit: 100 },
            },
          },
          429,
          { 'retry-after': '12' }
        )
      );

      try {
        await server().events.track({ userId: 'u1', type: 'ev' });
        expect.fail('Expected GamiRateLimitError');
      } catch (err) {
        expect(err).toBeInstanceOf(GamiRateLimitError);
        expect((err as GamiRateLimitError).code).toBe('POLICY_RATE_LIMITED');
        expect((err as GamiRateLimitError).details).toEqual({ limit: 100 });
        expect((err as GamiRateLimitError).retryAfterSeconds).toBe(12);
      }

      global.fetch = vi.fn().mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'UPSTREAM_UNAVAILABLE',
              message: 'Database restarting',
              details: { shard: 'east-1' },
            },
          },
          503
        )
      );

      try {
        await server().xp.getBalance({ userId: 'u1' });
        expect.fail('Expected GamiServerError');
      } catch (err) {
        expect(err).toBeInstanceOf(GamiServerError);
        expect((err as GamiServerError).status).toBe(503);
        expect((err as GamiServerError).code).toBe('UPSTREAM_UNAVAILABLE');
        expect((err as GamiServerError).details).toEqual({ shard: 'east-1' });
      }
    });

    it('preserves falsy nested error.details instead of falling back', async () => {
      global.fetch = vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: { code: 'BAD_INPUT', message: 'Invalid count', details: 0 },
            details: { shouldNotUse: true },
          },
          400
        )
      );

      try {
        await server().users.create({ externalId: 'u1' });
        expect.fail('Expected GamiValidationError');
      } catch (err) {
        expect(err).toBeInstanceOf(GamiValidationError);
        expect((err as GamiValidationError).details).toBe(0);
      }
    });
  });

  describe('2. idempotencyKey forwarding and safe retry', () => {
    it('forwards Idempotency-Key header and retries 503 for store.redeem()', async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ message: 'busy' }, 503))
        .mockResolvedValueOnce(jsonResponse({ id: 'rdm_1', duplicate: true }, 201));
      global.fetch = mockFetch;

      const res = await server({ retry: { maxRetries: 1, initialDelayMs: 1 } }).store.redeem({
        userId: 'u1',
        rewardKey: 'mug',
        idempotencyKey: 'idem-store-1',
      });

      expect(res.id).toBe('rdm_1');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[0]![1].headers['Idempotency-Key']).toBe('idem-store-1');
      expect(mockFetch.mock.calls[1]![1].headers['Idempotency-Key']).toBe('idem-store-1');
    });

    it('forwards Idempotency-Key header and retries 503 for mechanics.openBox()', async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ message: 'busy' }, 503))
        .mockResolvedValueOnce(jsonResponse({ id: 'open_1', duplicate: true }, 200));
      global.fetch = mockFetch;

      const res = await server({ retry: { maxRetries: 1, initialDelayMs: 1 } }).mechanics.openBox({
        userId: 'u1',
        boxKey: 'mystery',
        idempotencyKey: 'idem-box-1',
      });

      expect(res.id).toBe('open_1');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[0]![1].headers['Idempotency-Key']).toBe('idem-box-1');
      expect(mockFetch.mock.calls[1]![1].headers['Idempotency-Key']).toBe('idem-box-1');
    });

    it('forwards Idempotency-Key header and retries 503 for me.redeem() and me.openBox() without serializing signal', async () => {
      const controller = new AbortController();
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ message: 'busy' }, 503))
        .mockResolvedValueOnce(jsonResponse({ id: 'rdm_me' }, 200))
        .mockResolvedValueOnce(jsonResponse({ message: 'busy' }, 503))
        .mockResolvedValueOnce(jsonResponse({ id: 'box_me' }, 200));
      global.fetch = mockFetch;

      const gami = player({ retry: { maxRetries: 1, initialDelayMs: 1 } });
      await gami.me.redeem('mug', { idempotencyKey: 'idem-me-1', signal: controller.signal });
      await gami.me.openBox('crate', { idempotencyKey: 'idem-me-2', signal: controller.signal });

      expect(mockFetch).toHaveBeenCalledTimes(4);
      expect(mockFetch.mock.calls[0]![1].headers['Idempotency-Key']).toBe('idem-me-1');
      expect(mockFetch.mock.calls[1]![1].headers['Idempotency-Key']).toBe('idem-me-1');
      expect(JSON.parse(mockFetch.mock.calls[0]![1].body)).toEqual({ idempotencyKey: 'idem-me-1' });
      expect(mockFetch.mock.calls[2]![1].headers['Idempotency-Key']).toBe('idem-me-2');
      expect(mockFetch.mock.calls[3]![1].headers['Idempotency-Key']).toBe('idem-me-2');
      expect(JSON.parse(mockFetch.mock.calls[2]![1].body)).toEqual({ idempotencyKey: 'idem-me-2' });
    });
  });

  describe('3. Public AbortSignal support', () => {
    it('aborts immediately without calling fetch when caller signal is already aborted', async () => {
      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const controller = new AbortController();
      controller.abort('user-cancelled');

      await expect(
        server().users.get({ userId: 'u1', signal: controller.signal })
      ).rejects.toBeInstanceOf(GamiNetworkError);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('cancels an in-flight request when caller AbortSignal fires and cleans up listeners', async () => {
      const controller = new AbortController();
      const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

      global.fetch = vi.fn().mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          })
      );

      const promise = server().events.track({
        userId: 'u1',
        type: 'click',
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 10);

      await expect(promise).rejects.toThrow('Request was aborted by caller');
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    });

    it('does not leak signal into analytics query params or endUserTokens body', async () => {
      const controller = new AbortController();
      const mockFetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({})));
      global.fetch = mockFetch;

      await server().analytics.getOverview('prj_1', { range: '7d', signal: controller.signal });
      const analyticsUrl = new URL(mockFetch.mock.calls[0]![0]);
      expect(analyticsUrl.searchParams.get('range')).toBe('7d');
      expect(analyticsUrl.searchParams.has('signal')).toBe(false);

      await server().endUserTokens.create({
        userId: 'u1',
        access: 'write',
        signal: controller.signal,
      });
      expect(JSON.parse(mockFetch.mock.calls[1]![1].body)).toEqual({
        userId: 'u1',
        access: 'write',
      });
    });

    it('passes signal through resource methods cleanly', async () => {
      const controller = new AbortController();
      const mockFetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ data: [] })));
      global.fetch = mockFetch;
      const gami = server();

      await Promise.all([
        gami.achievements.list({ signal: controller.signal }),
        gami.challenges.list({ signal: controller.signal }),
        gami.levels.list({ signal: controller.signal }),
        gami.leaderboards.list({ signal: controller.signal }),
        gami.notifications.list({ projectId: 'p1', userId: 'u1', signal: controller.signal }),
        gami.webhooks.list({ projectId: 'p1', signal: controller.signal }),
        gami.integrations.list('p1', { signal: controller.signal }),
        gami.auditLogs.list({ projectId: 'p1', signal: controller.signal }),
        gami.system.getHealth({ signal: controller.signal }),
        gami.streaks.history({ userId: 'u1', signal: controller.signal }),
        gami.social.friends({ userId: 'u1', signal: controller.signal }),
        player().me.claimPass('s1', { tier: 1, lane: 'free', signal: controller.signal }),
      ]);

      expect(mockFetch).toHaveBeenCalledTimes(12);
      for (const [, init] of mockFetch.mock.calls) {
        expect(init.signal).toBeInstanceOf(AbortSignal);
      }
      expect(JSON.parse(mockFetch.mock.calls[11]![1].body)).toEqual({ tier: 1, lane: 'free' });
    });
  });

  describe('4. Node 18 compatibility', () => {
    it('does not require AbortSignal.any', async () => {
      const origAny = (AbortSignal as unknown as { any?: unknown }).any;
      Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true });
      try {
        const controller = new AbortController();
        global.fetch = vi.fn().mockResolvedValue(jsonResponse({ totalXp: 42 }));
        const res = await server().xp.getBalance({ userId: 'u1', signal: controller.signal });
        expect(res.totalXp).toBe(42);
      } finally {
        Object.defineProperty(AbortSignal, 'any', { value: origAny, configurable: true, writable: true });
      }
    });

    it('does not require URLSearchParams.prototype.size in streaks.history()', async () => {
      const descriptor = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size');
      Object.defineProperty(URLSearchParams.prototype, 'size', {
        get: undefined,
        configurable: true,
      });
      try {
        const mockFetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ data: [] })));
        global.fetch = mockFetch;

        await server().streaks.history({ userId: 'u1' });
        await server().streaks.history({ userId: 'u1', streak: 'daily', limit: 5 });

        expect(mockFetch.mock.calls[0]![0]).toBe('http://api.test/v1/users/u1/streaks/history');
        expect(mockFetch.mock.calls[1]![0]).toBe(
          'http://api.test/v1/users/u1/streaks/history?streak=daily&limit=5'
        );
      } finally {
        if (descriptor) {
          Object.defineProperty(URLSearchParams.prototype, 'size', descriptor);
        }
      }
    });
  });

  describe('5. URL encoding across SDK resources', () => {
    it('encodes special characters in all dynamic path segments', async () => {
      const mockFetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ data: [] })));
      global.fetch = mockFetch;
      const gami = server();

      const prj = 'prj/1?a=b#c';
      const usr = 'usr/a b#1';
      const id = 'id/2?x=y#z';

      await gami.users.get({ projectId: prj, userId: usr });
      await gami.xp.getBalance({ projectId: prj, userId: usr });
      await gami.achievements.getForUser({ projectId: prj, userId: usr, achievementId: id });
      await gami.challenges.getForUser({ projectId: prj, userId: usr, challengeId: id });
      await gami.levels.get({ projectId: prj, levelId: id });
      await gami.leaderboards.getUserRank({ projectId: prj, userId: usr });
      await gami.notifications.markAsRead({ projectId: prj, userId: usr, notificationId: id });
      await gami.events.replay({ projectId: prj, eventId: id });
      await gami.webhooks.replayDelivery({ projectId: prj, webhookId: id, deliveryId: usr });
      await gami.integrations.replayDelivery(prj, id, usr);
      await gami.analytics.getOverview(prj);
      await gami.auditLogs.list({ projectId: prj });
      await gami.system.getMetrics({ projectId: prj });

      const ePrj = encodeURIComponent(prj);
      const eUsr = encodeURIComponent(usr);
      const eId = encodeURIComponent(id);

      const paths = mockFetch.mock.calls.map(([url]) => new URL(url).pathname);
      expect(paths).toEqual([
        `/api/projects/${ePrj}/users/${eUsr}`,
        `/api/projects/${ePrj}/users/${eUsr}/xp`,
        `/api/projects/${ePrj}/users/${eUsr}/achievements/${eId}`,
        `/api/projects/${ePrj}/users/${eUsr}/challenges/${eId}`,
        `/api/projects/${ePrj}/levels/${eId}`,
        `/api/projects/${ePrj}/leaderboard/${eUsr}`,
        `/api/projects/${ePrj}/users/${eUsr}/notifications/${eId}/read`,
        `/api/projects/${ePrj}/events/${eId}/replay`,
        `/api/projects/${ePrj}/webhooks/${eId}/deliveries/${eUsr}/replay`,
        `/api/projects/${ePrj}/integrations/${eId}/deliveries/${eUsr}/replay`,
        `/api/projects/${ePrj}/analytics/overview`,
        `/api/projects/${ePrj}/audit-logs`,
        `/api/projects/${ePrj}/system/metrics`,
      ]);
    });
  });

  describe('6. SSE cleanup and CRLF chunk splitting', () => {
    it('handles CRLF split across stream chunks and 1-byte chunks', () => {
      const seen: unknown[] = [];
      const parse = createEventParser((msg) => seen.push(msg));

      parse('event: xp\r');
      parse('\ndata: {"totalXp":1}\r');
      parse('\n\r');
      parse('\n');
      expect(seen).toEqual([{ event: 'xp', data: '{"totalXp":1}', id: undefined }]);

      const seenSingle: unknown[] = [];
      const parseSingle = createEventParser((msg) => seenSingle.push(msg));
      for (const ch of 'id: 9\r\nevent: note\r\ndata: hi\r\n\r\n') {
        parseSingle(ch);
      }
      expect(seenSingle).toEqual([{ event: 'note', data: 'hi', id: '9' }]);
    });

    it('handles bare CR line endings across chunks', () => {
      const seen: unknown[] = [];
      const parse = createEventParser((msg) => seen.push(msg));
      parse('event: a\r');
      parse('data: b\r\r');
      expect(seen).toEqual([{ event: 'a', data: 'b', id: undefined }]);
    });

    it('cancels non-2xx response bodies', async () => {
      const cancel = vi.fn().mockResolvedValue(undefined);
      const fakeResponse = {
        ok: false,
        status: 403,
        body: { cancel },
      } as unknown as Response;

      let disconnected: Error | null = null;
      connectLive(async () => fakeResponse, {
        onDisconnect: (err) => {
          disconnected = err;
        },
      });

      await waitFor(() => disconnected !== null);
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('clears pending backoff timer immediately on close()', async () => {
      vi.useFakeTimers();
      const cancel = vi.fn().mockResolvedValue(undefined);
      const open = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        body: { cancel },
      } as unknown as Response);

      let disconnects = 0;
      const live = connectLive(open, {
        onDisconnect: () => {
          disconnects += 1;
        },
      });

      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(disconnects).toBe(1);
      expect(vi.getTimerCount()).toBe(1);

      live.close();
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(open).toHaveBeenCalledTimes(1);
    });
  });

  describe('7. events.track(wait) and events.trackBatch()', () => {
    it('sends ?wait=true when wait: true and returns rewards', async () => {
      const rewards = {
        evaluated: true,
        xpAwarded: 50,
        achievements: ['first_buy'],
        totalXp: 150,
        level: 2,
      };
      const mockFetch = vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(
            jsonResponse({ id: 'evt_w1', status: 'accepted', duplicate: false, rewards }, 202)
          )
        );
      global.fetch = mockFetch;

      const res = await server().events.track({
        userId: 'u1',
        type: 'purchase',
        wait: true,
      });

      expect(mockFetch.mock.calls[0]![0]).toBe('http://api.test/v1/events?wait=true');
      expect(res.rewards).toEqual(rewards);

      await server().events.ingest({
        userId: 'u1',
        event: 'purchase',
        wait: true,
      });
      expect(mockFetch.mock.calls[1]![0]).toBe('http://api.test/v1/events?wait=true');
    });

    it('calls POST /v1/events/batch and validates input in trackBatch()', async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        jsonResponse(
          {
            accepted: 2,
            rejected: 0,
            results: [
              { index: 0, status: 'accepted', id: 'evt_1', duplicate: false },
              { index: 1, status: 'accepted', id: 'evt_2', duplicate: true },
            ],
          },
          207
        )
      );
      global.fetch = mockFetch;

      const date = new Date('2026-01-01T00:00:00.000Z');
      const res = await server().events.trackBatch({
        events: [
          {
            userId: 'u1',
            type: 'login',
            properties: { method: 'sso' },
            occurredAt: date,
            idempotencyKey: 'b1',
          },
          { externalId: 'ext_2', type: 'logout' },
        ],
      });

      expect(mockFetch.mock.calls[0]![0]).toBe('http://api.test/v1/events/batch');
      expect(mockFetch.mock.calls[0]![1].method).toBe('POST');
      expect(JSON.parse(mockFetch.mock.calls[0]![1].body)).toEqual({
        events: [
          {
            event: 'login',
            user_id: 'u1',
            payload: { method: 'sso' },
            occurred_at: '2026-01-01T00:00:00.000Z',
            idempotency_key: 'b1',
          },
          {
            event: 'logout',
            user_id: 'ext_2',
            payload: {},
          },
        ],
      });
      expect(res.accepted).toBe(2);
      expect(res.results).toHaveLength(2);

      await expect(server().events.trackBatch({ events: [] })).rejects.toThrow(
        'events must be a non-empty array'
      );
      await expect(
        server().events.trackBatch({ events: [{ userId: 'u1', type: '' }] })
      ).rejects.toThrow('type is required for event at index 0');
    });
  });
});
