import { projectPath, type HttpClient } from './http.js';
import type {
  ChallengeRecord,
  ChallengeSummaryResponse,
  GetChallengeParams,
  ListChallengesParams,
  ListUserChallengesParams,
  UserChallengeProgressRecord,
} from './types.js';

export class ChallengesResource {
  constructor(private readonly http: HttpClient) {}

  /**
   * List all configured challenges and quests in a project.
   * Calls GET /api/projects/:projectId/challenges
   */
  public async list(params: ListChallengesParams): Promise<ChallengeRecord[]> {

    return this.http.request<ChallengeRecord[]>({
      method: 'GET',
      path: projectPath(params.projectId, `/challenges`),
      signal: params.signal,
    });
  }

  /**
   * Get details of a single challenge definition.
   * Calls GET /api/projects/:projectId/challenges/:challengeId
   */
  public async get(params: GetChallengeParams): Promise<ChallengeRecord> {
    if (!params.challengeId) {
      throw new Error('challengeId is required for gami.challenges.get()');
    }

    return this.http.request<ChallengeRecord>({
      method: 'GET',
      path: projectPath(params.projectId, `/challenges/${encodeURIComponent(params.challengeId)}`),
      signal: params.signal,
    });
  }

  /**
   * Get project challenge summary metrics.
   * Calls GET /api/projects/:projectId/challenges/summary
   */
  public async summary(params: { projectId?: string; signal?: AbortSignal }): Promise<ChallengeSummaryResponse> {

    return this.http.request<ChallengeSummaryResponse>({
      method: 'GET',
      path: projectPath(params.projectId, `/challenges/summary`),
      signal: params.signal,
    });
  }

  /**
   * List a user's active challenge progress & completed status.
   * Calls GET /api/projects/:projectId/users/:userId/challenges
   */
  public async listForUser(
    params: ListUserChallengesParams
  ): Promise<UserChallengeProgressRecord[]> {
    if (!params.userId) {
      throw new Error('userId is required for gami.challenges.listForUser()');
    }

    return this.http.request<UserChallengeProgressRecord[]>({
      method: 'GET',
      path: projectPath(params.projectId, `/users/${encodeURIComponent(params.userId)}/challenges`),
      signal: params.signal,
    });
  }

  /**
   * Get user's progress for a specific challenge.
   * Calls GET /api/projects/:projectId/users/:userId/challenges/:challengeId
   */
  public async getForUser(params: {
    projectId?: string;
    userId: string;
    challengeId: string;
    signal?: AbortSignal;
  }): Promise<UserChallengeProgressRecord> {
    if (!params.userId) {
      throw new Error('userId is required for gami.challenges.getForUser()');
    }
    if (!params.challengeId) {
      throw new Error('challengeId is required for gami.challenges.getForUser()');
    }

    return this.http.request<UserChallengeProgressRecord>({
      method: 'GET',
      path: projectPath(
        params.projectId,
        `/users/${encodeURIComponent(params.userId)}/challenges/${encodeURIComponent(params.challengeId)}`
      ),
      signal: params.signal,
    });
  }
}
