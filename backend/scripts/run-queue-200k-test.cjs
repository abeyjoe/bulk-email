const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');

const backendDir = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(backendDir, '.env'), quiet: true });

function run(entry, args, databaseUrl, input) {
  const result = spawnSync(process.execPath, [require.resolve(entry), ...args], {
    cwd: backendDir,
    env: { ...process.env, DATABASE_URL: databaseUrl.href, RUN_200K_TEST: '1' },
    input,
    stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${entry} exited with ${result.status ?? result.signal}`);
}

function main() {
  const connection = URL.canParse(process.env.DATABASE_URL ?? '') &&
    new URL(process.env.DATABASE_URL);
  if (!connection || !['postgresql:', 'postgres:'].includes(connection.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(connection.hostname)) {
    throw new Error('Set DATABASE_URL in backend/.env to your local PostgreSQL connection');
  }

  const databaseName = `bulk_email_test_200k_${randomBytes(6).toString('hex')}`;
  const admin = new URL(connection);
  admin.pathname = '/postgres';
  const testDatabase = new URL(connection);
  testDatabase.pathname = `/${databaseName}`;
  const prismaArgs = ['db', 'execute', '--stdin', '--schema', 'prisma/schema.prisma'];

  run('prisma/build/index.js', prismaArgs, admin, `CREATE DATABASE ${databaseName};\n`);
  try {
    run('prisma/build/index.js', ['db', 'push', '--skip-generate'], testDatabase);
    process.env.BULK_EMAIL_DISPOSABLE_TEST_DB = databaseName;
    run('jest/bin/jest', ['--runInBand', '--runTestsByPath', 'tests/queue-200k.spec.ts'], testDatabase);
  } finally {
    run('prisma/build/index.js', prismaArgs, admin, `DROP DATABASE ${databaseName} WITH (FORCE);\n`);
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
