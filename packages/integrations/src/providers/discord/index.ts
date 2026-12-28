import { decryptSecret, fetchWithSsrfProtection, validateWebhookUrl } from '@gami/webhooks';
import type { IntegrationProvider } from '../../provider.js';
import type {
  IntegrationConfig,
  IntegrationDeliveryResult,
  IntegrationMessage,
  IntegrationProviderType,
} from '../../types.js';
import { buildDiscordEmbed, buildDiscordTestEmbed, type DiscordEmbedTemplate } from './templates.js';

const DISCORD_WEBHOOK_HOSTS = new Set(['discord.com', 'discordapp.com']);
const DISCORD_WEBHOOK_PATH_PREFIX = '/api/webhooks/';

function isValidDiscordWebhookUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:') return false;
    if (!DISCORD_WEBHOOK_HOSTS.has(url.hostname.toLowerCase())) return false;
    if (url.port !== '' || url.username !== '' || url.password !== '') return false;
    return (
      url.pathname.startsWith(DISCORD_WEBHOOK_PATH_PREFIX) &&
      url.pathname.length > DISCORD_WEBHOOK_PATH_PREFIX.length
    );
  } catch {
    return false;
  }
}

export class DiscordIntegrationProvider implements IntegrationProvider {
  public readonly type: IntegrationProviderType = 'discord';

  /**
   * Decrypts and resolves target Discord webhook URL from config.
   * Prefers encrypted credentials so plaintext config fields cannot shadow saved secrets.
   */
  private resolveWebhookUrl(config: IntegrationConfig): string {
    if (config.encryptedWebhookUrl && typeof config.encryptedWebhookUrl === 'string') {
      return decryptSecret(config.encryptedWebhookUrl);
    }
    if (config.webhookUrl && typeof config.webhookUrl === 'string') {
      return config.webhookUrl;
    }
    throw new Error('No valid Discord webhook URL or encrypted credential found in config');
  }

  public async validateConfig(config: IntegrationConfig): Promise<boolean> {
    try {
      return isValidDiscordWebhookUrl(this.resolveWebhookUrl(config));
    } catch {
      return false;
    }
  }

  private async deliver(webhookUrl: string, payload: unknown, isTest: boolean): Promise<IntegrationDeliveryResult> {
    if (!isValidDiscordWebhookUrl(webhookUrl)) {
      return {
        success: false,
        error: 'Invalid Discord webhook URL',
        retryable: false,
      };
    }

    const checked = await validateWebhookUrl(webhookUrl);
    if (!checked.valid) {
      return {
        success: false,
        error: checked.error ?? 'Discord webhook URL is not allowed',
        retryable: false,
      };
    }

    try {
      const response = await fetchWithSsrfProtection(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });

      await response.body?.cancel().catch(() => {});

      if (response.ok || response.status === 204) {
        return isTest
          ? { success: true }
          : { success: true, externalMessageId: `disc_msg_${Date.now()}` };
      }

      if (response.status >= 300 && response.status < 400) {
        return {
          success: false,
          error: `Discord webhook returned unexpected redirect (${response.status})`,
          retryable: false,
        };
      }

      const isRetryable = response.status >= 500 || response.status === 429 || response.status === 408;
      return {
        success: false,
        error: isTest
          ? `Discord Webhook returned status ${response.status}`
          : `Discord delivery failed (status ${response.status})`,
        retryable: isRetryable,
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: isTest
          ? `Network error delivering test message to Discord: ${(err as Error).message}`
          : `Network error connecting to Discord: ${(err as Error).message}`,
        retryable: true,
      };
    }
  }

  public async testConnection(config: IntegrationConfig): Promise<IntegrationDeliveryResult> {
    let webhookUrl: string;
    try {
      webhookUrl = this.resolveWebhookUrl(config);
    } catch (err: unknown) {
      return {
        success: false,
        error: (err as Error).message,
        retryable: false,
      };
    }

    const payload = buildDiscordTestEmbed((config.projectName as string) || 'Project');
    return this.deliver(webhookUrl, payload, true);
  }

  public async sendNotification(
    config: IntegrationConfig,
    message: IntegrationMessage
  ): Promise<IntegrationDeliveryResult> {
    let webhookUrl: string;
    try {
      webhookUrl = this.resolveWebhookUrl(config);
    } catch (err: unknown) {
      return {
        success: false,
        error: (err as Error).message,
        retryable: false,
      };
    }

    // Check if event type is enabled in config
    if (
      Array.isArray(config.enabledEvents) &&
      config.enabledEvents.length > 0 &&
      !config.enabledEvents.includes(message.eventType)
    ) {
      return {
        success: true,
        error: `Event type "${message.eventType}" is disabled for this Discord integration`,
      };
    }

    const customTemplates = (config.customTemplates as Record<string, DiscordEmbedTemplate>) || undefined;
    let payload;
    try {
      payload = buildDiscordEmbed(message, customTemplates);
    } catch (renderErr: unknown) {
      // Rendering errors are non-transient configuration failures -> retryable = false
      return {
        success: false,
        error: `Discord template rendering failed: ${(renderErr as Error).message}`,
        retryable: false,
      };
    }

    return this.deliver(webhookUrl, payload, false);
  }

  public async disconnect(): Promise<boolean> {
    return true;
  }

  public async getStatus(config: IntegrationConfig): Promise<{
    connected: boolean;
    details?: Record<string, unknown>;
  }> {
    const isValid = await this.validateConfig(config);
    return {
      connected: isValid,
      details: {
        provider: 'discord',
        guildId: config.guildId || null,
        channelId: config.channelId || null,
        guildName: config.guildName || null,
        channelName: config.channelName || null,
        enabledEvents: config.enabledEvents || [],
        customTemplatesCount: config.customTemplates ? Object.keys(config.customTemplates).length : 0,
      },
    };
  }
}
