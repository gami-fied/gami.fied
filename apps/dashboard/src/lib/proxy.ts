import { type NextRequest, NextResponse } from 'next/server';

export type ProxyPrefix = '/api' | '/v1';

export const DEFAULT_PROXY_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const DESIGN_PROXY_MAX_BODY_BYTES = 10 * 1024 * 1024;

const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function isUnsafeSegmentValue(value: string): boolean {
  return (
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    value.includes('/') ||
    value.includes('\\') ||
    CONTROL_CHAR_RE.test(value)
  );
}

/** Rejects empty, dot, slash, backslash, control-char, or encoded traversal segments. */
export function validateProxySegments(segments: string[]): boolean {
  if (!Array.isArray(segments) || segments.length === 0) return false;

  for (const raw of segments) {
    if (typeof raw !== 'string') return false;
    if (isUnsafeSegmentValue(raw)) return false;

    let current = raw;
    for (let round = 0; round < 3; round++) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(current);
      } catch {
        return false;
      }
      if (isUnsafeSegmentValue(decoded)) return false;
      if (decoded === current) break;
      current = decoded;
    }
  }

  return true;
}

/** Builds a normalized upstream URL strictly scoped to the given proxy prefix. */
export function buildProxyDestination(
  prefix: ProxyPrefix,
  segments: string[],
  search: string,
  targetApiBase: string
): string | null {
  if (!validateProxySegments(segments)) return null;

  // Some hosts hand over an internal address as host:port, without a scheme.
  const apiBase = /^https?:\/\//.test(targetApiBase) ? targetApiBase : `http://${targetApiBase}`;
  let baseUrl: URL;
  try {
    baseUrl = new URL(apiBase);
  } catch {
    return null;
  }

  const encodedPath = `${prefix}/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`;
  const normalizedBase = apiBase.replace(/\/$/, '');

  let destUrl: URL;
  try {
    destUrl = new URL(`${normalizedBase}${encodedPath}${search}`);
  } catch {
    return null;
  }

  if (destUrl.origin !== baseUrl.origin) return null;
  if (!destUrl.pathname.startsWith(`${prefix}/`)) return null;

  return destUrl.toString();
}

export function maxBodyBytesForPath(prefix: ProxyPrefix, segments: string[]): number {
  if (prefix === '/api' && segments.length === 3 && segments[0] === 'organizations' && segments[2] === 'import') {
    const importLimit = Number(process.env.ORG_IMPORT_MAX_BYTES);
    return Number.isFinite(importLimit) && importLimit > 0 ? importLimit : 100 * 1024 * 1024;
  }
  if (prefix === '/api' && segments.length >= 3 && segments[0] === 'projects' && segments[2] === 'design') {
    return DESIGN_PROXY_MAX_BODY_BYTES;
  }
  const configured = Number(process.env.DASHBOARD_PROXY_MAX_BODY_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_PROXY_MAX_BODY_BYTES;
}

function stripHopByHopHeaders(incoming: Headers, extraDrop: string[] = []): Headers {
  const headers = new Headers(incoming);
  const connectionTokens = incoming.get('connection');
  if (connectionTokens) {
    for (const token of connectionTokens.split(',')) {
      const name = token.trim().toLowerCase();
      if (name) headers.delete(name);
    }
  }
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);
  for (const name of extraDrop) headers.delete(name);
  return headers;
}

export function sanitizeProxyRequestHeaders(incoming: Headers, clientIp?: string): Headers {
  const headers = stripHopByHopHeaders(incoming);
  if (clientIp && !incoming.get('x-forwarded-for')) {
    headers.set('x-forwarded-for', clientIp);
  }
  return headers;
}

function parseContentLength(headers: Headers): number | null {
  const raw = headers.get('content-length');
  if (!raw) return null;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

export async function readBoundedBody(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; body: Uint8Array<ArrayBuffer> | undefined } | { ok: false; status: 413 }> {
  const contentLength = parseContentLength(request.headers);
  if (contentLength !== null && contentLength > maxBytes) {
    return { ok: false, status: 413 };
  }

  if (!request.body) {
    return { ok: true, body: undefined };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw new Error('Failed to read request body');
  } finally {
    reader.releaseLock();
  }

  if (total === 0) return { ok: true, body: undefined };

  const combined = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body: combined };
}

function createBoundedStream(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
  onExceeded: () => void
): ReadableStream<Uint8Array> {
  let total = 0;
  const limiter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        onExceeded();
        controller.error(new Error('Request body exceeds maximum allowed size'));
        return;
      }
      controller.enqueue(chunk);
    },
  });
  return source.pipeThrough(limiter);
}

export async function proxyToApi(
  request: NextRequest,
  prefix: ProxyPrefix,
  segments: string[]
): Promise<NextResponse> {
  const targetApiBase =
    process.env.API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    'http://api:3001';

  const destinationUrl = buildProxyDestination(prefix, segments, request.nextUrl.search, targetApiBase);
  if (!destinationUrl) {
    return NextResponse.json({ error: 'Invalid proxy path' }, { status: 400 });
  }

  const clientIp = prefix === '/api' ? (request as NextRequest & { ip?: string }).ip : undefined;
  const headers = sanitizeProxyRequestHeaders(request.headers, clientIp);
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  const maxBytes = maxBodyBytesForPath(prefix, segments);

  let streamExceeded = false;
  try {
    let body: BodyInit | undefined;
    let duplex: 'half' | undefined;

    if (hasBody) {
      const contentLength = parseContentLength(request.headers);
      if (contentLength !== null && contentLength > maxBytes) {
        return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
      }

      if (maxBytes > DEFAULT_PROXY_MAX_BODY_BYTES && request.body) {
        // Stream larger allowed payloads (e.g. organization imports, design bundles) without buffering into RAM.
        body = createBoundedStream(request.body, maxBytes, () => {
          streamExceeded = true;
        });
        duplex = 'half';
      } else {
        const readResult = await readBoundedBody(request, maxBytes);
        if (!readResult.ok) {
          return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
        }
        body = readResult.body;
      }
    }

    const fetchInit: RequestInit & { duplex?: 'half' } = {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      ...(duplex ? { duplex } : {}),
    };

    const response = await fetch(destinationUrl, fetchInit);
    const responseHeaders = stripHopByHopHeaders(response.headers, ['content-encoding']);

    return new NextResponse(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (err) {
    if (streamExceeded) {
      return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
    }
    const label = prefix === '/api' ? 'API' : 'V1';
    console.error(`[${label} Proxy Error] Failed to proxy ${request.method} ${destinationUrl}:`, err);
    return NextResponse.json(
      { error: 'Backend API Service Unavailable' },
      { status: 503 }
    );
  }
}
