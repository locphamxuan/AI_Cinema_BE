import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, UserRole } from '@prisma/client';
import { createAccounts, type SeedAccount, SEED_USER_PASSWORD } from '../../prisma/seed-accounts';

/**
 * Accounts only the e2e suites use: several Content Managers to prove one cannot touch another's
 * project, an Admin besides the seeded one, and a Member. They live in the e2e database alone;
 * `prisma db seed` keeps a real database to the platform's accounts.
 */
const E2E_ACCOUNTS: SeedAccount[] = [
  ...[1, 2, 3].map((n) => ({
    email: `creator0${n}@aicinema.com`,
    fullName: `Content Manager e2e ${n}`,
    role: UserRole.CONTENT_MANAGER,
  })),
  ...[1, 2, 6].map((n) => ({
    email: `reviewer0${n}@aicinema.com`,
    fullName: `Content Manager e2e r${n}`,
    role: UserRole.CONTENT_MANAGER,
  })),
  { email: 'admin@aicinema.com', fullName: 'Admin e2e', role: UserRole.ADMIN },
  {
    email: 'member01@aicinema.com',
    fullName: 'Member e2e',
    role: UserRole.MEMBER,
    dateOfBirth: new Date('2002-08-15'),
  },
];

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    await createAccounts(prisma, E2E_ACCOUNTS, SEED_USER_PASSWORD);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
