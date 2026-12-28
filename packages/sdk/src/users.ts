import { projectPath, type HttpClient } from './http.js';
import type {
  CreateUserParams,
  DeleteUserParams,
  GetUserByExternalIdParams,
  GetUserParams,
  ListUsersParams,
  UpdateUserParams,
  UserListResponse,
  UserRecord,
} from './types.js';

export class UsersResource {
  constructor(private readonly http: HttpClient) {}

  /**
   * List project end-users with pagination and search filtering.
   * Calls GET /api/projects/:projectId/users
   */
  public async list(params: ListUsersParams): Promise<UserListResponse> {

    return this.http.request<UserListResponse>({
      method: 'GET',
      path: projectPath(params.projectId, `/users`),
      query: {
        page: params.page ?? 1,
        limit: params.limit ?? 25,
        search: params.search,
      },
      signal: params.signal,
    });
  }

  /**
   * Retrieve basic user profile by Gami internal ID.
   * Calls GET /api/projects/:projectId/users/:userId
   */
  public async get(params: GetUserParams): Promise<UserRecord> {
    if (!params.userId) {
      throw new Error('userId is required for gami.users.get()');
    }

    return this.http.request<UserRecord>({
      method: 'GET',
      path: projectPath(params.projectId, `/users/${encodeURIComponent(params.userId)}`),
      signal: params.signal,
    });
  }

  /**
   * Retrieve user profile by external ID.
   * Calls GET /api/projects/:projectId/users/by-external-id/:externalId
   */
  public async getByExternalId(params: GetUserByExternalIdParams): Promise<UserRecord> {
    if (!params.externalId) {
      throw new Error('externalId is required for gami.users.getByExternalId()');
    }

    const encodedExternalId = encodeURIComponent(params.externalId);

    return this.http.request<UserRecord>({
      method: 'GET',
      path: projectPath(params.projectId, `/users/by-external-id/${encodedExternalId}`),
      signal: params.signal,
    });
  }

  /**
   * Manually create a new end-user in the project (Owner/Admin API Key scope).
   * Calls POST /api/projects/:projectId/users
   */
  public async create(params: CreateUserParams): Promise<UserRecord> {
    if (!params.externalId) {
      throw new Error('externalId is required for gami.users.create()');
    }

    return this.http.request<UserRecord>({
      method: 'POST',
      path: projectPath(params.projectId, `/users`),
      body: {
        externalId: params.externalId,
        name: params.name,
        email: params.email,
        avatarUrl: params.avatarUrl,
        metadata: params.metadata || {},
      },
      signal: params.signal,
    });
  }

  /**
   * Update user profile information or reactivate a deactivated user (Owner/Admin API Key scope).
   * Calls PATCH /api/projects/:projectId/users/:userId
   */
  public async update(params: UpdateUserParams): Promise<UserRecord> {
    if (!params.userId) {
      throw new Error('userId is required for gami.users.update()');
    }

    return this.http.request<UserRecord>({
      method: 'PATCH',
      path: projectPath(params.projectId, `/users/${encodeURIComponent(params.userId)}`),
      body: {
        name: params.name,
        email: params.email,
        avatarUrl: params.avatarUrl,
        metadata: params.metadata,
        active: params.active,
      },
      signal: params.signal,
    });
  }

  /**
   * Soft-deactivate a user while preserving historical gamification data (Owner/Admin API Key scope).
   * Calls DELETE /api/projects/:projectId/users/:userId
   */
  public async delete(
    params: DeleteUserParams
  ): Promise<{ success: boolean; message: string; user: UserRecord }> {
    if (!params.userId) {
      throw new Error('userId is required for gami.users.delete()');
    }

    return this.http.request<{ success: boolean; message: string; user: UserRecord }>({
      method: 'DELETE',
      path: projectPath(params.projectId, `/users/${encodeURIComponent(params.userId)}`),
      signal: params.signal,
    });
  }

  /**
   * Permanently delete a user and their personal data. This can't be undone.
   * Calls POST /v1/users/:userId/erase
   */
  public async erase(params: DeleteUserParams): Promise<{ success: boolean; message: string }> {
    if (!params.userId) {
      throw new Error('userId is required for gami.users.erase()');
    }

    return this.http.request<{ success: boolean; message: string }>({
      method: 'POST',
      path: projectPath(params.projectId, `/users/${encodeURIComponent(params.userId)}/erase`),
      body: { confirm: true },
      signal: params.signal,
    });
  }
}
