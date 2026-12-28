import type { HttpClient } from './http.js';
import type {
  BatchEventIngestionResponse,
  EventIngestionResponse,
  ReplayEventParams,
  TrackBatchParams,
  TrackEventParams,
} from './types.js';

export class EventsResource {
  constructor(private readonly http: HttpClient) {}

  /**
   * Track a gamification event for a user or external user ID.
   * Emits POST /v1/events to the Gami event ingestion pipeline.
   * Pass `wait: true` to send `?wait=true` and receive evaluated rewards once processed.
   *
   * @example
   * ```ts
   * const res = await gami.events.track({
   *   projectId: 'prj_123',
   *   userId: 'usr_123',
   *   type: 'purchase',
   *   properties: { amount: 4999, productId: 'premium' }
   * });
   * ```
   */
  public async track(params: TrackEventParams): Promise<EventIngestionResponse> {
    if (!params.type) {
      throw new Error('type is required for gami.events.track()');
    }

    const userId = params.userId || params.externalId;
    const occurredAt =
      params.occurredAt instanceof Date ? params.occurredAt.toISOString() : params.occurredAt;

    const payloadBody = {
      event: params.type,
      user_id: userId,
      payload: params.properties || {},
      occurred_at: occurredAt,
      idempotency_key: params.idempotencyKey,
    };

    return this.http.request<EventIngestionResponse>({
      method: 'POST',
      path: '/v1/events',
      query: params.wait ? { wait: 'true' } : undefined,
      body: payloadBody,
      idempotencyKey: params.idempotencyKey,
      signal: params.signal,
    });
  }

  /**
   * Track up to 100 gamification events in a single request.
   * Emits POST /v1/events/batch. Each event succeeds or fails independently.
   */
  public async trackBatch(params: TrackBatchParams): Promise<BatchEventIngestionResponse> {
    if (!Array.isArray(params.events) || params.events.length === 0) {
      throw new Error('events must be a non-empty array for gami.events.trackBatch()');
    }

    const events = params.events.map((item, index) => {
      if (!item.type) {
        throw new Error(`type is required for event at index ${index} in gami.events.trackBatch()`);
      }
      const userId = item.userId || item.externalId;
      const occurredAt =
        item.occurredAt instanceof Date ? item.occurredAt.toISOString() : item.occurredAt;
      return {
        event: item.type,
        user_id: userId,
        payload: item.properties || {},
        occurred_at: occurredAt,
        idempotency_key: item.idempotencyKey,
      };
    });

    return this.http.request<BatchEventIngestionResponse>({
      method: 'POST',
      path: '/v1/events/batch',
      body: { events },
      signal: params.signal,
    });
  }

  /**
   * Alias for track() providing developer-friendly property naming.
   *
   * @example
   * ```ts
   * await gami.events.ingest({
   *   projectId: 'prj_123',
   *   externalId: 'user_123',
   *   event: 'purchase',
   *   payload: { amount: 4999 }
   * });
   * ```
   */
  public async ingest(params: {
    projectId?: string;
    externalId?: string;
    userId?: string;
    event?: string;
    type?: string;
    payload?: Record<string, unknown>;
    properties?: Record<string, unknown>;
    occurredAt?: string | Date;
    idempotencyKey?: string;
    wait?: boolean;
    signal?: AbortSignal;
  }): Promise<EventIngestionResponse> {
    const eventName = params.event || params.type;
    if (!eventName) {
      throw new Error('event (or type) is required for gami.events.ingest()');
    }
    return this.track({
      projectId: params.projectId,
      externalId: params.externalId,
      userId: params.userId,
      type: eventName,
      properties: params.payload || params.properties,
      occurredAt: params.occurredAt,
      idempotencyKey: params.idempotencyKey,
      wait: params.wait,
      signal: params.signal,
    });
  }

  /**
   * Replay an event for evaluation (Owner/Admin).
   * Calls POST /api/projects/:projectId/events/:eventId/replay
   */
  public async replay(params: ReplayEventParams): Promise<{
    message: string;
    eventId: string;
    outboxId: string;
    replayedAt: string;
  }> {
    if (!params.projectId) {
      throw new Error('projectId is required for gami.events.replay()');
    }
    if (!params.eventId) {
      throw new Error('eventId is required for gami.events.replay()');
    }

    return this.http.request<{
      message: string;
      eventId: string;
      outboxId: string;
      replayedAt: string;
    }>({
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(params.projectId)}/events/${encodeURIComponent(params.eventId)}/replay`,
      signal: params.signal,
    });
  }
}
