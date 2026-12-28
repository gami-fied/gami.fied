import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  cosmetics,
  currencies,
  db,
  deleteExpiredDemos,
  lootBoxes,
  member,
  organizations,
  platformBackups,
  projects,
  rewards,
  seasonPasses,
  users,
} from '@gami/database';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPlatformBackup,
  restorePlatformBackupFromFile,
} from '../admin/backups/backup-service.js';
import { buildServer } from '../index.js';
import {
  EXPORT_FORMAT,
  EXPORT_VERSION,
  readOrganizationTables,
  readPackage,
  writeOrganizationTables,
} from '../organizations/data-package.js';

const uid = (prefix: string) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;

async function seedCurrencyBoundRecords(projectId: string, tag: string) {
  const currencyId = uid('cur');
  const rewardId = uid('rwd');
  const boxId = uid('box');
  const passId = uid('pas');
  const cosmeticId = uid('cos');

  await db.insert(currencies).values({
    id: currencyId,
    projectId,
    key: `coins-${tag}`,
    name: `Coins ${tag}`,
  });

  await db.insert(rewards).values({
    id: rewardId,
    projectId,
    key: `reward-${tag}`,
    name: `Reward ${tag}`,
    currencyId,
    cost: 10,
  });

  await db.insert(lootBoxes).values({
    id: boxId,
    projectId,
    key: `box-${tag}`,
    name: `Box ${tag}`,
    currencyId,
    cost: 25,
    items: [],
  });

  await db.insert(seasonPasses).values({
    id: passId,
    projectId,
    key: `pass-${tag}`,
    name: `Pass ${tag}`,
    startAt: new Date(Date.now() - 86_400_000),
    endAt: new Date(Date.now() + 86_400_000),
    premiumCurrencyId: currencyId,
    premiumCost: 100,
    tiers: [],
  });

  await db.insert(cosmetics).values({
    id: cosmeticId,
    projectId,
    key: `cosmetic-${tag}`,
    name: `Cosmetic ${tag}`,
    kind: 'title',
    currencyId,
    cost: 50,
  });

  return { currencyId, rewardId, boxId, passId, cosmeticId };
}

describe('AUD-912 & AUD-913: currency-restrict deletion & disaster recovery', () => {
  let app: FastifyInstance;
  let ownerCookie: string;
  let ownerUserId: string;
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const tempFiles: string[] = [];

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();

    const email = `dr-test-${uid('u')}@example.com`;
    const signUp = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      payload: {
        email,
        password: 'Password123!',
        name: 'DR Tester',
      },
    });
    expect(signUp.statusCode).toBe(200);
    const rawCookie = signUp.headers['set-cookie'];
    ownerCookie = (Array.isArray(rawCookie) ? rawCookie : rawCookie ? [rawCookie] : [])
      .map((c) => c.split(';')[0])
      .join('; ');
    ownerUserId = JSON.parse(signUp.payload).user.id as string;
    createdUserIds.push(ownerUserId);
  });

  afterAll(async () => {
    for (const orgId of createdOrgIds) {
      await db.transaction(async (tx) => {
        const prjs = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.organizationId, orgId));
        for (const prj of prjs) {
          await tx.delete(rewards).where(eq(rewards.projectId, prj.id));
          await tx.delete(lootBoxes).where(eq(lootBoxes.projectId, prj.id));
          await tx.delete(seasonPasses).where(eq(seasonPasses.projectId, prj.id));
          await tx.delete(cosmetics).where(eq(cosmetics.projectId, prj.id));
        }
        await tx.delete(organizations).where(eq(organizations.id, orgId));
      }).catch(() => undefined);
    }

    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId)).catch(() => undefined);
    }

    for (const filePath of tempFiles) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }

    await app?.close();
  });

  async function createOrgWithProject(label: string, extra?: { demoExpiresAt?: Date }) {
    const orgId = uid('org');
    const projectId = uid('prj');
    await db.insert(organizations).values({
      id: orgId,
      name: `DR ${label}`,
      slug: `dr-${label}-${uid('s')}`,
      ...(extra?.demoExpiresAt ? { demoExpiresAt: extra.demoExpiresAt } : {}),
    });
    createdOrgIds.push(orgId);

    await db.insert(member).values({
      id: uid('mem'),
      organizationId: orgId,
      userId: ownerUserId,
      role: 'owner',
      createdAt: new Date(),
    });

    await db.insert(projects).values({
      id: projectId,
      organizationId: orgId,
      name: `Project ${label}`,
      slug: `prj-${label}-${uid('s')}`,
    });

    return { orgId, projectId };
  }

  it('deletes a project that has rewards, loot_boxes, season_passes, and cosmetics referencing a custom currency', async () => {
    const { projectId } = await createOrgWithProject('del-proj');
    const ids = await seedCurrencyBoundRecords(projectId, uid('t'));

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);

    expect(await db.select().from(projects).where(eq(projects.id, projectId))).toHaveLength(0);
    expect(await db.select().from(currencies).where(eq(currencies.id, ids.currencyId))).toHaveLength(0);
    expect(await db.select().from(rewards).where(eq(rewards.id, ids.rewardId))).toHaveLength(0);
    expect(await db.select().from(lootBoxes).where(eq(lootBoxes.id, ids.boxId))).toHaveLength(0);
    expect(await db.select().from(seasonPasses).where(eq(seasonPasses.id, ids.passId))).toHaveLength(0);
    expect(await db.select().from(cosmetics).where(eq(cosmetics.id, ids.cosmeticId))).toHaveLength(0);
  });

  it('deletes an organization whose project has rewards, loot_boxes, season_passes, and cosmetics referencing a custom currency', async () => {
    const { orgId, projectId } = await createOrgWithProject('del-org');
    const ids = await seedCurrencyBoundRecords(projectId, uid('t'));

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/organizations/${orgId}`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);

    expect(await db.select().from(organizations).where(eq(organizations.id, orgId))).toHaveLength(0);
    expect(await db.select().from(projects).where(eq(projects.id, projectId))).toHaveLength(0);
    expect(await db.select().from(currencies).where(eq(currencies.id, ids.currencyId))).toHaveLength(0);
    expect(await db.select().from(rewards).where(eq(rewards.id, ids.rewardId))).toHaveLength(0);
    expect(await db.select().from(lootBoxes).where(eq(lootBoxes.id, ids.boxId))).toHaveLength(0);
    expect(await db.select().from(seasonPasses).where(eq(seasonPasses.id, ids.passId))).toHaveLength(0);
    expect(await db.select().from(cosmetics).where(eq(cosmetics.id, ids.cosmeticId))).toHaveLength(0);
  });

  it('deletes expired demos that own rewards, loot_boxes, season_passes, and cosmetics referencing a custom currency', async () => {
    const demoUserId = uid('usr');
    await db.insert(users).values({
      id: demoUserId,
      name: 'Demo Visitor',
      email: `${demoUserId}@demo.invalid`,
      emailVerified: true,
    });
    createdUserIds.push(demoUserId);

    const orgId = uid('org');
    const projectId = uid('prj');
    await db.insert(organizations).values({
      id: orgId,
      name: 'Expired Demo Org',
      slug: `demo-exp-${uid('s')}`,
      demoExpiresAt: new Date(Date.now() - 60_000),
    });
    createdOrgIds.push(orgId);

    await db.insert(member).values({
      id: uid('mem'),
      organizationId: orgId,
      userId: demoUserId,
      role: 'owner',
      createdAt: new Date(),
    });

    await db.insert(projects).values({
      id: projectId,
      organizationId: orgId,
      name: 'Expired Demo Project',
      slug: `demo-prj-${uid('s')}`,
    });

    const ids = await seedCurrencyBoundRecords(projectId, uid('d'));

    const deletedCount = await deleteExpiredDemos(new Date(), 50);
    expect(deletedCount).toBeGreaterThanOrEqual(1);

    expect(await db.select().from(organizations).where(eq(organizations.id, orgId))).toHaveLength(0);
    expect(await db.select().from(rewards).where(eq(rewards.id, ids.rewardId))).toHaveLength(0);
    expect(await db.select().from(lootBoxes).where(eq(lootBoxes.id, ids.boxId))).toHaveLength(0);
    expect(await db.select().from(seasonPasses).where(eq(seasonPasses.id, ids.passId))).toHaveLength(0);
    expect(await db.select().from(cosmetics).where(eq(cosmetics.id, ids.cosmeticId))).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.id, demoUserId))).toHaveLength(0);
  });

  it('round-trips organization export and import with currency-referencing records remapped', async () => {
    const source = await createOrgWithProject('export-src');
    const ids = await seedCurrencyBoundRecords(source.projectId, uid('exp'));

    const tables = await readOrganizationTables(source.orgId);
    const payload = {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      organization: { name: 'Export Source', slug: `export-src-${uid('s')}` },
      tables,
    };

    const exportFile = path.join(os.tmpdir(), `gami-dr-export-${uid('f')}.json`);
    tempFiles.push(exportFile);
    fs.writeFileSync(exportFile, JSON.stringify(payload), 'utf-8');

    const parsed = readPackage(JSON.parse(fs.readFileSync(exportFile, 'utf-8')));
    expect(parsed).not.toBeNull();
    expect(parsed!.version).toBe(EXPORT_VERSION);

    const targetOrgId = uid('org');
    await db.insert(organizations).values({
      id: targetOrgId,
      name: 'Import Target',
      slug: `import-tgt-${uid('s')}`,
    });
    createdOrgIds.push(targetOrgId);

    const imported = await db.transaction((tx) =>
      writeOrganizationTables(tx, targetOrgId, parsed!.tables)
    );
    expect(imported.skipped).toEqual({});
    expect(imported.projectIds).toHaveLength(1);
    const newProjectId = imported.projectIds[0]!;
    expect(newProjectId).not.toBe(source.projectId);

    const [cur] = await db.select().from(currencies).where(eq(currencies.projectId, newProjectId));
    const [rwd] = await db.select().from(rewards).where(eq(rewards.projectId, newProjectId));
    const [box] = await db.select().from(lootBoxes).where(eq(lootBoxes.projectId, newProjectId));
    const [pas] = await db.select().from(seasonPasses).where(eq(seasonPasses.projectId, newProjectId));
    const [cos] = await db.select().from(cosmetics).where(eq(cosmetics.projectId, newProjectId));

    expect(cur).toBeDefined();
    expect(cur!.id).not.toBe(ids.currencyId);
    expect(rwd?.currencyId).toBe(cur!.id);
    expect(box?.currencyId).toBe(cur!.id);
    expect(pas?.premiumCurrencyId).toBe(cur!.id);
    expect(cos?.currencyId).toBe(cur!.id);
  });

  it('restores an encrypted backup via --file even when no platform_backups catalog row exists', async () => {
    const { orgId, projectId } = await createOrgWithProject('file-restore');
    const ids = await seedCurrencyBoundRecords(projectId, uid('fr'));

    const backup = await createPlatformBackup({
      actorId: 'dr_test',
      backupType: 'manual',
      encrypt: true,
    });
    tempFiles.push(backup.filePath);

    // Rejects mismatched SHA-256 before modifying any data.
    await expect(
      restorePlatformBackupFromFile({
        filePath: backup.filePath,
        actorId: 'dr_test',
        confirmRestore: true,
        createSafetyBackup: false,
        expectedChecksum: '0'.repeat(64),
      })
    ).rejects.toThrow(/checksum mismatch/i);

    // Remove the catalog row to simulate restoring onto a freshly migrated empty database.
    await db.delete(platformBackups).where(eq(platformBackups.id, backup.id));

    // Delete the org so we can confirm the file restore brings it and all child records back.
    await db.transaction(async (tx) => {
      await tx.delete(rewards).where(eq(rewards.projectId, projectId));
      await tx.delete(lootBoxes).where(eq(lootBoxes.projectId, projectId));
      await tx.delete(seasonPasses).where(eq(seasonPasses.projectId, projectId));
      await tx.delete(cosmetics).where(eq(cosmetics.projectId, projectId));
      await tx.delete(organizations).where(eq(organizations.id, orgId));
    });
    expect(await db.select().from(organizations).where(eq(organizations.id, orgId))).toHaveLength(0);

    const result = await restorePlatformBackupFromFile({
      filePath: backup.filePath,
      actorId: 'dr_test',
      confirmRestore: true,
      createSafetyBackup: false,
      expectedChecksum: backup.checksumSha256 ?? undefined,
    });

    expect(result.safetyBackupId).toBeNull();
    expect(result.restoredBackupId).toBe(backup.id);
    expect(result.restoredRows).toBeGreaterThan(0);

    expect(await db.select().from(organizations).where(eq(organizations.id, orgId))).toHaveLength(1);
    expect(await db.select().from(currencies).where(eq(currencies.id, ids.currencyId))).toHaveLength(1);
    expect(await db.select().from(rewards).where(eq(rewards.id, ids.rewardId))).toHaveLength(1);
    expect(await db.select().from(lootBoxes).where(eq(lootBoxes.id, ids.boxId))).toHaveLength(1);
    expect(await db.select().from(seasonPasses).where(eq(seasonPasses.id, ids.passId))).toHaveLength(1);
    expect(await db.select().from(cosmetics).where(eq(cosmetics.id, ids.cosmeticId))).toHaveLength(1);
  }, 180_000);
});
