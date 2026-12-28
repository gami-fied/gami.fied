import type { HttpClient } from './http.js';
import type { BoxOpenResult, LeaderboardPrizeInfo, PassClaimResult, PassLane, PlayerBox, PlayerCosmetic, PlayerGoal, PlayerJourney, PlayerPass, PlayerTeam, TeamSummary, WornCosmetics } from './mechanics.js';
import { connectLive, type LiveConnection, type LiveHandlers } from './stream.js';
import type { RequestOptions } from './types.js';

export interface MeResponse {
  externalId: string;
  name: string | null;
  /** The language saved for the player, such as `pt-BR`, or null. */
  locale: string | null;
  totalXp: number;
  level: { number: number; name: string } | null;
  xpToNextLevel: number | null;
  progressPercent: number | null;
  /** The title, frame and items the player is wearing. */
  cosmetics: WornCosmetics;
}

/** The parts of a browser's service worker registration this file uses, so it compiles without the DOM types. */
interface BrowserSubscription {
  toJSON: () => { endpoint?: string; keys?: Record<string, string> };
  unsubscribe: () => Promise<boolean>;
}
interface BrowserRegistration {
  pushManager: {
    getSubscription: () => Promise<BrowserSubscription | null>;
    subscribe: (options: { userVisibleOnly: boolean; applicationServerKey: string }) => Promise<BrowserSubscription>;
  };
}

/** The signed-in end user's own data. Use with an `endUserToken`, which is safe in a browser. */
export class MeResource {
  constructor(private readonly http: HttpClient) {}

  public get(options?: RequestOptions): Promise<MeResponse> {
    return this.http.request<MeResponse>({ method: 'GET', path: '/v1/me', signal: options?.signal });
  }

  /**
   * Listens for this player's notifications and XP changes as they happen, for instant toasts.
   * It reconnects on its own and resumes where it stopped. Call `close()` when the page unmounts.
   *
   * ```ts
   * const live = gami.me.subscribe({ onNotification: (n) => toast(n.title, n.message) });
   * // later
   * live.close();
   * ```
   */
  public subscribe(handlers: LiveHandlers): LiveConnection {
    return connectLive((init) => this.http.openStream('/v1/me/stream', init), handlers, {
      onUnauthorized: this.http.canRefreshToken
        ? async () => Boolean(await this.http.refreshToken())
        : undefined,
    });
  }

  public achievements(options?: RequestOptions) {
    return this.http.request<{
      data: { key: string; name: string; description: string | null; awardedAt: string }[];
    }>({ method: 'GET', path: '/v1/me/achievements', signal: options?.signal });
  }

  /** How far the player is toward each achievement, including ones given by a rule. Secret ones appear once earned. */
  public achievementProgress(options?: RequestOptions) {
    return this.http.request<{
      data: {
        key: string;
        name: string;
        description: string | null;
        iconUrl: string | null;
        earned: boolean;
        tier: number;
        tierCount: number;
        tierName: string | null;
        value: number;
        nextTarget: number | null;
        fraction: number;
        complete: boolean;
      }[];
    }>({ method: 'GET', path: '/v1/me/achievements/progress', signal: options?.signal });
  }

  /** The player's streaks as of now. `atRisk` is true until they are active in the current period. */
  public streaks(options?: RequestOptions) {
    return this.http.request<{
      data: {
        key: string;
        name: string;
        cadence: 'daily' | 'weekly';
        current: number;
        longest: number;
        freezes: number;
        atRisk: boolean;
        timeZone: string;
        lastActivityAt: string | null;
      }[];
    }>({ method: 'GET', path: '/v1/me/streaks', signal: options?.signal });
  }

  public challenges(options?: RequestOptions) {
    return this.http.request<{
      data: {
        key: string;
        name: string;
        description: string | null;
        iconUrl: string | null;
        type: 'counter' | 'steps';
        recurrence: 'daily' | 'weekly' | null;
        target: number;
        progress: number;
        completed: boolean;
        /** True for a step of a journey whose earlier steps are not finished. */
        locked: boolean;
        periodEndsAt: string | null;
        steps: { name: string; done: boolean }[] | null;
      }[];
    }>({ method: 'GET', path: '/v1/me/challenges', signal: options?.signal });
  }

  /**
   * The player's inbox, newest first, with which are unread and how many unread there are in all.
   * `before` takes the `createdAt` of the last notification you have, to page back.
   */
  public notifications(options: { unread?: boolean; limit?: number; before?: string; signal?: AbortSignal } = {}) {
    return this.http.request<{
      data: { id: string; type: string; title: string; message: string; readAt: string | null; read: boolean; createdAt: string }[];
      unreadCount: number;
      hasMore: boolean;
    }>({ method: 'GET', path: '/v1/me/notifications', query: { unread: options.unread ? 'true' : undefined, limit: options.limit, before: options.before }, signal: options.signal });
  }

  /** How many notifications the player has not read. A cheap call for a badge on a bell. */
  public unreadCount(options?: RequestOptions) {
    return this.http.request<{ unreadCount: number }>({ method: 'GET', path: '/v1/me/notifications/unread-count', signal: options?.signal });
  }

  /** Marks one notification read. A read-only token is enough. */
  public markNotificationRead(notificationId: string, options?: RequestOptions) {
    return this.http.request<{ marked: number; unreadCount: number }>({ method: 'POST', path: `/v1/me/notifications/${encodeURIComponent(notificationId)}/read`, signal: options?.signal });
  }

  /** Marks every notification read. A read-only token is enough. */
  public markAllNotificationsRead(options?: RequestOptions) {
    return this.http.request<{ marked: number; unreadCount: number }>({ method: 'POST', path: '/v1/me/notifications/read-all', signal: options?.signal });
  }

  /** The top players for a period and the player's own place. Names and XP only, so it is safe to show. */
  /**
   * `scope: 'friends'` ranks the player among their friends, `segment` uses a segment's key, and
   * `sameAs: 'metadata.country'` ranks people who share the player's own value, such as their country.
   */
  public leaderboard(options: { period?: 'all_time' | 'daily' | 'weekly' | 'monthly'; limit?: number; scope?: 'everyone' | 'friends'; segment?: string; sameAs?: string; signal?: AbortSignal } = {}) {
    type Entry = { rank: number; name: string | null; avatarUrl: string | null; xp: number; levelName: string | null; title: string | null; frameUrl: string | null; isMe: boolean };
    return this.http.request<{ period: string; total: number; entries: Entry[]; me: Entry | null }>({
      method: 'GET',
      path: '/v1/me/leaderboard',
      query: { period: options.period, limit: options.limit, scope: options.scope === 'friends' ? 'friends' : undefined, segment: options.segment, sameAs: options.sameAs },
      signal: options.signal,
    });
  }

  /**
   * Registers this phone for push notifications. Call it each time the app starts, with the token
   * the phone's push service gave you. A phone belongs to the player who registered it last.
   */
  public registerDevice(device: { token: string; platform: 'ios' | 'android' }, options?: RequestOptions) {
    return this.http.request<{ registered: boolean }>({ method: 'POST', path: '/v1/me/devices', body: device, signal: options?.signal });
  }

  /**
   * Stops push notifications to a phone or a browser, for example when the player signs out. Pass
   * the device token, or a browser subscription's `endpoint`.
   */
  public unregisterDevice(token: string, options?: RequestOptions) {
    return this.http.request<{ removed: boolean }>({ method: 'POST', path: '/v1/me/devices/remove', body: { token }, signal: options?.signal });
  }

  /** As `unregisterDevice`, with the token in the address. Only for short tokens. */
  public deleteDevice(token: string, options?: RequestOptions) {
    return this.http.request<{ removed: boolean }>({ method: 'DELETE', path: `/v1/me/devices/${encodeURIComponent(token)}`, signal: options?.signal });
  }

  /** The key a browser subscribes with. It is the public half of the project's key pair. */
  public webPushKey(options?: RequestOptions) {
    return this.http.request<{ publicKey: string }>({ method: 'GET', path: '/v1/me/push/web-key', signal: options?.signal });
  }

  /** Registers a browser's push subscription: pass `subscription.toJSON()`. */
  public registerWebPush(subscription: { endpoint?: string; keys?: Record<string, string> }, options?: RequestOptions) {
    return this.http.request<{ registered: boolean }>({ method: 'POST', path: '/v1/me/devices', body: { platform: 'web', subscription }, signal: options?.signal });
  }

  /**
   * Turns on notifications in this browser: asks the player for permission, subscribes through
   * your service worker, and registers the subscription. Call it from a click, because browsers
   * only ask for permission after one. Returns why it did not happen when it did not.
   *
   * ```ts
   * const result = await gami.me.enableWebPush({ serviceWorker: '/gami-push-worker.js' });
   * if (!result.enabled) console.log(result.reason);
   * ```
   */
  public async enableWebPush(options: { serviceWorker: string }): Promise<{ enabled: true; endpoint: string } | { enabled: false; reason: 'unsupported' | 'denied' | 'not_set_up' }> {
    const scope = globalThis as unknown as {
      navigator?: { serviceWorker?: { register: (url: string) => Promise<unknown>; ready: Promise<BrowserRegistration> } };
      Notification?: { requestPermission: () => Promise<string> };
      PushManager?: unknown;
    };
    if (!scope.navigator?.serviceWorker || !scope.Notification || !scope.PushManager) return { enabled: false, reason: 'unsupported' };

    let publicKey: string;
    try {
      publicKey = (await this.webPushKey()).publicKey;
    } catch {
      return { enabled: false, reason: 'not_set_up' };
    }
    if ((await scope.Notification.requestPermission()) !== 'granted') return { enabled: false, reason: 'denied' };

    await scope.navigator.serviceWorker.register(options.serviceWorker);
    const registration = await scope.navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    const subscription = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey }));
    const json = subscription.toJSON();
    await this.registerWebPush(json);
    return { enabled: true, endpoint: json.endpoint ?? '' };
  }

  /** Turns notifications off in this browser and forgets its subscription. */
  public async disableWebPush(): Promise<boolean> {
    const scope = globalThis as unknown as { navigator?: { serviceWorker?: { getRegistration: () => Promise<BrowserRegistration | undefined> } } };
    const registration = await scope.navigator?.serviceWorker?.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return false;
    const endpoint = subscription.toJSON().endpoint;
    await subscription.unsubscribe();
    if (endpoint) await this.unregisterDevice(endpoint);
    return true;
  }

  /** What the player can spend, one balance per currency. Expired points are not counted. */
  public wallets(options?: RequestOptions) {
    return this.http.request<{ data: { currency: string; name: string; symbol: string | null; balance: number }[] }>({ method: 'GET', path: '/v1/me/wallets', signal: options?.signal });
  }

  /** The store, cheapest first, with whether this player can afford each reward and whether it is in stock. */
  public store(options?: RequestOptions) {
    return this.http.request<{
      data: {
        key: string;
        name: string;
        description: string | null;
        imageUrl: string | null;
        currency: string;
        currencyName: string;
        currencySymbol: string | null;
        cost: number;
        inStock: boolean;
        affordable: boolean;
      }[];
    }>({ method: 'GET', path: '/v1/me/rewards', signal: options?.signal });
  }

  /**
   * Buys a reward with the player's points. Rejects with a 409 and a `code` of `INSUFFICIENT_POINTS`,
   * `OUT_OF_STOCK`, `OUT_OF_CODES` or `LIMIT_REACHED` when it cannot be bought. Pass an
   * `idempotencyKey` so that a retry after a network error does not buy twice. Needs a token
   * created with `access: 'write'`.
   */
  public redeem(rewardKey: string, options: { idempotencyKey?: string; signal?: AbortSignal } = {}) {
    const { idempotencyKey, signal } = options;
    return this.http.request<{ id: string; reward: string; cost: number; status: 'pending' | 'fulfilled' | 'cancelled'; code: string | null; duplicate: boolean }>({
      method: 'POST',
      path: `/v1/me/rewards/${encodeURIComponent(rewardKey)}/redeem`,
      body: { idempotencyKey },
      idempotencyKey,
      signal,
    });
  }

  /** The player's 50 most recent purchases, with any code they were given. */
  public redemptions(options?: RequestOptions) {
    return this.http.request<{
      data: { id: string; reward: string; cost: number; status: 'pending' | 'fulfilled' | 'cancelled'; code: string | null; createdAt: string }[];
    }>({ method: 'GET', path: '/v1/me/redemptions', signal: options?.signal });
  }

  /** The player's group in each league this season, with who is moving up and down. */
  public leagues(options?: RequestOptions) {
    type Row = { rank: number; name: string | null; avatarUrl: string | null; xp: number; zone: 'promotion' | 'relegation' | 'safe'; isMe: boolean };
    return this.http.request<{ data: { league: { key: string; name: string }; tier: number; tierName: string; groupNo: number; seasonEndsAt: string; standings: Row[] }[] }>({ method: 'GET', path: '/v1/me/leagues', signal: options?.signal });
  }

  /** The player's invite code and how their invites went. Share the code; friends use it with `useReferral`. */
  public referral(options?: RequestOptions) {
    return this.http.request<{ code: string; invited: number; rewarded: number; pending: number }>({ method: 'GET', path: '/v1/me/referral', signal: options?.signal });
  }

  /** Uses a friend's invite code. Works once, in the player's first 30 days. */
  public useReferral(code: string, options?: RequestOptions) {
    return this.http.request<{ status: 'pending' | 'rewarded' | 'capped' }>({ method: 'POST', path: '/v1/me/referral', body: { code }, signal: options?.signal });
  }

  /** Friends, found by their invite code so nobody's ID is exposed. */
  public friends(options?: RequestOptions) {
    return this.http.request<{ data: { name: string | null; avatarUrl: string | null; totalXp: number; code: string | null }[] }>({ method: 'GET', path: '/v1/me/friends', signal: options?.signal });
  }

  /**
   * Asks the player with this code to be friends. They become friends once the other player
   * accepts, or straight away if that player had already asked. Needs a token with `access: 'write'`.
   */
  public addFriend(code: string, options?: RequestOptions) {
    return this.http.request<{ friends: boolean; status: 'friends' | 'requested' }>({ method: 'POST', path: '/v1/me/friends', body: { code }, signal: options?.signal });
  }

  /** Friend requests waiting for this player's answer, newest first. */
  public friendRequests(options?: RequestOptions) {
    return this.http.request<{ data: { name: string | null; avatarUrl: string | null; code: string; requestedAt: string }[] }>({ method: 'GET', path: '/v1/me/friends/requests', signal: options?.signal });
  }

  /** Accepts the request sent by the player with this code. */
  public acceptFriend(code: string, options?: RequestOptions) {
    return this.http.request<{ friends: true }>({ method: 'POST', path: `/v1/me/friends/requests/${encodeURIComponent(code)}/accept`, signal: options?.signal });
  }

  /** Declines a request from the player with this code, or takes back one sent to them. */
  public declineFriend(code: string, options?: RequestOptions) {
    return this.http.request<void>({ method: 'DELETE', path: `/v1/me/friends/requests/${encodeURIComponent(code)}`, signal: options?.signal });
  }

  public removeFriend(code: string, options?: RequestOptions) {
    return this.http.request<void>({ method: 'DELETE', path: `/v1/me/friends/${encodeURIComponent(code)}`, signal: options?.signal });
  }

  /** What the player and their friends did lately: badges, kudos and promotions. */
  public feed(options?: RequestOptions) {
    return this.http.request<{ data: { type: 'achievement' | 'kudos' | 'promotion'; at: string; name: string | null; title: string; detail: string | null; isMe: boolean }[] }>({ method: 'GET', path: '/v1/me/feed', signal: options?.signal });
  }

  /** Thanks a player. One per person per day. Needs a token with `access: 'write'`. */
  public giveKudos(code: string, message?: string, options?: RequestOptions) {
    return this.http.request<{ id: string }>({ method: 'POST', path: '/v1/me/kudos', body: { code, message }, signal: options?.signal });
  }

  public kudos(options?: RequestOptions) {
    return this.http.request<{ data: { from: string | null; message: string | null; createdAt: string }[] }>({ method: 'GET', path: '/v1/me/kudos', signal: options?.signal });
  }

  /** A link to an image of an achievement the player earned, to share on social media. */
  public shareAchievement(achievementKey: string, options?: RequestOptions) {
    return this.http.request<{ url: string }>({ method: 'GET', path: `/v1/me/achievements/${encodeURIComponent(achievementKey)}/share`, signal: options?.signal });
  }

  public rank(options?: RequestOptions) {
    return this.http.request<{ rank: number | null; totalUsers: number }>({
      method: 'GET',
      path: '/v1/me/rank',
      signal: options?.signal,
    });
  }

  /**
   * Saves the player's language, such as `pt-BR`, or clears it with null. Notifications and emails
   * are then written in it where the project has translations. A read-only token is enough.
   */
  public setLocale(locale: string | null, options?: RequestOptions) {
    return this.http.request<{ locale: string | null }>({ method: 'POST', path: '/v1/me/locale', body: { locale }, signal: options?.signal });
  }

  /** The boxes and wheels the player can open, each with its drop table, cost and guarantee. */
  public boxes(options?: RequestOptions) {
    return this.http.request<{ data: PlayerBox[] }>({ method: 'GET', path: '/v1/me/boxes', signal: options?.signal });
  }

  /**
   * Opens a box. Rejects with a 409 and a `code` of `INSUFFICIENT_POINTS` or `LIMIT_REACHED`. Pass
   * an `idempotencyKey` so a retry does not open twice. Needs a token with `access: 'write'`.
   */
  public openBox(boxKey: string, options: { idempotencyKey?: string; signal?: AbortSignal } = {}) {
    const { idempotencyKey, signal } = options;
    return this.http.request<BoxOpenResult>({
      method: 'POST',
      path: `/v1/me/boxes/${encodeURIComponent(boxKey)}/open`,
      body: { idempotencyKey },
      idempotencyKey,
      signal,
    });
  }

  /** The player's season passes: season XP, each tier, and what is ready to claim. */
  public passes(options?: RequestOptions) {
    return this.http.request<{ data: PlayerPass[] }>({ method: 'GET', path: '/v1/me/passes', signal: options?.signal });
  }

  /** Claims one reward, or everything that is ready when no tier is given. Needs a token with `access: 'write'`. */
  public claimPass(passKey: string, options: { tier?: number; lane?: PassLane; signal?: AbortSignal } = {}) {
    const { signal, ...body } = options;
    return this.http.request<PassClaimResult>({ method: 'POST', path: `/v1/me/passes/${encodeURIComponent(passKey)}/claim`, body, signal });
  }

  /** Buys the premium lane with the player's points. Needs a token with `access: 'write'`. */
  public buyPassPremium(passKey: string, options?: RequestOptions) {
    return this.http.request<{ pass: string; premium: boolean; duplicate: boolean; cost: number }>({ method: 'POST', path: `/v1/me/passes/${encodeURIComponent(passKey)}/premium`, signal: options?.signal });
  }

  /** The player's team with its place and members, or null when they are in none. */
  public async team(options?: RequestOptions): Promise<PlayerTeam | null> {
    return (await this.http.request<{ team: PlayerTeam | null }>({ method: 'GET', path: '/v1/me/team', signal: options?.signal })).team;
  }

  /** Every team, highest XP first: the list to join from, and the team board. */
  public teams(options?: RequestOptions) {
    return this.http.request<{ data: (TeamSummary & { full: boolean; isMine: boolean })[] }>({ method: 'GET', path: '/v1/me/teams', signal: options?.signal });
  }

  /** Joins a team, leaving any other. Rejects with a 409 `TEAM_FULL`. Needs a token with `access: 'write'`. */
  public joinTeam(teamKey: string, options?: RequestOptions) {
    return this.http.request<{ team: { key: string; name: string }; joined: boolean }>({ method: 'POST', path: '/v1/me/team', body: { team: teamKey }, signal: options?.signal });
  }

  public leaveTeam(options?: RequestOptions) {
    return this.http.request<void>({ method: 'DELETE', path: '/v1/me/team', signal: options?.signal });
  }

  /** Shared goals, with everyone's progress or the player's team's, and what the player added. */
  public goals(options?: RequestOptions) {
    return this.http.request<{ data: PlayerGoal[] }>({ method: 'GET', path: '/v1/me/goals', signal: options?.signal });
  }

  /** Every cosmetic: owned, worn, and how to get the rest. */
  public cosmetics(options?: RequestOptions) {
    return this.http.request<{ data: PlayerCosmetic[] }>({ method: 'GET', path: '/v1/me/cosmetics', signal: options?.signal });
  }

  /** Buys a cosmetic with the player's points. Needs a token with `access: 'write'`. */
  public buyCosmetic(cosmeticKey: string, options?: RequestOptions) {
    return this.http.request<{ key: string; name: string; kind: string; cost: number; currency: string }>({ method: 'POST', path: `/v1/me/cosmetics/${encodeURIComponent(cosmeticKey)}/buy`, signal: options?.signal });
  }

  /** Wears a cosmetic the player owns. A new title or frame replaces the one worn. Needs a token with `access: 'write'`. */
  public equipCosmetic(cosmeticKey: string, options?: RequestOptions) {
    return this.http.request<{ key: string; kind: string; equipped: boolean }>({ method: 'POST', path: `/v1/me/cosmetics/${encodeURIComponent(cosmeticKey)}/equip`, signal: options?.signal });
  }

  public unequipCosmetic(cosmeticKey: string, options?: RequestOptions) {
    return this.http.request<{ key: string; kind: string; equipped: boolean }>({ method: 'DELETE', path: `/v1/me/cosmetics/${encodeURIComponent(cosmeticKey)}/equip`, signal: options?.signal });
  }

  /** The prizes for places on the daily, weekly and monthly boards, and what the player has won. */
  public leaderboardPrizes(options?: RequestOptions) {
    return this.http.request<LeaderboardPrizeInfo>({ method: 'GET', path: '/v1/me/leaderboard/prizes', signal: options?.signal });
  }

  /** The player's journeys: each step's progress and whether it is open yet. */
  public journeys(options?: RequestOptions) {
    return this.http.request<{ data: PlayerJourney[] }>({ method: 'GET', path: '/v1/me/journeys', signal: options?.signal });
  }
}
