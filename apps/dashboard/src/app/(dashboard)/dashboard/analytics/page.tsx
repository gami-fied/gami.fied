'use client';

import { apiFetch } from '@/lib/api-client';
import { TableSkeleton } from '@/components/ui/skeleton';
import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useDashboard } from '@/components/features/context/dashboard-context';
import { Dropdown } from '@/components/ui/dropdown';
import { Tabs, type TabItem } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { Button, Input, SegmentedControl } from '@gami/ui';
import {
  type LucideIcon,
  Download,
  Users,
  Activity,
  Coins,
  Trophy,
  Target,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';

interface OverviewMetrics {
  totalUsers?: number;
  activeUsers?: number;
  eventsProcessed?: number;
  xpAwarded?: number;
  achievementsUnlocked?: number;
  challengesCompleted?: number;
}

interface UserMetrics {
  totalUsers?: number;
  newUsers?: number;
  activeUsers?: number;
  userGrowthOverTime?: { date: string; count: number }[];
}

interface EventMetrics {
  topEventTypes?: { type: string; count: number }[];
}

interface GamificationMetrics {
  totalXpAwarded?: number;
  avgXpPerUser?: number;
  challenges?: { completionRatePercent?: number };
  topAchievements?: { name: string; unlockedCount: number }[];
  topTriggeredRules?: { name: string; trigger: string; executionCount: number }[];
}

interface NotificationMetrics {
  inAppNotificationsGenerated?: number;
  outbox?: { completed?: number; failed?: number };
}

interface IntegrationMetrics {
  webhooks?: { delivered?: number; failed?: number };
  integrations?: { delivered?: number; failed?: number };
}

type AnalyticsTab = 'overview' | 'users' | 'events' | 'gamification' | 'delivery';
type RangePreset = '24h' | '7d' | '30d' | '90d' | 'custom';

const VALID_RANGES: readonly RangePreset[] = ['24h', '7d', '30d', '90d', 'custom'];

const ANALYTICS_TABS: TabItem<AnalyticsTab>[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'users', label: 'User Growth' },
  { id: 'events', label: 'Event Volume' },
  { id: 'gamification', label: 'Gamification' },
  { id: 'delivery', label: 'Delivery & Integrations' },
];

/** Each tab loads only what it shows, so opening the page doesn't run every report. */
const TAB_SECTIONS = {
  overview: ['overview', 'users', 'gamification'],
  users: ['users'],
  events: ['events'],
  gamification: ['gamification'],
  delivery: ['notifications', 'integrations'],
} as const;

function parseTab(value: string | null): AnalyticsTab {
  return value && value in TAB_SECTIONS ? (value as AnalyticsTab) : 'overview';
}

function parseRange(value: string | null): RangePreset {
  return value && (VALID_RANGES as readonly string[]).includes(value) ? (value as RangePreset) : '7d';
}

function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="?([^";]+)"?/i.exec(header);
  return match?.[1] || fallback;
}

function AnalyticsContent() {
  const { selectedProject } = useDashboard();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const activeTab = parseTab(searchParams.get('tab'));
  const range = parseRange(searchParams.get('range'));
  const urlStartDate = searchParams.get('startDate') ?? '';
  const urlEndDate = searchParams.get('endDate') ?? '';

  const [startDate, setStartDate] = useState(urlStartDate);
  const [endDate, setEndDate] = useState(urlEndDate);
  const [exporting, setExporting] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<OverviewMetrics | null>(null);
  const [userMetrics, setUserMetrics] = useState<UserMetrics | null>(null);
  const [eventMetrics, setEventMetrics] = useState<EventMetrics | null>(null);
  const [gamificationMetrics, setGamificationMetrics] = useState<GamificationMetrics | null>(
    null
  );
  const [notificationMetrics, setNotificationMetrics] = useState<NotificationMetrics | null>(
    null
  );
  const [integrationMetrics, setIntegrationMetrics] = useState<IntegrationMetrics | null>(
    null
  );

  // Keep date inputs aligned when browser navigation changes query parameters.
  useEffect(() => {
    setStartDate(urlStartDate);
    setEndDate(urlEndDate);
  }, [urlStartDate, urlEndDate]);

  const updateQuery = useCallback(
    (updates: { tab?: AnalyticsTab; range?: RangePreset; startDate?: string; endDate?: string }) => {
      const next = new URLSearchParams(searchParams.toString());
      if (updates.tab !== undefined) next.set('tab', updates.tab);
      if (updates.range !== undefined) {
        next.set('range', updates.range);
        if (updates.range !== 'custom') {
          next.delete('startDate');
          next.delete('endDate');
        }
      }
      if (updates.startDate !== undefined) {
        if (updates.startDate) next.set('startDate', updates.startDate);
        else next.delete('startDate');
      }
      if (updates.endDate !== undefined) {
        if (updates.endDate) next.set('endDate', updates.endDate);
        else next.delete('endDate');
      }
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const fetchAnalytics = useCallback(
    async (overrideDates?: { startDate?: string; endDate?: string }) => {
      if (!selectedProject?.id) return;
      const effectiveStart = overrideDates?.startDate ?? urlStartDate;
      const effectiveEnd = overrideDates?.endDate ?? urlEndDate;

      if (range === 'custom') {
        if (!effectiveStart || !effectiveEnd) {
          setLoading(false);
          return;
        }
        if (effectiveStart > effectiveEnd) {
          setError('Start date must be on or before end date.');
          setLoading(false);
          return;
        }
      }

      setLoading(true);

      const queryParams = new URLSearchParams();
      queryParams.append('range', range);
      if (range === 'custom') {
        queryParams.append('startDate', effectiveStart);
        queryParams.append('endDate', effectiveEnd);
      }
      const q = `?${queryParams.toString()}`;

      const load = async <T,>(section: string, apply: (data: T) => void) => {
        const res = await apiFetch(`/api/projects/${selectedProject.id}/analytics/${section}${q}`, {
          credentials: 'include',
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.message || `Failed to load ${section} analytics`);
        }
        apply(await res.json());
      };

      const loaders = {
        overview: () => load('overview', setOverview),
        users: () => load('users', setUserMetrics),
        events: () => load('events', setEventMetrics),
        gamification: () => load('gamification', setGamificationMetrics),
        notifications: () => load('notifications', setNotificationMetrics),
        integrations: () => load('integrations', setIntegrationMetrics),
      };

      try {
        setError(null);
        await Promise.all(TAB_SECTIONS[activeTab].map((section) => loaders[section]()));
      } catch (err: unknown) {
        setError((err as Error)?.message || 'Could not load analytics right now.');
      } finally {
        setLoading(false);
      }
    },
    [selectedProject?.id, range, activeTab, urlStartDate, urlEndDate]
  );

  useEffect(() => {
    if (!selectedProject?.id) return;
    if (range === 'custom' && (!urlStartDate || !urlEndDate)) {
      setLoading(false);
      return;
    }
    void fetchAnalytics();
  }, [selectedProject?.id, range, activeTab, urlStartDate, urlEndDate, fetchAnalytics]);

  const handleRangeChange = (nextRange: RangePreset) => {
    setError(null);
    updateQuery({
      range: nextRange,
      ...(nextRange === 'custom' ? { startDate, endDate } : {}),
    });
  };

  const handleApplyCustomRange = () => {
    if (!startDate || !endDate) {
      toast.warning('Select date range', 'Enter both a start date and an end date.');
      return;
    }
    if (startDate > endDate) {
      setError('Start date must be on or before end date.');
      return;
    }
    updateQuery({ range: 'custom', startDate, endDate });
    void fetchAnalytics({ startDate, endDate });
  };

  const handleExportCsv = async (type: string) => {
    if (!selectedProject?.id || exporting) return;
    if (range === 'custom' && (!startDate || !endDate)) {
      toast.warning('Select date range', 'Enter both a start date and an end date before exporting.');
      return;
    }

    setExporting(true);
    const queryParams = new URLSearchParams();
    queryParams.append('range', range);
    queryParams.append('type', type);
    if (range === 'custom') {
      queryParams.append('startDate', startDate);
      queryParams.append('endDate', endDate);
    }

    try {
      const res = await apiFetch(
        `/api/projects/${selectedProject.id}/analytics/export?${queryParams.toString()}`,
        { credentials: 'include' }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || 'Could not export analytics CSV.');
      }

      const blob = await res.blob();
      const fallbackName = `gami-analytics-${selectedProject.id}-${type}-${range}.csv`;
      const filename = filenameFromDisposition(
        res.headers.get('content-disposition'),
        fallbackName
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('CSV exported', `Downloaded ${filename}`);
    } catch (err: unknown) {
      toast.error('Export failed', (err as Error)?.message || 'Could not export analytics CSV.');
    } finally {
      setExporting(false);
    }
  };

  const tabData = {
    overview,
    users: userMetrics,
    events: eventMetrics,
    gamification: gamificationMetrics,
    delivery: notificationMetrics,
  }[activeTab];
  const waitingForCustomDates = range === 'custom' && (!startDate || !endDate);
  const showSkeleton = loading && !tabData && !waitingForCustomDates;

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <PageHeader
        title="Analytics"
        description="How your users, events and rewards are doing over time."
        actions={
          <>
            <div className="w-28 sm:w-36">
              <Dropdown
                placeholder={exporting ? 'Exporting…' : 'Export'}
                align="right"
                value={null}
                options={[
                  {
                    value: 'all',
                    label: 'Full Report (All Metrics)',
                    sublabel: 'Comprehensive 5-section CSV report',
                    icon: <Download className="w-3.5 h-3.5 text-brand-400" />,
                  },
                  {
                    value: 'users',
                    label: 'Users Directory CSV',
                    sublabel: 'Registered end users list',
                    icon: <Users className="w-3.5 h-3.5 text-success-400" />,
                  },
                  {
                    value: 'events',
                    label: 'Events Log CSV',
                    sublabel: 'Events received',
                    icon: <Activity className="w-3.5 h-3.5 text-info-400" />,
                  },
                  {
                    value: 'xp',
                    label: 'XP History CSV',
                    sublabel: 'XP award transactions',
                    icon: <Coins className="w-3.5 h-3.5 text-warning-400" />,
                  },
                  {
                    value: 'achievements',
                    label: 'Achievements Unlocked CSV',
                    sublabel: 'Unlocked achievements',
                    icon: <Trophy className="w-3.5 h-3.5 text-info-400" />,
                  },
                ]}
                onChange={(val) => {
                  void handleExportCsv(val);
                }}
                variant="orange"
              />
            </div>
            <button
              type="button"
              onClick={() => void fetchAnalytics()}
              disabled={waitingForCustomDates || loading}
              className="grid h-9 w-9 place-items-center bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-300 border border-zinc-700 transition-colors"
              title="Refresh Analytics"
              aria-label="Refresh Analytics"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </>
        }
        toolbar={
          <>
            <SegmentedControl
              label="Time range"
              value={range}
              onChange={handleRangeChange}
              options={VALID_RANGES.map((p) => ({ value: p, label: p.toUpperCase() }))}
            />
            {range === 'custom' && (
              <div className="flex items-center gap-2">
                <Input
                  type="date"
                  aria-label="From"
                  value={startDate}
                  onChange={(e) => {
                    const value = e.target.value;
                    setStartDate(value);
                    updateQuery({ startDate: value });
                  }}
                  className="w-40"
                />
                <span className="text-zinc-400 text-xs">-</span>
                <Input
                  type="date"
                  aria-label="To"
                  value={endDate}
                  onChange={(e) => {
                    const value = e.target.value;
                    setEndDate(value);
                    updateQuery({ endDate: value });
                  }}
                  className="w-40"
                />
                <Button
                  type="button"
                  disabled={!startDate || !endDate || loading}
                  onClick={handleApplyCustomRange}
                >
                  Apply
                </Button>
              </div>
            )}
          </>
        }
      />

      {error && (
        <div role="alert" className="flex items-center justify-between gap-4 border border-danger-800 bg-danger-950/40 p-4 text-xs text-danger-300">
          <span>{error}</span>
          <Button variant="secondary" size="sm" onClick={() => void fetchAnalytics()}>
            Retry
          </Button>
        </div>
      )}

      {waitingForCustomDates && (
        <p className="border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-xs text-zinc-400">
          Choose both a start date and an end date, then click Apply to load custom-range analytics.
        </p>
      )}

      <Tabs
        label="Analytics sections"
        items={ANALYTICS_TABS}
        value={activeTab}
        onChange={(tab) => updateQuery({ tab })}
        className="page-toolbar border-b border-zinc-800"
      />

      {/* Overview Tab Content */}
      {showSkeleton && <TableSkeleton rows={8} />}

      {!showSkeleton && activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
            <SummaryCard title="Total End Users" value={overview?.totalUsers ?? 0} icon={Users} color="text-brand-400" />
            <SummaryCard title="Active Users (Period)" value={overview?.activeUsers ?? 0} icon={TrendingUp} color="text-success-400" />
            <SummaryCard title="Events Received" value={overview?.eventsProcessed ?? 0} icon={Activity} color="text-info-400" />
            <SummaryCard title="Total XP Awarded" value={overview?.xpAwarded ?? 0} icon={Coins} color="text-warning-400" />
            <SummaryCard title="Achievements Unlocked" value={overview?.achievementsUnlocked ?? 0} icon={Trophy} color="text-info-400" />
            <SummaryCard title="Challenges Completed" value={overview?.challengesCompleted ?? 0} icon={Target} color="text-danger-400" />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <DataBox title="User Activity Summary">
              <div className="space-y-3 text-xs">
                <div className="flex justify-between py-2 border-b border-zinc-800">
                  <span className="text-zinc-400">Total Registered Users:</span>
                  <span className="text-white font-bold">{userMetrics?.totalUsers ?? 0}</span>
                </div>
                <div className="flex justify-between py-2 border-b border-zinc-800">
                  <span className="text-zinc-400">New Users in Range:</span>
                  <span className="text-success-400 font-bold">+{userMetrics?.newUsers ?? 0}</span>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-zinc-400">Active Users in Range:</span>
                  <span className="text-info-400 font-bold">{userMetrics?.activeUsers ?? 0}</span>
                </div>
              </div>
            </DataBox>

            <DataBox title="Gamification Summary">
              <div className="space-y-3 text-xs">
                <div className="flex justify-between py-2 border-b border-zinc-800">
                  <span className="text-zinc-400">Total XP Awarded:</span>
                  <span className="text-warning-400 font-bold">{gamificationMetrics?.totalXpAwarded ?? 0} XP</span>
                </div>
                <div className="flex justify-between py-2 border-b border-zinc-800">
                  <span className="text-zinc-400">Avg XP Per Active User:</span>
                  <span className="text-white font-bold">{gamificationMetrics?.avgXpPerUser ?? 0} XP</span>
                </div>
                <div className="flex justify-between py-2">
                  <span className="text-zinc-400">Challenge Completion Rate:</span>
                  <span className="text-danger-400 font-bold">{gamificationMetrics?.challenges?.completionRatePercent ?? 0}%</span>
                </div>
              </div>
            </DataBox>
          </div>
        </div>
      )}

      {/* User Growth Tab */}
      {!showSkeleton && activeTab === 'users' && (
        <DataBox title="User Growth Over Time">
          {userMetrics?.userGrowthOverTime?.length === 0 ? (
            <p className="text-xs text-zinc-400 py-8 text-center">No user registration activity recorded in this period.</p>
          ) : (
            <div className="space-y-2">
              {userMetrics?.userGrowthOverTime?.map((item, idx) => (
                <div key={idx} className="flex items-center justify-between text-xs font-mono py-1.5 border-b border-zinc-800/60">
                  <span className="text-zinc-400">{item.date}</span>
                  <span className="text-success-400 font-bold">+{item.count} new users</span>
                </div>
              ))}
            </div>
          )}
        </DataBox>
      )}

      {/* Event Volume Tab */}
      {!showSkeleton && activeTab === 'events' && (
        <div className="space-y-6">
          <DataBox title="Top event types">
            {eventMetrics?.topEventTypes?.length === 0 ? (
              <p className="text-xs text-zinc-400 py-8 text-center">No events in this period.</p>
            ) : (
              <div className="divide-y divide-zinc-800">
                {eventMetrics?.topEventTypes?.map((row, idx) => (
                  <div key={idx} className="flex items-center justify-between py-2.5 text-xs font-mono">
                    <span className="text-info-400 font-bold">{row.type}</span>
                    <span className="text-zinc-300">{row.count} events</span>
                  </div>
                ))}
              </div>
            )}
          </DataBox>
        </div>
      )}

      {/* Gamification Tab */}
      {!showSkeleton && activeTab === 'gamification' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <DataBox title="Most Popular Achievements">
              {gamificationMetrics?.topAchievements?.length === 0 ? (
                <p className="text-xs text-zinc-400 py-8 text-center">No achievements unlocked yet.</p>
              ) : (
                <div className="divide-y divide-zinc-800">
                  {gamificationMetrics?.topAchievements?.map((ach, idx) => (
                    <div key={idx} className="flex items-center justify-between py-2 text-xs font-mono">
                      <span className="text-info-400 font-bold">{ach.name}</span>
                      <span className="text-zinc-300">{ach.unlockedCount} unlocked</span>
                    </div>
                  ))}
                </div>
              )}
            </DataBox>

            <DataBox title="Most Triggered Gamification Rules">
              {gamificationMetrics?.topTriggeredRules?.length === 0 ? (
                <p className="text-xs text-zinc-400 py-8 text-center">No rule executions recorded.</p>
              ) : (
                <div className="divide-y divide-zinc-800">
                  {gamificationMetrics?.topTriggeredRules?.map((rule, idx) => (
                    <div key={idx} className="flex items-center justify-between py-2 text-xs font-mono">
                      <div>
                        <span className="text-brand-400 font-bold block">{rule.name}</span>
                        <span className="text-xs text-zinc-400">Trigger: {rule.trigger}</span>
                      </div>
                      <span className="text-zinc-300">{rule.executionCount} executions</span>
                    </div>
                  ))}
                </div>
              )}
            </DataBox>
          </div>
        </div>
      )}

      {/* Delivery & Integrations Tab */}
      {!showSkeleton && activeTab === 'delivery' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <DataBox title="In-App & Email Notifications">
            <div className="space-y-3 text-xs">
              <div className="flex justify-between py-2 border-b border-zinc-800">
                <span className="text-zinc-400">In-App Notifications Generated:</span>
                <span className="text-white font-bold">{notificationMetrics?.inAppNotificationsGenerated ?? 0}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-zinc-800">
                <span className="text-zinc-400">Emails sent:</span>
                <span className="text-success-400 font-bold">{notificationMetrics?.outbox?.completed ?? 0}</span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-zinc-400">Emails failed:</span>
                <span className="text-danger-400 font-bold">{notificationMetrics?.outbox?.failed ?? 0}</span>
              </div>
            </div>
          </DataBox>

          <DataBox title="Webhooks & Integrations">
            <div className="space-y-3 text-xs">
              <div className="flex justify-between py-2 border-b border-zinc-800">
                <span className="text-zinc-400">Webhooks Delivered:</span>
                <span className="text-success-400 font-bold">{integrationMetrics?.webhooks?.delivered ?? 0}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-zinc-800">
                <span className="text-zinc-400">Webhooks Failed:</span>
                <span className="text-danger-400 font-bold">{integrationMetrics?.webhooks?.failed ?? 0}</span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-zinc-400">External Integrations Delivered:</span>
                <span className="text-info-400 font-bold">{integrationMetrics?.integrations?.delivered ?? 0}</span>
              </div>
            </div>
          </DataBox>
        </div>
      )}
    </div>
  );
}

export default function AnalyticsPage() {
  return (
    <Suspense fallback={<TableSkeleton rows={8} />}>
      <AnalyticsContent />
    </Suspense>
  );
}

function SummaryCard({ title, value, icon: Icon, color }: { title: string; value: string | number; icon: LucideIcon; color: string }) {
  return (
    <div className="bg-zinc-900 border border-zinc-800 p-4 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-zinc-400">{title}</span>
        <Icon className={`w-4 h-4 ${color}`} />
      </div>
      <div className={`text-xl font-bold ${color}`}>{value.toLocaleString()}</div>
    </div>
  );
}

function DataBox({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-zinc-900 border border-zinc-800 p-5 space-y-4">
      <h3 className="text-xs font-bold text-white border-b border-zinc-800 pb-2">{title}</h3>
      {children}
    </div>
  );
}
