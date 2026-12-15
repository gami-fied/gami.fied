import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildEnvContent, initEnv, parseArgs, SECRET_KEYS } from './init-env.mjs';

test('buildEnvContent generates 64-char hex secrets for placeholders and missing keys', () => {
  const template = [
    'POSTGRES_PASSWORD=your_secure_password_here',
    'REDIS_PASSWORD=""',
    'BETTER_AUTH_SECRET=custom-existing-secret',
    'NODE_ENV=production',
    '',
  ].join('\n');

  const { content, status } = buildEnvContent(template);

  assert.equal(status.POSTGRES_PASSWORD, 'generated');
  assert.equal(status.REDIS_PASSWORD, 'generated');
  assert.equal(status.BETTER_AUTH_SECRET, 'kept');
  assert.equal(status.ENCRYPTION_MASTER_KEY, 'generated');
  assert.equal(status.PLATFORM_BOOTSTRAP_SECRET, 'generated');

  assert.match(content, /^BETTER_AUTH_SECRET=custom-existing-secret$/m);
  assert.match(content, /^NODE_ENV=production$/m);
  for (const key of SECRET_KEYS) {
    if (key === 'BETTER_AUTH_SECRET') continue;
    assert.match(content, new RegExp(`^${key}=[0-9a-f]{64}$`, 'm'));
  }
});

test('initEnv creates file from env.example, preserves existing values on rerun, and respects --dry-run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gami-init-env-'));
  try {
    const templatePath = join(dir, 'env.example');
    const outputPath = join(dir, '.env');
    writeFileSync(
      templatePath,
      [
        'POSTGRES_PASSWORD=your_secure_password_here',
        'REDIS_PASSWORD=your_secure_redis_password_here',
        'BETTER_AUTH_SECRET=your-random-32-byte-secret-key-goes-here',
        'ENCRYPTION_MASTER_KEY=your-32-byte-hex-encryption-master-key-here',
        'PLATFORM_BOOTSTRAP_SECRET=your-secure-bootstrap-secret-token',
        'GAMI_VERSION=1.3.3',
        '',
      ].join('\n')
    );

    const dryResult = initEnv({ cwd: dir, output: '.env', dryRun: true });
    assert.equal(dryResult.dryRun, true);
    assert.equal(dryResult.existed, false);
    assert.equal(existsSync(outputPath), false);

    const createResult = initEnv({ cwd: dir, output: '.env' });
    assert.equal(createResult.existed, false);
    assert.equal(existsSync(outputPath), true);
    const firstContent = readFileSync(outputPath, 'utf8');
    assert.match(firstContent, /^GAMI_VERSION=1\.3\.3$/m);

    if (process.platform !== 'win32') {
      assert.equal(statSync(outputPath).mode & 0o777, 0o600);
    }

    const rerunResult = initEnv({ cwd: dir, output: '.env' });
    assert.equal(rerunResult.existed, true);
    for (const key of SECRET_KEYS) {
      assert.equal(rerunResult.status[key], 'kept');
    }
    assert.equal(readFileSync(outputPath, 'utf8'), firstContent);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseArgs handles --dry-run, --output, and --template forms', () => {
  assert.deepEqual(parseArgs(['--dry-run', '--output', '/tmp/.env']), {
    dryRun: true,
    output: '/tmp/.env',
    template: undefined,
    help: false,
  });
  assert.deepEqual(parseArgs(['--output=/tmp/custom.env', '--template=env.example']), {
    dryRun: false,
    output: '/tmp/custom.env',
    template: 'env.example',
    help: false,
  });
});
