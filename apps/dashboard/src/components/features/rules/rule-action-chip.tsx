'use client';

import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import type { StoredAction } from './rule-types';

/** One thing a rule does. A badge or a currency links to the page where it is set up. */
export function ActionChip({ action }: { action: StoredAction }) {
  const achievementKey = action.params?.achievementKey || action.achievementKey;
  const chip = (text: string) => (
    <Badge variant="emerald" className="text-xs">
      {text}
    </Badge>
  );

  if (action.type === 'award_achievement' && achievementKey) {
    return (
      <Link
        href="/dashboard/achievements"
        title={`Open achievements to see "${achievementKey}"`}
        className="hover:opacity-80"
      >
        {chip(`Badge: ${achievementKey}`)}
      </Link>
    );
  }

  if (action.type === 'award_currency') {
    return (
      <Link
        href="/dashboard/store"
        title="Open the store, where currencies are set up"
        className="hover:opacity-80"
      >
        {chip(`+${action.params?.amount} ${action.params?.currency}`)}
      </Link>
    );
  }

  return chip(
    action.type === 'award_xp'
      ? `+${action.params?.amount || action.amount} XP`
      : String(action.type ?? 'Action')
  );
}
