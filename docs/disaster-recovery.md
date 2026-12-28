# Disaster Recovery Playbook

This document provides a practical disaster recovery playbook for operators self-hosting **Gami.Fied Community Edition**.

## Disaster Scenarios & Recovery Steps

### Scenario 1: Total Host Server Failure
1. Provision a new server instance.
2. Clone the repository and restore your `.env`, including `DATABASE_URL`, `REDIS_URL`, `BETTER_AUTH_SECRET` and `ENCRYPTION_MASTER_KEY`. Backups can't be read without the same `ENCRYPTION_MASTER_KEY`.
3. Start PostgreSQL and Redis, and run the migrations.
4. Copy your backup files from offsite storage into `BACKUP_STORAGE_PATH` (`storage/backups` by default), or pass the file path directly.
5. Restore the backup onto the freshly migrated database (which has no `platform_backups` catalog row yet):
   ```bash
   pnpm backup:restore --file storage/backups/<backup_file>.json --no-safety-backup
   ```
   Optional flags:
   - `--sha256 <checksum>` to verify the file's SHA-256 checksum before restoring.
   - `--partial` if restoring an older backup schema version that is missing newer tables (missing tables will end up empty).

   When restoring a backup that is already cataloged on an existing database, use its ID instead:
   ```bash
   pnpm backup:list
   pnpm backup:verify --id <target_backup_id>
   pnpm backup:restore --id <target_backup_id>
   ```
   To create a manual backup from the CLI:
   ```bash
   pnpm backup:create
   ```

### Scenario 2: Corrupted Application Database State
1. Log in to `/admin/backups` as Platform Admin.
2. Select the latest verified backup record (`status: verified`).
3. Verify the backup to confirm the file is intact.
4. Restore it, and confirm **Restore database**. A safety backup is created first, and everyone is signed out afterwards.

### Scenario 3: Accidental Organization Deletion
1. Obtain the organization's latest logical export package (`gami-org-export-*.json`).
2. Restore via the dashboard:
   - Log in as Organization Owner or Platform Admin.
   - Create the organization again if needed, and open **Team > Data** (`/dashboard/organization/data`).
   - Choose **Validate & Import Data** to bring back its projects, users, XP history, achievements, challenges and rules.
3. Or restore directly from the CLI:
   ```bash
   # Export an organization
   pnpm org:export --id <organization_id> --out gami-org-export.json

   # Import into an existing organization
   pnpm org:import --file gami-org-export.json --id <target_organization_id>

   # Or create a new organization and import into it in one transaction
   pnpm org:import --file gami-org-export.json --slug <new-slug> --name "Restored Org"
   ```

Imported rows get new internal IDs, while player external IDs and keys are kept as they are. See [Data import](./data-import.md).
