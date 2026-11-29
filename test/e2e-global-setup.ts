import { execSync } from 'node:child_process';
import { E2E_DATABASE_URL } from './e2e-env';

/**
 * Brings the e2e database up to the latest migration, adds the accounts the suites sign in with
 * (Content Managers, an Admin, a Staff, a Member) and seeds it. Every step is
 * idempotent and never drop data: a clean slate comes from `npm run test:e2e:db:down`
 * (the container keeps its data in tmpfs), and each run uses its own unique names.
 */
export default function globalSetup() {
  const run = (command: string) =>
    execSync(command, {
      stdio: 'inherit',
      env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL, DIRECT_DATABASE_URL: E2E_DATABASE_URL },
    });

  run('npx prisma migrate deploy');
  // Accounts first: the seed books the default rewards under an existing Admin.
  run('npx tsx test/support/e2e-accounts.ts');
  run('npx prisma db seed');
}
