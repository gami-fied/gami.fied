#!/usr/bin/env node
/**
 * Generates or updates a `.env` file with cryptographically random secrets.
 *
 *   node scripts/init-env.mjs
 *   node scripts/init-env.mjs --dry-run
 *   node scripts/init-env.mjs --output /path/to/.env
 *   node scripts/init-env.mjs --template env.example --output .env
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SECRET_KEYS = [
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'BETTER_AUTH_SECRET',
  'ENCRYPTION_MASTER_KEY',
  'PLATFORM_BOOTSTRAP_SECRET',
];

const PLACEHOLDER_VALUES = new Set([
  'your_secure_password_here',
  'your_secure_redis_password_here',
  'your-random-32-byte-secret-key-goes-here',
  'your-32-byte-hex-encryption-master-key-here',
  'your-secure-bootstrap-secret-token',
]);

const ENV_LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function generateSecretHex() {
  return randomBytes(32).toString('hex');
}

function unquote(raw) {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function isConfiguredSecretValue(rawValue) {
  const value = unquote(rawValue);
  return value.length > 0 && !PLACEHOLDER_VALUES.has(value);
}

/**
 * Resolves the env template path. Release archives ship `env.example`; a git checkout uses `.env.production.example`.
 */
export function resolveTemplatePath(cwd = process.cwd(), explicitTemplate) {
  if (explicitTemplate) {
    const resolved = resolve(cwd, explicitTemplate);
    if (!existsSync(resolved)) {
      throw new Error(`Template file not found: ${resolved}`);
    }
    return resolved;
  }

  const candidates = [
    resolve(cwd, 'env.example'),
    resolve(cwd, '.env.production.example'),
    join(REPO_ROOT, 'env.example'),
    join(REPO_ROOT, '.env.production.example'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  throw new Error(
    `Could not find env.example or .env.production.example in ${cwd}. Pass --template <path>.`
  );
}

/**
 * Produces the updated env file contents without mutating already-configured non-empty secret values.
 */
export function buildEnvContent(sourceText, generate = generateSecretHex) {
  const eol = sourceText.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceText.split(/\r?\n/);
  const secretSet = new Set(SECRET_KEYS);
  const seen = new Set();
  const status = {};

  const updatedLines = lines.map((line) => {
    const match = line.match(ENV_LINE_RE);
    if (!match) return line;
    const [, key, rawValue] = match;
    if (!secretSet.has(key)) return line;

    seen.add(key);
    if (isConfiguredSecretValue(rawValue)) {
      status[key] = 'kept';
      return line;
    }

    status[key] = 'generated';
    return `${key}=${generate()}`;
  });

  const missing = SECRET_KEYS.filter((key) => !seen.has(key));
  if (missing.length > 0) {
    if (updatedLines.length > 0 && updatedLines[updatedLines.length - 1] !== '') {
      updatedLines.push('');
    }
    for (const key of missing) {
      status[key] = 'generated';
      updatedLines.push(`${key}=${generate()}`);
    }
    updatedLines.push('');
  }

  return { content: updatedLines.join(eol), status };
}

export function parseArgs(argv) {
  let dryRun = false;
  let output = '.env';
  let template;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--output' || arg === '-o') {
      const next = argv[++i];
      if (!next) throw new Error(`Missing path after ${arg}`);
      output = next;
    } else if (arg.startsWith('--output=')) {
      output = arg.slice('--output='.length);
      if (!output) throw new Error('Missing path in --output=');
    } else if (arg === '--template' || arg === '-t') {
      const next = argv[++i];
      if (!next) throw new Error(`Missing path after ${arg}`);
      template = next;
    } else if (arg.startsWith('--template=')) {
      template = arg.slice('--template='.length);
      if (!template) throw new Error('Missing path in --template=');
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { dryRun, output, template, help };
}

export function initEnv({
  cwd = process.cwd(),
  output = '.env',
  template,
  dryRun = false,
  generate = generateSecretHex,
} = {}) {
  const outputPath = resolve(cwd, output);
  const existed = existsSync(outputPath);
  const templatePath = resolveTemplatePath(cwd, template);
  const sourceText = readFileSync(existed ? outputPath : templatePath, 'utf8');
  const { content, status } = buildEnvContent(sourceText, generate);

  if (!dryRun) {
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, content, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(outputPath, 0o600);
    } catch {
      // Best-effort: Windows does not support POSIX 0600 mode bits.
    }
  }

  return { outputPath, templatePath, existed, dryRun, status };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        'Usage: node scripts/init-env.mjs [options]',
        '',
        'Options:',
        '  --output, -o <path>     Target env file path (default: .env)',
        '  --template, -t <path>   Template env file (default: env.example or .env.production.example)',
        '  --dry-run               Preview changes without writing any file',
        '  --help, -h              Show this help message',
      ].join('\n')
    );
    return;
  }

  const result = initEnv(args);
  const verb = result.dryRun
    ? result.existed
      ? 'Would update'
      : 'Would create'
    : result.existed
      ? 'Updated'
      : 'Created';
  const prefix = result.dryRun ? '[dry-run] ' : '';

  console.log(`${prefix}${verb} ${result.outputPath} (template: ${result.templatePath})`);
  for (const key of SECRET_KEYS) {
    const action = result.status[key] === 'kept' ? 'kept (already configured)' : 'generated';
    console.log(`  ${key}: ${action}`);
  }
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;

if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
