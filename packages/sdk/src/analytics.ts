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

  private request<T>(projectId: string, endpoint: string, options?: AnalyticsQueryOptions): Promise<T> {
    const { signal, ...query } = options ?? {};
    return this.http.request<T>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/analytics/${endpoint}`,
      query: query as Record<string, string | number | boolean | undefined | null>,
      signal,
    });
  }

  /**
   * Fetch overview metrics (users, events, XP, achievements, challenges) for a project.
   */
  async getOverview(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsOverviewResponse> {
    return this.request<AnalyticsOverviewResponse>(projectId, 'overview', options);
  }

  /**
   * Fetch user growth, new user, and active user metrics.
   */
  async getUsers(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsUsersResponse> {
    return this.request<AnalyticsUsersResponse>(projectId, 'users', options);
  }

  /**
   * Fetch event volume trend and top event types.
   */
  async getEvents(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsEventsResponse> {
    return this.request<AnalyticsEventsResponse>(projectId, 'events', options);
  }

  /**
   * Fetch gamification metrics (XP awarded, top achievements, challenges, top rules).
   */
  async getGamification(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsGamificationResponse> {
    return this.request<AnalyticsGamificationResponse>(projectId, 'gamification', options);
  }

  /**
   * Fetch in-app and email notification metrics.
   */
  async getNotifications(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsNotificationsResponse> {
    return this.request<AnalyticsNotificationsResponse>(projectId, 'notifications', options);
  }

  /**
   * Fetch webhook and external integration delivery status metrics.
   */
  async getIntegrations(projectId: string, options?: AnalyticsQueryOptions): Promise<AnalyticsIntegrationsResponse> {
    return this.request<AnalyticsIntegrationsResponse>(projectId, 'integrations', options);
  }

  /**
   * Download CSV analytics report as string.
   */
  async export(projectId: string, options?: AnalyticsQueryOptions): Promise<string> {
    return this.request<string>(projectId, 'export', options);
  }
}
