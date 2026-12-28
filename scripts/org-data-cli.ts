import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { product } from '../packages/config/dist/index.js';
import {
  closeDatabaseConnection,
  db,
  integrations,
  isUniqueViolation,
  organizations,
  policyFor,
  projects,
  webhookEndpoints,
} from '../packages/database/dist/index.js';
import { count, eq, inArray } from '../apps/api/node_modules/drizzle-orm/index.js';
import { createAuditLog } from '../apps/api/src/audit-logs/index.js';
import {
  dropInvalidDesign,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  readOrganizationTables,
  readPackage,
  writeOrganizationTables,
  type TableRows,
} from '../apps/api/src/organizations/data-package.js';

const USAGE = [
  'Usage:',
  '  pnpm org:export --id <organizationId> [--out <file.json>]',
  '  pnpm org:import --file <file.json> --id <targetOrganizationId>',
  '  pnpm org:import --file <file.json> --slug <slug> [--name <name>]',
].join('\n');

function getFlagValue(args: string[], flag: string): string | null {
  const idx = args.indexOf(flag);
  if (idx === -1) return null;
  const value = args[idx + 1];
  if (!value || value.startsWith('--')) return null;
  return value;
}

function resolveFromCallerCwd(targetPath: string): string {
  return path.resolve(process.env.INIT_CWD || process.cwd(), targetPath);
}

const size = (tables: TableRows, name: string) => tables[name]?.length ?? 0;

async function exportOrganization(args: string[]) {
  const orgId = getFlagValue(args, '--id');
  if (!orgId) {
    console.error('Error: --id <organizationId> is required for org:export');
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
  if (!org) {
    console.error(`Error: Organization "${orgId}" not found`);
    process.exitCode = 1;
    return;
  }

  const rawOut = getFlagValue(args, '--out') ?? `gami-org-export-${org.slug}-${Date.now()}.json`;
  const outFile = resolveFromCallerCwd(rawOut);

  console.log(`Exporting organization "${org.name}" (${orgId}) to ${outFile}...`);
  const tables = await readOrganizationTables(orgId);
  const projectIds = (tables['projects'] ?? []).map((project) => String(project['id']));

  // List webhooks and integrations for operator awareness without exporting any secrets.
  const [orgWebhooks, orgIntegrations] =
    projectIds.length === 0
      ? [[], []]
      : await Promise.all([
          db.select().from(webhookEndpoints).where(inArray(webhookEndpoints.projectId, projectIds)),
          db.select().from(integrations).where(inArray(integrations.projectId, projectIds)),
        ]);

  const exportPackage = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    manifest: {
      organizationId: org.id,
      organizationName: org.name,
      appVersion: product.version,
      projectCount: size(tables, 'projects'),
      userCount: size(tables, 'endUsers'),
      eventCount: size(tables, 'events'),
      ruleCount: size(tables, 'rules'),
      achievementCount: size(tables, 'achievements'),
      challengeCount: size(tables, 'challenges'),
      rows: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])),
    },
    organization: {
      name: org.name,
      slug: org.slug,
    },
    tables,
    webhooks: orgWebhooks.map((w) => ({
      id: w.id,
      projectId: w.projectId,
      name: w.name,
      url: w.url,
      active: w.active,
      description: w.description,
      secretConfigured: true,
      createdAt: w.createdAt,
    })),
    integrations: orgIntegrations.map((i) => ({
      id: i.id,
      projectId: i.projectId,
      type: i.provider,
      name: i.name,
      enabled: i.enabled,
      credentialsConfigured: true,
      createdAt: i.createdAt,
    })),
  };

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(exportPackage, null, 2), 'utf-8');

  await createAuditLog(db, {
    organizationId: orgId,
    actorType: 'system',
    actorId: 'cli_admin',
    action: 'organization.exported',
    severity: 'info',
    resourceType: 'organization',
    resourceId: orgId,
    metadata: {
      outFile,
      projectCount: size(tables, 'projects'),
      userCount: size(tables, 'endUsers'),
    },
  });

  console.log(
    `✅ Organization data exported successfully to ${outFile} (${size(tables, 'projects')} projects, ${size(tables, 'endUsers')} users, ${size(tables, 'events')} events)`
  );
}

async function importOrganization(args: string[]) {
  const rawFile = getFlagValue(args, '--file');
  if (!rawFile) {
    console.error('Error: --file <path> is required for org:import');
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  const targetOrgFlag = getFlagValue(args, '--id');
  const newOrgSlug = getFlagValue(args, '--slug');
  const newOrgName = getFlagValue(args, '--name');

  if ((targetOrgFlag && newOrgSlug) || (!targetOrgFlag && !newOrgSlug)) {
    console.error('Error: specify either --id <targetOrganizationId> or --slug <slug> [--name <name>]');
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  const filePath = resolveFromCallerCwd(rawFile);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    console.error(`Error: Import file not found: ${filePath}`);
    process.exitCode = 1;
    return;
  }

  const rawPayload = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
    format?: string;
    version?: number;
    organization?: { name?: string; slug?: string };
  };
  const parsed = readPackage(rawPayload);
  if (!parsed) {
    console.error(
      `Error: Invalid or incompatible organization export. Expected format "${EXPORT_FORMAT}", version 1 or ${EXPORT_VERSION}.`
    );
    process.exitCode = 1;
    return;
  }

  const warnings = dropInvalidDesign(parsed.tables);
  const newProjects = size(parsed.tables, 'projects');

  // Pre-check existing org constraints (demo lock & maxProjects quota) before opening the transaction.
  if (targetOrgFlag) {
    const [existingOrg] = await db
      .select({ id: organizations.id, demoExpiresAt: organizations.demoExpiresAt })
      .from(organizations)
      .where(eq(organizations.id, targetOrgFlag));
    if (!existingOrg) {
      console.error(`Error: Target organization "${targetOrgFlag}" not found`);
      process.exitCode = 1;
      return;
    }
    if (existingOrg.demoExpiresAt) {
      console.error('Error: A demo organization cannot import data.');
      process.exitCode = 1;
      return;
    }
    const { maxProjects } = await policyFor(targetOrgFlag);
    if (maxProjects !== null) {
      const [existing] = await db
        .select({ total: count() })
        .from(projects)
        .where(eq(projects.organizationId, targetOrgFlag));
      if ((existing?.total ?? 0) + newProjects > maxProjects) {
        console.error(
          `Error: Organization "${targetOrgFlag}" can have at most ${maxProjects} project${maxProjects === 1 ? '' : 's'}, and this file would add ${newProjects}.`
        );
        process.exitCode = 1;
        return;
      }
    }
  }

  console.log(`Importing ${filePath} (format=${EXPORT_FORMAT}, version=${parsed.version})...`);

  let targetOrgId = targetOrgFlag ?? '';
  let result;
  try {
    result = await db.transaction(async (tx) => {
      if (newOrgSlug) {
        targetOrgId = `org_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
        const resolvedName = newOrgName || rawPayload.organization?.name || newOrgSlug;
        await tx.insert(organizations).values({
          id: targetOrgId,
          name: resolvedName,
          slug: newOrgSlug,
        });
      }
      return writeOrganizationTables(tx, targetOrgId, parsed.tables);
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      console.error(
        newOrgSlug
          ? `Error: Organization slug "${newOrgSlug}" already exists. Use --id <orgId> to import into it or choose another --slug.`
          : 'Error: Import failed due to conflicting unique records. Nothing was changed.'
      );
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  await createAuditLog(db, {
    organizationId: targetOrgId,
    actorType: 'system',
    actorId: 'cli_admin',
    action: 'organization.imported',
    severity: 'warning',
    resourceType: 'organization',
    resourceId: targetOrgId,
    metadata: {
      sourceFile: filePath,
      formatVersion: parsed.version,
      importedProjectsCount: result.projectIds.length,
      importedUsersCount: result.counts['endUsers'] ?? 0,
      skipped: result.skipped,
      leftOut: warnings.length,
    },
  });

  console.log(
    `✅ Organization data imported into ${targetOrgId}! Projects: ${result.projectIds.length}, Users: ${result.counts['endUsers'] ?? 0}, Events: ${result.counts['events'] ?? 0}`
  );
  if (Object.keys(result.skipped).length > 0) {
    console.warn('Skipped rows (missing references in file):', result.skipped);
  }
  for (const warning of warnings) {
    console.warn(`Warning: ${warning}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || '';

  if (!command || command === '--help' || command === '-h' || args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }

  switch (command) {
    case 'export':
      await exportOrganization(args);
      break;
    case 'import':
      await importOrganization(args);
      break;
    default:
      console.error(`Error: Unknown command "${command}"`);
      console.error(USAGE);
      process.exitCode = 1;
      break;
  }
}

main()
  .catch((err) => {
    console.error('CLI Org Data Error:', err?.message || err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabaseConnection().catch(() => {});
  });
