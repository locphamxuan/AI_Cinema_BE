import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcrypt';
import { PrismaClient } from '@prisma/client';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_CATALOG } from '../src/common/auth/permissions';
import { SEED_POLICIES } from './seed-data';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is not set');

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

/** Permission catalog from code; a role gets the default matrix only while it has no permission at all. */
async function seedPermissions() {
  for (const [key, { area, description }] of Object.entries(PERMISSION_CATALOG)) {
    await prisma.permission.upsert({
      where: { key },
      update: { area, description },
      create: { key, area, description },
    });
  }
  await prisma.permission.deleteMany({ where: { key: { notIn: Object.keys(PERMISSION_CATALOG) } } });

  for (const [role, keys] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    const typedRole = role as keyof typeof DEFAULT_ROLE_PERMISSIONS;
    if (await prisma.rolePermission.count({ where: { role: typedRole } })) continue;
    await prisma.rolePermission.createMany({ data: keys.map((permissionKey) => ({ role: typedRole, permissionKey })) });
  }
}

async function seedPolicies() {
  for (const policy of SEED_POLICIES) {
    const existing = await prisma.policy.findFirst({ where: { name: policy.name, version: policy.version } });
    if (existing) continue;
    await prisma.policy.create({ data: { ...policy, effectiveFrom: new Date('2026-05-01T00:00:00.000Z') } });
  }
}

/**
 * Studio Web as an OAuth client (2026-11-12). The redirect_uris come from the same env the API reads, so a
 * local Studio Web on :3100 works out of the box; production sets OAUTH_STUDIO_WEB_REDIRECT_URIS. With no
 * OAUTH_STUDIO_WEB_CLIENT_SECRET the client is public and relies on PKCE alone.
 */
async function seedStudioWebClient() {
  const clientId = process.env.OAUTH_STUDIO_WEB_CLIENT_ID || 'studio-web';
  const studioWebUrl = process.env.STUDIO_WEB_URL || 'http://localhost:3100';
  const redirectUris = (process.env.OAUTH_STUDIO_WEB_REDIRECT_URIS || `${studioWebUrl}/api/auth/callback`)
    .split(',')
    .map((uri) => uri.trim())
    .filter(Boolean);
  const secret = process.env.OAUTH_STUDIO_WEB_CLIENT_SECRET;
  const data = {
    name: process.env.OAUTH_STUDIO_WEB_NAME || 'Studio Web',
    redirectUris,
    scopes: ['studio:portal'],
    clientSecretHash: secret ? await bcrypt.hash(secret, 12) : null,
  };
  await prisma.oAuthClient.upsert({ where: { clientId }, update: data, create: { clientId, ...data } });
}

/**
 * The system bootstrap only: the permission catalog with each role's default grants, the legal policies (an AI label
 * needs the active labelling policy) and the Studio Web OAuth client. Accounts, genres, plans, rewards, films and the
 * support knowledge base are the Admin's data, never seeded.
 */
async function main() {
  await seedPermissions();
  await seedPolicies();
  await seedStudioWebClient();
  console.log('Seeded permissions, policies and the Studio Web client.');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
