-- 2026-11-28: the Content Manager replaces the Content Creator and the Content Reviewer. One Content Manager owns a
-- movie project end to end (structure, script, contract, review, price, publishing); the Admin only oversees it.

-- 1. Creator teams go: episodes are no longer given to individual Creators (BR-13 retired).
DROP TRIGGER IF EXISTS "episodes_assignee_in_project" ON "episodes";
DROP FUNCTION IF EXISTS "enforce_episode_assignee_in_project"();
ALTER TABLE "episodes" DROP CONSTRAINT IF EXISTS "episodes_assigned_creator_id_fkey";
DROP INDEX IF EXISTS "episodes_assigned_creator_id_idx";
ALTER TABLE "episodes" DROP COLUMN "assigned_creator_id";
DROP TABLE "project_creator_assignments";

-- 2. The Reviewer in charge of a project becomes its Content Manager; the lead Creator column goes.
ALTER TABLE "movie_projects" DROP CONSTRAINT "movie_projects_creator_id_fkey";
DROP INDEX "movie_projects_creator_id_idx";
ALTER TABLE "movie_projects" DROP COLUMN "creator_id";
ALTER TABLE "movie_projects" RENAME COLUMN "reviewer_id" TO "manager_id";
ALTER TABLE "movie_projects" RENAME CONSTRAINT "movie_projects_reviewer_id_fkey" TO "movie_projects_manager_id_fkey";
ALTER INDEX "movie_projects_reviewer_id_idx" RENAME TO "movie_projects_manager_id_idx";

-- 3. ASSIGNED meant "a lead Creator was given the project"; the manager owns it from the start.
-- BR-59 check compares against the enum: dropped for the type change and recreated unchanged below.
ALTER TABLE "movie_projects" DROP CONSTRAINT "movie_projects_studio_check";
ALTER TABLE "movie_projects" ALTER COLUMN "status" DROP DEFAULT;
ALTER TYPE "ProjectStatus" RENAME TO "ProjectStatus_old";
CREATE TYPE "ProjectStatus" AS ENUM ('DRAFT', 'IN_PRODUCTION', 'COMPLETED', 'UNDER_REVISION', 'CANCELLED');
ALTER TABLE "movie_projects" ALTER COLUMN "status" TYPE "ProjectStatus"
    USING (CASE WHEN "status"::text = 'ASSIGNED' THEN 'DRAFT' ELSE "status"::text END)::"ProjectStatus";
ALTER TABLE "movie_projects" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
DROP TYPE "ProjectStatus_old";
ALTER TABLE "movie_projects" ADD CONSTRAINT "movie_projects_studio_check" CHECK (
    "status" NOT IN ('IN_PRODUCTION', 'COMPLETED', 'UNDER_REVISION') OR "studio_id" IS NOT NULL
);

-- 4. Every Creator and Reviewer account becomes a Content Manager account.
DELETE FROM "role_permissions" WHERE "role"::text IN ('CONTENT_CREATOR', 'CONTENT_REVIEWER');
ALTER TABLE "users" DROP CONSTRAINT "users_studio_role_check";
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;
ALTER TYPE "UserRole" RENAME TO "UserRole_old";
CREATE TYPE "UserRole" AS ENUM ('MEMBER', 'CONTENT_MANAGER', 'STAFF', 'ADMIN', 'STUDIO');
ALTER TABLE "users" ALTER COLUMN "role" TYPE "UserRole"
    USING (CASE WHEN "role"::text IN ('CONTENT_CREATOR', 'CONTENT_REVIEWER') THEN 'CONTENT_MANAGER' ELSE "role"::text END)::"UserRole";
ALTER TABLE "role_permissions" ALTER COLUMN "role" TYPE "UserRole" USING "role"::text::"UserRole";
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'MEMBER';
DROP TYPE "UserRole_old";
ALTER TABLE "users" ADD CONSTRAINT "users_studio_role_check" CHECK (("role" = 'STUDIO') = ("studio_id" IS NOT NULL));

-- 5. The Admin's new oversight permission: reassign a project's Content Manager and cancel a project.
INSERT INTO "permissions" ("key", "area", "description")
VALUES ('project:oversee', 'movie-project', 'Reassign the Content Manager of a project or cancel a project, as oversight')
ON CONFLICT ("key") DO NOTHING;

-- 6. Grants only touch a database that already has them; on an empty one the seed grants the defaults.
-- The project work moves from the Admin to the Content Manager; the Admin keeps oversight, settings and finance.
DELETE FROM "role_permissions"
WHERE "role" = 'ADMIN' AND "permission_key" IN (
    'project:create', 'script:approve', 'episode:price', 'episode:publish', 'project:change.review', 'cost:approve',
    'cost:adjust', 'contract:manage', 'price-alert:manage', 'genre:manage', 'support:case.manage', 'support:case.assign'
);

INSERT INTO "role_permissions" ("role", "permission_key")
SELECT 'ADMIN', "key" FROM "permissions" WHERE "key" = 'project:oversee'
  AND EXISTS (SELECT 1 FROM "role_permissions" WHERE "role" = 'ADMIN')
ON CONFLICT DO NOTHING;

INSERT INTO "role_permissions" ("role", "permission_key")
SELECT 'CONTENT_MANAGER', "key" FROM "permissions"
WHERE "key" IN (
    'project:create', 'project:manage', 'script:write', 'script:approve', 'content:review', 'media:ingest',
    'contract:manage', 'contract:document.read', 'cost:adjust', 'episode:price', 'episode:publish', 'genre:manage'
)
  AND EXISTS (SELECT 1 FROM "role_permissions")
ON CONFLICT DO NOTHING;

-- 7. Change requests and cost requests waited for the Admin's answer; the Content Manager now decides alone.
DELETE FROM "permissions" WHERE "key" IN ('project:suggest', 'project:change.review', 'cost:request', 'cost:approve');
