'use client';

import '@gami.fied/react/styles.css';
import { BadgeGrid, ChallengeList, GamiProvider, Leaderboard, LevelProgress, NotificationFeed } from '@gami.fied/react';
import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { usePublicApiUrl } from '@/hooks/use-public-api-url';
import { CardSkeleton } from '@/components/ui/skeleton';

/** A new token is fetched a little before the old one runs out. */
const REFRESH_MS = 8 * 60_000;

/**
 * Shows this player what your app would show them: the ready-made React components, fed by a
 * read-only token for this one player. It is the real `/v1/me` API, so what appears here is what
 * the player's own browser would get.
 */
export function UserPreview({ base }: { base: string }) {
  const baseUrl = usePublicApiUrl();
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch(`${base}/preview-token`, { method: 'POST' });
      if (!res.ok) throw new Error('refused');
      setToken(((await res.json()) as { token: string }).token);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [base]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  if (failed) {
    return (
      <div className="border border-danger-800/60 bg-danger-950/40 p-4 text-sm text-danger-300">
        The preview couldn&apos;t load.{' '}
        <button className="underline" onClick={() => void load()}>
          Try again
        </button>
      </div>
    );
  }
  if (!token || !baseUrl) return <CardSkeleton />;

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        This is what the player sees through the ready-made React components, using a read-only token for them alone. Change a rule, a
        level or a badge, and reopen this tab to see the difference.
      </p>
      <GamiProvider key={token} endUserToken={token} baseUrl={baseUrl} live={false}>
        {/* A bento layout: two columns that each stack their own cards, short ones on top, so no card
            waits for the one beside it. The last card in each column fills to the bottom, so both
            columns end level. Notifications runs across the full width under them. */}
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col gap-4">
              <PreviewCard title="Level">
                <LevelProgress />
              </PreviewCard>
              <PreviewCard title="Badges" grow>
                <BadgeGrid />
              </PreviewCard>
            </div>
            <div className="flex flex-col gap-4">
              <PreviewCard title="Challenges">
                <ChallengeList />
              </PreviewCard>
              <PreviewCard title="Leaderboard" grow>
                <Leaderboard limit={5} />
              </PreviewCard>
            </div>
          </div>
          <PreviewCard title="Notifications">
            <NotificationFeed limit={5} />
          </PreviewCard>
        </div>
      </GamiProvider>
    </div>
  );
}

/** `grow` lets the card fill the rest of its column, so the column ends level with the one beside it. */
function PreviewCard({ title, children, grow = false }: { title: string; children: React.ReactNode; grow?: boolean }) {
  return (
    <section className={`border border-zinc-800 bg-zinc-900/40 p-4 ${grow ? 'flex-1' : ''}`}>
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">{title}</h2>
      {children}
    </section>
  );
}
