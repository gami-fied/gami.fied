import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  buildProxyDestination,
  DEFAULT_PROXY_MAX_BODY_BYTES,
  maxBodyBytesForPath,
  proxyToApi,
  sanitizeProxyRequestHeaders,
  validateProxySegments,
} from './proxy';

describe('Dashboard API/v1 proxy hardening (AUD-906)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.API_URL = 'http://api.internal:3001';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('rejects traversal, dot, empty, slash, backslash, and control-char segments', () => {
    const invalid: string[][] = [
      [],
      [''],
      ['.'],
      ['..'],
      ['..', 'metrics'],
      ['%2e%2e', 'api', 'admin'],
      ['%252e%252e', 'metrics'],
      ['projects', 'a%2fb'],
      ['projects', 'a\\b'],
      ['projects', 'bad%zz'],
      ['projects', 'ctrl\u0000id'],
      ['projects', 'ctrl%0aheader'],
    ];

    for (const segments of invalid) {
      expect(validateProxySegments(segments), JSON.stringify(segments)).toBe(false);
      expect(buildProxyDestination('/v1', segments, '', 'http://api.internal:3001')).toBeNull();
    }
  });

  it('allows valid segments and preserves query strings', () => {
    expect(buildProxyDestination('/api', ['projects', 'prj_123', 'users'], '?page=2&q=ada', 'http://api:3001')).toBe(
      'http://api:3001/api/projects/prj_123/users?page=2&q=ada'
    );
    expect(buildProxyDestination('/v1', ['events', 'my event'], '', 'api:3001')).toBe(
      'http://api:3001/v1/events/my%20event'
    );
  });

  it('returns 400 without calling fetch for path traversal attempts', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const req = new NextRequest('http://localhost:3000/v1/..%2Fmetrics');
    const res = await proxyToApi(req, '/v1', ['%2e%2e', 'metrics']);
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('strips hop-by-hop headers and Connection-named headers', () => {
    const incoming = new Headers({
      host: 'localhost:3000',
      connection: 'keep-alive, x-custom-hop',
      'keep-alive': 'timeout=5',
      'transfer-encoding': 'chunked',
      upgrade: 'websocket',
      'x-custom-hop': 'drop-me',
      'x-api-key': 'gami_live_123',
    });

    const sanitized = sanitizeProxyRequestHeaders(incoming, '203.0.113.10');
    expect(sanitized.get('host')).toBeNull();
    expect(sanitized.get('connection')).toBeNull();
    expect(sanitized.get('keep-alive')).toBeNull();
    expect(sanitized.get('transfer-encoding')).toBeNull();
    expect(sanitized.get('upgrade')).toBeNull();
    expect(sanitized.get('x-custom-hop')).toBeNull();
    expect(sanitized.get('x-api-key')).toBe('gami_live_123');
    expect(sanitized.get('x-forwarded-for')).toBe('203.0.113.10');
  });

  it('rejects requests whose Content-Length exceeds the body limit with 413', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const req = new NextRequest('http://localhost:3000/v1/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(DEFAULT_PROXY_MAX_BODY_BYTES + 1),
      },
      body: JSON.stringify({ event: 'ping' }),
    });

    const res = await proxyToApi(req, '/v1', ['events']);
    expect(res.status).toBe(413);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects chunked streaming bodies exceeding the limit without forwarding', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const chunk = new Uint8Array(64 * 1024);
    const totalChunks = Math.ceil(DEFAULT_PROXY_MAX_BODY_BYTES / chunk.byteLength) + 1;
    let sent = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= totalChunks) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });

    const req = new NextRequest('http://localhost:3000/api/projects/p1/rules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: 'half' });

    const res = await proxyToApi(req, '/api', ['projects', 'p1', 'rules']);
    expect(res.status).toBe(413);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('allows higher body limits for organization import and project design routes', () => {
    expect(maxBodyBytesForPath('/api', ['organizations', 'org_1', 'import'])).toBe(100 * 1024 * 1024);
    expect(maxBodyBytesForPath('/api', ['projects', 'prj_1', 'design'])).toBe(10 * 1024 * 1024);
    expect(maxBodyBytesForPath('/v1', ['events'])).toBe(DEFAULT_PROXY_MAX_BODY_BYTES);
  });
});
