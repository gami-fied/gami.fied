import type { HttpClient } from './http.js';
import type {
  AnalyticsEventsResponse,
  AnalyticsGamificationResponse,
  AnalyticsIntegrationsResponse,
  AnalyticsNotificationsResponse,
  AnalyticsOverviewResponse,
  AnalyticsQueryOptions,
  AnalyticsUsersResponse,
} from './types.js';

export class AnalyticsResource {
  constructor(private http: HttpClient) {}

  private splitOptions(options?: AnalyticsQueryOptions): {
    query: Record<string, string | number | boolean | undefined | null>;
    signal?: AbortSignal;
  } {
    const { signal, ...query } = options ?? {};
    return {
      query: query as Record<string, string | number | boolean | undefined | null>,
      signal,
    };
  }

  /**
   * Fetch overview metrics (users, events, XP, achievements, challenges) for a project.
   */
  async getOverview(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsOverviewResponse> {
    const { query, signal } = this.splitOptions(options);
    return this.http.request<AnalyticsOverviewResponse>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/analytics/overview`,
      query,
      signal,
    });
  }

  /**
   * Fetch user growth, new user, and active user metrics.
   */
  async getUsers(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsUsersResponse> {
    const { query, signal } = this.splitOptions(options);
    return this.http.request<AnalyticsUsersResponse>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/analytics/users`,
      query,
      signal,
    });
  }

  /**
   * Fetch event volume trend and top event types.
   */
  async getEvents(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsEventsResponse> {
    const { query, signal } = this.splitOptions(options);
    return this.http.request<AnalyticsEventsResponse>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/analytics/events`,
      query,
      signal,
    });
  }

  /**
   * Fetch gamification metrics (XP awarded, top achievements, challenges, top rules).
   */
  async getGamification(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsGamificationResponse> {
    const { query, signal } = this.splitOptions(options);
    return this.http.request<AnalyticsGamificationResponse>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/analytics/gamification`,
      query,
      signal,
    });
  }

  /**
   * Fetch in-app and email notification metrics.
   */
  async getNotifications(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsNotificationsResponse> {
    const { query, signal } = this.splitOptions(options);
    return this.http.request<AnalyticsNotificationsResponse>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/analytics/notifications`,
      query,
      signal,
    });
  }

  /**
   * Fetch webhook and external integration delivery status metrics.
   */
  async getIntegrations(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsIntegrationsResponse> {
    const { query, signal } = this.splitOptions(options);
    return this.http.request<AnalyticsIntegrationsResponse>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/analytics/integrations`,
      query,
      signal,
    });
  }

  /**
   * Download CSV analytics report as string.
   */
  async export(projectId: string, options?: AnalyticsQueryOptions): Promise<string> {
    const { query, signal } = this.splitOptions(options);
    return this.http.request<string>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/analytics/export`,
      query,
      signal,
    });
  }
}
