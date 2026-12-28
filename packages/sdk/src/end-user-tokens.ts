import { projectPath, type HttpClient } from './http.js';
import type { RequestOptions } from './types.js';

export interface CreateEndUserTokenParams extends RequestOptions {
  /** Your own ID for the user, or their Gami.Fied ID. */
  userId: string;
  /** How long the token lasts, from 60 to 3600 seconds. Defaults to 900. */
  expiresInSeconds?: number;
  /**
   * What the token may do for its user. `read`, the default, only reads their data. `write` also
   * lets them buy rewards, add friends, give kudos, use an invite code and register a device.
   */
  access?: 'read' | 'write';
}

export interface EndUserTokenResponse {
  token: string;
  expiresAt: string;
  access: 'read' | 'write';
}

/** Tokens for your frontend. Call this on your server, then pass the token to the browser. */
export class EndUserTokensResource {
  constructor(private readonly http: HttpClient) {}

  public create(params: CreateEndUserTokenParams): Promise<EndUserTokenResponse> {
    const { signal, ...body } = params;
    return this.http.request<EndUserTokenResponse>({
      method: 'POST',
      path: '/v1/end-user-tokens',
      body,
      signal,
    });
  }

  /**
   * Ends every token made for this user so far. Call it when they sign out of your app, so a token
   * left in a browser stops working before it expires.
   */
  public revoke(userId: string, options?: RequestOptions): Promise<{ revoked: boolean }> {
    return this.http.request<{ revoked: boolean }>({
      method: 'POST',
      path: projectPath(undefined, `/users/${encodeURIComponent(userId)}/tokens/revoke`),
      signal: options?.signal,
    });
  }
}
