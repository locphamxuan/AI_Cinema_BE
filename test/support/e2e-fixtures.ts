import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, UserRole } from '@prisma/client';
import { createAccounts, type SeedAccount, SEED_USER_PASSWORD } from './accounts';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { PermissionCatalogSync } from 'src/modules/identity/access-control/permission-catalog.sync';
import { E2E_GENRES, E2E_POLICIES, E2E_REWARD_PRIZES, E2E_REWARD_RULES } from './e2e-data';

/**
 * The accounts and data the e2e suites need. The accounts: several Content Managers to prove one cannot touch another's project,
 * an Admin, a Staff and a Member. Nothing is seeded on a real database: the Admin creates this data there.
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
  { email: 'staff@aicinema.com', fullName: 'Staff e2e', role: UserRole.STAFF },
  {
    email: 'member01@aicinema.com',
    fullName: 'Member e2e',
    role: UserRole.MEMBER,
    dateOfBirth: new Date('2002-08-15'),
  },
];

/** A few genres and the default check-in ladder and wheel, booked under the e2e Admin; each step is idempotent. */
async function createData(prisma: PrismaClient) {
  for (const policy of E2E_POLICIES) {
    if (await prisma.policy.count({ where: { name: policy.name, version: policy.version } })) continue;
    await prisma.policy.create({ data: { ...policy, effectiveFrom: new Date('2026-05-01T00:00:00.000Z') } });
  }
  for (const name of E2E_GENRES) await prisma.genre.upsert({ where: { name }, update: {}, create: { name } });
  const admin = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@aicinema.com' }, select: { id: true } });
  for (const rule of E2E_REWARD_RULES) {
    await prisma.rewardRule.upsert({
      where: { code: rule.code },
      update: {},
      create: { ...rule, createdById: admin.id },
    });
  }
  for (const prize of E2E_REWARD_PRIZES) {
    await prisma.rewardPrize.upsert({
      where: { code: prize.code },
      update: {},
      create: { ...prize, createdById: admin.id },
    });
  }
}

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    // Once before the suites: each app they boot then finds the catalog in place and only re-checks it.
    await new PermissionCatalogSync(prisma as unknown as PrismaService).onApplicationBootstrap();
    await createAccounts(prisma, E2E_ACCOUNTS, SEED_USER_PASSWORD);
    await createData(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
