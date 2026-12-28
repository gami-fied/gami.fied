import path from 'path';
import { closeDatabaseConnection } from '../packages/database/dist/index.js';
import {
  createPlatformBackup,
  listPlatformBackups,
  restorePlatformBackup,
  restorePlatformBackupFromFile,
  verifyPlatformBackup,
} from '../apps/api/src/admin/backups/backup-service.js';

const USAGE = [
  'Usage:',
  '  pnpm backup:create [--no-encrypt]',
  '  pnpm backup:list',
  '  pnpm backup:verify --id <backupId>',
  '  pnpm backup:restore --id <backupId> [--partial]',
  '  pnpm backup:restore --file <path> [--partial] [--no-safety-backup] [--sha256 <checksum>]',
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

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || 'list';

  if (command === '--help' || command === '-h' || args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }

  switch (command) {
    case 'create': {
      const encrypt = !args.includes('--no-encrypt');
      console.log(`Creating platform database backup (encrypted=${encrypt})...`);
      const bkp = await createPlatformBackup({ actorId: 'cli_admin', backupType: 'manual', encrypt });
      console.log(
        `✅ Backup created successfully! ID: ${bkp.id}, File: ${bkp.filePath}, Size: ${bkp.sizeBytes} bytes, SHA-256: ${bkp.checksumSha256}`
      );
      break;
    }
    case 'list': {
      console.log('Fetching platform backup catalog...');
      const list = await listPlatformBackups();
      console.table(
        list.map((b) => ({
          ID: b.id,
          Filename: b.filename,
          Status: b.status,
          Verification: b.verificationStatus,
          Size: `${b.sizeBytes} bytes`,
          Encrypted: b.encrypted,
          Created: b.createdAt,
        }))
      );
      break;
    }
    case 'verify': {
      const backupId = getFlagValue(args, '--id');
      if (!backupId) {
        console.error('Error: --id <backupId> is required for verify command');
        console.error(USAGE);
        process.exitCode = 1;
        return;
      }
      const verified = await verifyPlatformBackup(backupId, 'cli_admin');
      console.log(`✅ Backup verification result: ${verified.verificationStatus}`);
      break;
    }
    case 'restore': {
      const backupId = getFlagValue(args, '--id');
      const rawFile = getFlagValue(args, '--file');
      const allowPartial = args.includes('--partial');

      if ((backupId && rawFile) || (!backupId && !rawFile)) {
        console.error('Error: specify exactly one of --id <backupId> or --file <path> for restore command');
        console.error(USAGE);
        process.exitCode = 1;
        return;
      }

      if (rawFile) {
        const filePath = resolveFromCallerCwd(rawFile);
        const createSafetyBackup = !args.includes('--no-safety-backup');
        const expectedChecksum = getFlagValue(args, '--sha256') ?? undefined;
        console.log(`Restoring backup from file: ${filePath} (safetyBackup=${createSafetyBackup})...`);
        const result = await restorePlatformBackupFromFile({
          filePath,
          actorId: 'cli_admin',
          confirmRestore: true,
          allowPartial,
          createSafetyBackup,
          expectedChecksum,
        });
        console.log(
          `✅ Database restoration completed! Restored ${result.restoredRows} rows across ${result.restoredTables} tables.` +
            (result.safetyBackupId ? ` Safety Backup ID: ${result.safetyBackupId}` : ' (no safety backup created)')
        );
        break;
      }

      console.log(`Executing pre-restore safety backup and restoring backup ID: ${backupId}...`);
      const result = await restorePlatformBackup({
        backupId: backupId!,
        actorId: 'cli_admin',
        confirmRestore: true,
        allowPartial,
      });
      console.log(
        `✅ Database restoration completed! Restored ${result.restoredRows} rows across ${result.restoredTables} tables. Safety Backup ID: ${result.safetyBackupId}`
      );
      break;
    }
    default:
      console.error(`Error: Unknown command "${command}"`);
      console.error(USAGE);
      process.exitCode = 1;
      break;
  }
}

main()
  .catch((err) => {
    console.error('CLI Backup Error:', err?.message || err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabaseConnection().catch(() => {});
  });
