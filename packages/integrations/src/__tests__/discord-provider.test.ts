import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret, fetchWithSsrfProtection, validateWebhookUrl } from '@gami/webhooks';
import '../index.js'; // Imports auto-registration side-effect
import { DiscordIntegrationProvider } from '../providers/discord/index.js';
import { buildDiscordEmbed, sanitizeDiscordContent } from '../providers/discord/templates.js';
import { registry } from '../registry.js';

vi.mock('@gami/webhooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/webhooks')>();
  return {
    ...actual,
    fetchWithSsrfProtection: vi.fn(),
    validateWebhookUrl: vi.fn(),
  };
});

describe('Shared @gami/integrations Package & Discord Provider Test Suite', () => {
  const provider = new DiscordIntegrationProvider();

  it('1. Provider Registry: Auto-registers Discord provider', () => {
    const registered = registry.get('discord');
    expect(registered).toBeDefined();
    expect(registered?.type).toBe('discord');
    expect(registry.listRegisteredTypes()).toContain('discord');
  });

  it('2. Content Sanitization: Neutralizes Discord mention injections', () => {
    const raw = 'Hello @everyone and @here! Contact <@123456789> for details.';
    const sanitized = sanitizeDiscordContent(raw);
    expect(sanitized).not.toContain('@everyone');
    expect(sanitized).not.toContain('@here');
    expect(sanitized).not.toContain('<@');
    expect(sanitized).toContain('@\u200beveryone');
    expect(sanitized).toContain('@\u200bhere');
    expect(sanitized).toContain('<\\@');
  });

  it('3. Embed Templates: Formats gamification notification payloads', () => {
    const xpPayload = buildDiscordEmbed({
      eventType: 'xp_awarded',
      userId: 'usr_1',
      userName: 'Ronak',
      title: 'XP Awarded',
      body: 'Completed Daily Quest',
      metadata: { xp: 50 },
    });
    expect(xpPayload.embeds[0].title).toContain('XP Awarded');
    expect(xpPayload.embeds[0].description).toContain('Ronak');
    expect(xpPayload.embeds[0].description).toContain('50 XP');

    const achPayload = buildDiscordEmbed({
      eventType: 'achievement_unlocked',
      userId: 'usr_2',
      userName: 'Sarah',
      title: 'First Victory',
      body: 'Unlocked badge',
      metadata: { achievementName: 'First Victory' },
    });
    expect(achPayload.embeds[0].title).toContain('Achievement Unlocked!');
    expect(achPayload.embeds[0].description).toContain('First Victory');
  });

  it('4. Encrypted Config Resolution: Decrypts encrypted credentials safely', async () => {
    const rawUrl = 'https://discord.com/api/webhooks/123456/abcdef';
    const encrypted = encryptSecret(rawUrl);

    const valid = await provider.validateConfig({ encryptedWebhookUrl: encrypted });
    expect(valid).toBe(true);

    const status = await provider.getStatus({
      encryptedWebhookUrl: encrypted,
      guildId: 'guild_123',
      channelId: 'channel_456',
    });
    expect(status.connected).toBe(true);
    expect(status.details?.guildId).toBe('guild_123');
    expect(JSON.stringify(status.details)).not.toContain(rawUrl);
  });

  describe('AUD-901 SSRF & Redirect Hardening', () => {
    beforeEach(() => {
      vi.mocked(fetchWithSsrfProtection).mockReset();
      vi.mocked(validateWebhookUrl).mockReset();
    });

    it('rejects non-Discord, insecure, credentialed, custom-port, and traversal URLs', async () => {
      const invalidUrls = [
        'http://discord.com/api/webhooks/123/abc',
        'https://evil.example/api/webhooks/123/abc',
        'https://discord.com@evil.example/api/webhooks/123/abc',
        'https://discord.com:8443/api/webhooks/123/abc',
        'https://user:pass@discord.com/api/webhooks/123/abc',
        'https://discord.com/api/webhooks/',
        'https://discord.com/api/webhooks/../../other',
        'https://discord.com.evil.example/api/webhooks/123/abc',
      ];
      for (const url of invalidUrls) {
        expect(await provider.validateConfig({ webhookUrl: url }), url).toBe(false);
        const testRes = await provider.testConnection({ webhookUrl: url });
        expect(testRes.success, url).toBe(false);
        expect(testRes.retryable, url).toBe(false);
      }
      expect(fetchWithSsrfProtection).not.toHaveBeenCalled();
    });

    it('prefers encryptedWebhookUrl over plaintext webhookUrl', async () => {
      const encrypted = encryptSecret('https://discord.com/api/webhooks/123/real');
      vi.mocked(validateWebhookUrl).mockResolvedValueOnce({ valid: true });
      vi.mocked(fetchWithSsrfProtection).mockResolvedValueOnce(
        new Response(null, { status: 204 }) as never
      );

      const res = await provider.testConnection({
        encryptedWebhookUrl: encrypted,
        webhookUrl: 'https://evil.example/ssrf',
      });
      expect(res.success).toBe(true);
      expect(fetchWithSsrfProtection).toHaveBeenCalledWith(
        'https://discord.com/api/webhooks/123/real',
        expect.objectContaining({ redirect: 'manual' })
      );
    });

    it('blocks private IP resolution via validateWebhookUrl before sending', async () => {
      const url = 'https://discord.com/api/webhooks/123/abc';
      vi.mocked(validateWebhookUrl).mockResolvedValueOnce({
        valid: false,
        error: 'Private IP blocked',
      });

      const res = await provider.sendNotification(
        { encryptedWebhookUrl: encryptSecret(url) },
        { eventType: 'xp_awarded', userId: 'u1', title: 'XP', body: 'Earned' }
      );
      expect(res).toEqual({
        success: false,
        error: 'Private IP blocked',
        retryable: false,
      });
      expect(fetchWithSsrfProtection).not.toHaveBeenCalled();
    });

    it('uses redirect: manual, rejects 302 redirects, and never reflects remote response bodies', async () => {
      const url = 'https://discord.com/api/webhooks/123/abc';
      vi.mocked(validateWebhookUrl).mockResolvedValue({ valid: true });

      vi.mocked(fetchWithSsrfProtection).mockResolvedValueOnce(
        new Response('secret-internal-metadata', {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        }) as never
      );
      const redir = await provider.testConnection({ encryptedWebhookUrl: encryptSecret(url) });
      expect(redir.success).toBe(false);
      expect(redir.retryable).toBe(false);
      expect(redir.error).toContain('redirect (302)');
      expect(redir.error).not.toContain('secret-internal-metadata');
      expect(fetchWithSsrfProtection).toHaveBeenCalledWith(
        url,
        expect.objectContaining({
          redirect: 'manual',
          signal: expect.any(AbortSignal),
        })
      );

      vi.mocked(fetchWithSsrfProtection).mockResolvedValueOnce(
        new Response('SENSITIVE_BODY_LEAK', { status: 400 }) as never
      );
      const errRes = await provider.sendNotification(
        { encryptedWebhookUrl: encryptSecret(url) },
        { eventType: 'xp_awarded', userId: 'u1', title: 'XP', body: 'Earned' }
      );
      expect(errRes.success).toBe(false);
      expect(errRes.retryable).toBe(false);
      expect(errRes.error).toContain('400');
      expect(errRes.error).not.toContain('SENSITIVE_BODY_LEAK');
    });
  });
});
