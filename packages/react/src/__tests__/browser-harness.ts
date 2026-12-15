import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const stylesCss = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');

export const CHROME_CANDIDATE_PATHS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((p): p is string => Boolean(p));

export function findChromeExecutable(): string {
  const found = CHROME_CANDIDATE_PATHS.find((candidate) => existsSync(candidate));
  if (!found) {
    const context = process.env.CI ? 'CI environment detected and no' : 'No';
    throw new Error(
      `${context} Chrome/Chromium executable found. Checked: ${CHROME_CANDIDATE_PATHS.join(', ')}. Set CHROME_PATH to a valid browser binary.`
    );
  }
  return found;
}

export async function bundleMountApp(): Promise<string> {
  const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  BadgeGrid,
  CosmeticLocker,
  GamiProvider,
  JourneyPath,
  Leaderboard,
  LevelProgress,
  MysteryBox,
  NotificationInbox,
  SeasonPass,
  SharedGoals,
  StreakCalendar,
  TeamCard,
  ToastHost,
} from '../index.js';

declare global {
  interface Window {
    __GAMI_TEST_APP__?: {
      tokenRefreshCalls: number;
      authErrors: string[];
      openedBoxes: string[];
      mount: () => void;
    };
  }
}

function App() {
  const params = new URLSearchParams(window.location.search);
  const initialToken = params.get('initialToken') ?? 'expired_token';
  const freshToken = params.get('freshToken') ?? 'fresh_token';
  const live = params.get('live') !== 'false';
  const baseUrl = window.location.origin;

  return (
    <GamiProvider
      endUserToken={initialToken}
      baseUrl={baseUrl}
      live={live}
      getToken={async () => {
        if (window.__GAMI_TEST_APP__) {
          window.__GAMI_TEST_APP__.tokenRefreshCalls += 1;
        }
        return freshToken;
      }}
      onAuthError={(err) => {
        window.__GAMI_TEST_APP__?.authErrors.push(err.message);
      }}
    >
      <div className="gami-test-grid">
        <LevelProgress />
        <BadgeGrid />
        <StreakCalendar />
        <Leaderboard period="all_time" />
        <NotificationInbox />
        <MysteryBox
          onOpen={(result) => {
            window.__GAMI_TEST_APP__?.openedBoxes.push(result.item.name);
          }}
        />
        <SeasonPass />
        <CosmeticLocker />
        <JourneyPath />
        <TeamCard />
        <SharedGoals />
      </div>
      <ToastHost duration={30000} position="bottom-right" />
    </GamiProvider>
  );
}

const state = {
  tokenRefreshCalls: 0,
  authErrors: [] as string[],
  openedBoxes: [] as string[],
  mount: () => {
    const container = document.getElementById('root');
    if (!container) throw new Error('Missing #root element');
    createRoot(container).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  },
};

window.__GAMI_TEST_APP__ = state;
state.mount();
`;

  const result = await build({
    stdin: {
      contents: entry,
      resolveDir: __dirname,
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });

  const output = result.outputFiles?.[0]?.text;
  if (!output) {
    throw new Error('esbuild produced no output for browser test bundle');
  }
  return output;
}

export interface MockNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  readAt: string | null;
  read: boolean;
  createdAt: string;
}

export interface MockServerHandle {
  baseUrl: string;
  stats: {
    unauthorizedCount: number;
    authorizedCount: number;
    sseConnections: number;
    boxOpens: string[];
    claimedPasses: string[];
    equippedCosmetics: string[];
    markedReadIds: string[];
  };
  pushSseNotification: (notification: {
    id: string;
    type: string;
    title: string;
    message: string;
    data?: Record<string, unknown>;
    createdAt?: string;
  }) => void;
  waitForSseClient: (timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

export async function startMockServer(bundleJs: string): Promise<MockServerHandle> {
  const notifications: MockNotification[] = [
    {
      id: 'notif_old_1',
      type: 'xp',
      title: 'Welcome aboard',
      message: 'You earned your first 50 XP.',
      readAt: '2026-12-14T12:00:00Z',
      read: true,
      createdAt: '2026-12-14T12:00:00Z',
    },
  ];

  const boxes = [
    {
      key: 'starter_chest',
      name: 'Starter Chest',
      description: 'Open for bonus XP and gems.',
      imageUrl: null,
      kind: 'box' as const,
      cost: 100,
      currency: 'gems',
      currencyName: 'Gems',
      currencySymbol: 'gems',
      affordable: true,
      guaranteeAfter: 5,
      triesUntilGuarantee: 2,
      dailyLimit: 3,
      triesLeftToday: 2,
      items: [
        { id: 'drop_xp', name: 'Small XP Pack', rare: false, chance: 80, prizes: [{ type: 'xp', amount: 100 }] },
        {
          id: 'drop_crown',
          name: 'Golden Crown',
          rare: true,
          chance: 20,
          prizes: [
            { type: 'xp', amount: 250 },
            { type: 'currency', currency: 'gems', amount: 50 },
          ],
        },
      ],
    },
  ];

  const passes = [
    {
      key: 'spring_pass',
      name: 'Spring Season',
      description: 'Earn XP to unlock rewards.',
      status: 'active' as const,
      startAt: '2026-12-01T00:00:00Z',
      endAt: '2026-12-31T23:59:59Z',
      claimUntil: '2027-01-07T23:59:59Z',
      xp: 150,
      tier: 1,
      xpToNextTier: 150,
      premium: {
        available: true,
        owned: false,
        cost: 500,
        currency: 'gems',
        currencyName: 'Gems',
        currencySymbol: 'gems',
        affordable: true,
      },
      tiers: [
        {
          tier: 1,
          xp: 100,
          unlocked: true,
          free: { prizes: [{ type: 'xp', amount: 50 }], claimed: false, claimable: true },
          premium: { prizes: [{ type: 'currency', currency: 'gems', amount: 100 }], claimed: false, claimable: false },
        },
        {
          tier: 2,
          xp: 300,
          unlocked: false,
          free: { prizes: [{ type: 'achievement', achievement: 'season_hero' }], claimed: false, claimable: false },
          premium: { prizes: [{ type: 'cosmetic', cosmetic: 'gold_frame' }], claimed: false, claimable: false },
        },
      ],
    },
  ];

  const cosmetics = [
    {
      key: 'pioneer',
      name: 'Pioneer',
      description: 'Early adopter title',
      kind: 'title' as const,
      imageUrl: null,
      owned: true,
      equipped: true,
      achievement: null,
      cost: null,
      currency: null,
      currencySymbol: null,
      affordable: false,
    },
    {
      key: 'strategist',
      name: 'Strategist',
      description: 'Tactical genius title',
      kind: 'title' as const,
      imageUrl: null,
      owned: true,
      equipped: false,
      achievement: null,
      cost: null,
      currency: null,
      currencySymbol: null,
      affordable: false,
    },
  ];

  const sseClients = new Set<ServerResponse>();
  const sseWaiters: Array<() => void> = [];

  const stats = {
    unauthorizedCount: 0,
    authorizedCount: 0,
    sseConnections: 0,
    boxOpens: [] as string[],
    claimedPasses: [] as string[],
    equippedCosmetics: [] as string[],
    markedReadIds: [] as string[],
  };

  const unreadCount = () => notifications.filter((n) => !n.read).length;

  const isAuthorized = (req: IncomingMessage) => {
    const auth = req.headers.authorization;
    return auth === 'Bearer fresh_token';
  };

  const server = createServer((req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    if (method === 'GET' && path === '/') {
      const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Gami React Browser Test</title>
    <link rel="stylesheet" href="/styles.css" />
    <style>
      body { margin: 0; padding: 16px; background: #ffffff; color: #18181b; font-family: system-ui, sans-serif; }
      .gami-test-grid { display: grid; gap: 16px; max-width: 960px; margin: 0 auto; }
    </style>
  </head>
  <body>
    <main>
      <h1>Gami Widgets</h1>
      <div id="root"></div>
    </main>
    <script src="/bundle.js"></script>
  </body>
</html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (method === 'GET' && path === '/bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }

    if (method === 'GET' && path === '/styles.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(stylesCss);
      return;
    }

    if (path.startsWith('/v1/me')) {
      if (!isAuthorized(req)) {
        stats.unauthorizedCount += 1;
        sendJson(res, 401, { error: { code: 'UNAUTHORIZED', message: 'End-user token expired' } });
        return;
      }
      stats.authorizedCount += 1;
    }

    if (method === 'GET' && path === '/v1/me/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      stats.sseConnections += 1;
      while (sseWaiters.length > 0) {
        sseWaiters.shift()?.();
      }
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (method === 'GET' && path === '/v1/me') {
      const equippedTitle = cosmetics.find((c) => c.kind === 'title' && c.equipped);
      sendJson(res, 200, {
        externalId: 'player_1',
        name: 'Ada Lovelace',
        locale: 'en',
        totalXp: 1450,
        level: { number: 4, name: 'Trailblazer' },
        xpToNextLevel: 550,
        progressPercent: 72,
        cosmetics: {
          title: equippedTitle ? { key: equippedTitle.key, name: equippedTitle.name } : null,
          frame: null,
          items: [],
        },
      });
      return;
    }

    if (method === 'GET' && path === '/v1/me/achievements/progress') {
      sendJson(res, 200, {
        data: [
          {
            key: 'first_win',
            name: 'First Win',
            description: 'Win your first match',
            iconUrl: null,
            earned: true,
            tier: 1,
            tierCount: 1,
            tierName: 'Gold',
            value: 1,
            nextTarget: null,
            fraction: 1,
            complete: true,
          },
          {
            key: 'streak_master',
            name: 'Streak Master',
            description: 'Keep a 10-day streak',
            iconUrl: null,
            earned: false,
            tier: 0,
            tierCount: 3,
            tierName: null,
            value: 4,
            nextTarget: 10,
            fraction: 0.4,
            complete: false,
          },
        ],
      });
      return;
    }

    if (method === 'GET' && path === '/v1/me/streaks') {
      sendJson(res, 200, {
        data: [
          {
            key: 'daily_practice',
            name: 'Daily Practice',
            cadence: 'daily',
            current: 5,
            longest: 12,
            freezes: 2,
            atRisk: true,
            timeZone: 'UTC',
            lastActivityAt: new Date(Date.now() - 86_400_000).toISOString(),
          },
        ],
      });
      return;
    }

    if (method === 'GET' && path === '/v1/me/leaderboard') {
      sendJson(res, 200, {
        period: url.searchParams.get('period') ?? 'all_time',
        total: 25,
        entries: [
          {
            rank: 1,
            name: 'Grace Hopper',
            avatarUrl: null,
            xp: 3200,
            levelName: 'Legend',
            title: 'Architect',
            frameUrl: null,
            isMe: false,
          },
          {
            rank: 2,
            name: 'Alan Turing',
            avatarUrl: null,
            xp: 2400,
            levelName: 'Master',
            title: null,
            frameUrl: null,
            isMe: false,
          },
        ],
        me: {
          rank: 7,
          name: 'Ada Lovelace',
          avatarUrl: null,
          xp: 1450,
          levelName: 'Trailblazer',
          title: 'Pioneer',
          frameUrl: null,
          isMe: true,
        },
      });
      return;
    }

    if (method === 'GET' && path === '/v1/me/notifications') {
      sendJson(res, 200, {
        data: notifications,
        unreadCount: unreadCount(),
        hasMore: false,
      });
      return;
    }

    const readMatch = path.match(/^\/v1\/me\/notifications\/([^/]+)\/read$/);
    if (method === 'POST' && readMatch) {
      const id = decodeURIComponent(readMatch[1]!);
      const target = notifications.find((n) => n.id === id);
      if (target && !target.read) {
        target.read = true;
        target.readAt = new Date().toISOString();
      }
      stats.markedReadIds.push(id);
      sendJson(res, 200, { marked: target ? 1 : 0, unreadCount: unreadCount() });
      return;
    }

    if (method === 'POST' && path === '/v1/me/notifications/read-all') {
      let marked = 0;
      const now = new Date().toISOString();
      for (const n of notifications) {
        if (!n.read) {
          n.read = true;
          n.readAt = now;
          marked += 1;
        }
      }
      sendJson(res, 200, { marked, unreadCount: 0 });
      return;
    }

    if (method === 'GET' && path === '/v1/me/boxes') {
      sendJson(res, 200, { data: boxes });
      return;
    }

    const boxOpenMatch = path.match(/^\/v1\/me\/boxes\/([^/]+)\/open$/);
    if (method === 'POST' && boxOpenMatch) {
      const boxKey = decodeURIComponent(boxOpenMatch[1]!);
      stats.boxOpens.push(boxKey);
      const box = boxes.find((b) => b.key === boxKey);
      if (box && box.triesLeftToday > 0) {
        box.triesLeftToday -= 1;
      }
      sendJson(res, 200, {
        id: `open_${stats.boxOpens.length}`,
        item: { id: 'drop_crown', name: 'Golden Crown', rare: true },
        prizes: [
          { type: 'xp', amount: 250 },
          { type: 'currency', currency: 'gems', amount: 50 },
        ],
        guaranteed: false,
        cost: 100,
        createdAt: new Date().toISOString(),
        duplicate: false,
      });
      return;
    }

    if (method === 'GET' && path === '/v1/me/passes') {
      sendJson(res, 200, { data: passes });
      return;
    }

    const passClaimMatch = path.match(/^\/v1\/me\/passes\/([^/]+)\/claim$/);
    if (method === 'POST' && passClaimMatch) {
      const passKey = decodeURIComponent(passClaimMatch[1]!);
      stats.claimedPasses.push(passKey);
      const pass = passes.find((p) => p.key === passKey);
      const claimed: Array<{ tier: number; lane: 'free' | 'premium'; prizes: unknown[] }> = [];
      if (pass) {
        for (const t of pass.tiers) {
          if (t.free.claimable && !t.free.claimed) {
            t.free.claimed = true;
            t.free.claimable = false;
            claimed.push({ tier: t.tier, lane: 'free', prizes: t.free.prizes });
          }
        }
      }
      sendJson(res, 200, { pass: passKey, claimed });
      return;
    }

    if (method === 'GET' && path === '/v1/me/cosmetics') {
      sendJson(res, 200, { data: cosmetics });
      return;
    }

    const equipMatch = path.match(/^\/v1\/me\/cosmetics\/([^/]+)\/equip$/);
    if (method === 'POST' && equipMatch) {
      const key = decodeURIComponent(equipMatch[1]!);
      stats.equippedCosmetics.push(key);
      const target = cosmetics.find((c) => c.key === key);
      if (target) {
        for (const item of cosmetics) {
          if (item.kind === target.kind) item.equipped = item.key === key;
        }
      }
      sendJson(res, 200, { key, kind: target?.kind ?? 'title', equipped: true });
      return;
    }

    if (method === 'DELETE' && equipMatch) {
      const key = decodeURIComponent(equipMatch[1]!);
      const target = cosmetics.find((c) => c.key === key);
      if (target) target.equipped = false;
      sendJson(res, 200, { key, kind: target?.kind ?? 'title', equipped: false });
      return;
    }

    if (method === 'GET' && path === '/v1/me/journeys') {
      sendJson(res, 200, {
        data: [
          {
            key: 'onboarding_quest',
            name: 'Onboarding Quest',
            description: 'Complete the starter steps',
            completed: false,
            stepsDone: 1,
            rewards: [{ type: 'xp', amount: 300 }],
            steps: [
              { challenge: 'step_1', name: 'Create profile', description: null, target: 1, progress: 1, completed: true, locked: false },
              { challenge: 'step_2', name: 'Finish 3 lessons', description: null, target: 3, progress: 1, completed: false, locked: false },
              { challenge: 'step_3', name: 'Earn a badge', description: null, target: 1, progress: 0, completed: false, locked: true },
            ],
          },
        ],
      });
      return;
    }

    if (method === 'GET' && path === '/v1/me/team') {
      sendJson(res, 200, {
        team: {
          key: 'blue_foxes',
          name: 'Blue Foxes',
          imageUrl: null,
          members: 2,
          maxMembers: 10,
          xp: 4800,
          rank: 2,
          teams: 8,
          roster: [
            { name: 'Ada Lovelace', avatarUrl: null, xp: 1450, isMe: true },
            { name: 'Charles Babbage', avatarUrl: null, xp: 3350, isMe: false },
          ],
        },
      });
      return;
    }

    if (method === 'GET' && path === '/v1/me/goals') {
      sendJson(res, 200, {
        data: [
          {
            key: 'community_lessons',
            name: '1,000 Community Lessons',
            description: 'Work together to reach 1,000 lessons',
            scope: 'community',
            target: 1000,
            progress: 640,
            percent: 64,
            completed: false,
            completedAt: null,
            myContribution: 12,
            endsAt: null,
            open: true,
            rewards: [{ type: 'xp', amount: 200 }],
          },
        ],
      });
      return;
    }

    sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `No mock route for ${method} ${path}` } });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind mock HTTP server on 127.0.0.1');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    stats,
    pushSseNotification(input) {
      const createdAt = input.createdAt ?? new Date().toISOString();
      notifications.unshift({
        id: input.id,
        type: input.type,
        title: input.title,
        message: input.message,
        readAt: null,
        read: false,
        createdAt,
      });
      const payload = JSON.stringify({
        id: input.id,
        type: input.type,
        title: input.title,
        message: input.message,
        data: input.data ?? {},
        createdAt,
      });
      const chunk = `id: ${input.id}\nevent: notification\ndata: ${payload}\n\n`;
      for (const client of sseClients) {
        client.write(chunk);
      }
    },
    waitForSseClient(timeoutMs = 10_000) {
      if (sseClients.size > 0) return Promise.resolve();
      return new Promise<void>((resolveWait, rejectWait) => {
        const timer = setTimeout(() => {
          rejectWait(new Error('Timed out waiting for SSE client connection'));
        }, timeoutMs);
        sseWaiters.push(() => {
          clearTimeout(timer);
          resolveWait();
        });
      });
    },
    async close() {
      for (const client of sseClients) {
        client.end();
        client.destroy();
      }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    },
  };
}
