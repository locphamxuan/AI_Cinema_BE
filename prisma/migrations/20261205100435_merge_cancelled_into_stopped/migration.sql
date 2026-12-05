UPDATE "movie_projects" SET "status"='STOPPED', "stop_reason"=COALESCE("stop_reason","cancel_reason"), "stopped_at"=COALESCE("stopped_at","cancelled_at","updated_at") WHERE "status"='CANCELLED';
UPDATE "notifications" SET "type"='PROJECT_STOPPED' WHERE "type"='PROJECT_CANCELLED';
UPDATE "audit_logs" SET "action"='PROJECT_STOPPED' WHERE "action"='PROJECT_CANCELLED';
ALTER TABLE "movie_projects" DROP CONSTRAINT "movie_projects_studio_check";
CREATE OR REPLACE FUNCTION "enforce_episode_release_project"() RETURNS trigger AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "movie_projects" WHERE "id" = NEW."movie_id" AND "status" = 'STOPPED') THEN
        RAISE EXCEPTION 'BR-39: episode % belongs to a stopped project', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;



BEGIN;
CREATE TYPE "ProjectStatus_new" AS ENUM ('DRAFT', 'IN_PRODUCTION', 'COMPLETED', 'UNDER_REVISION', 'STOPPED', 'REMOVED', 'DELETED');
ALTER TABLE "public"."movie_projects" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "movie_projects" ALTER COLUMN "status" TYPE "ProjectStatus_new" USING ("status"::text::"ProjectStatus_new");
ALTER TYPE "ProjectStatus" RENAME TO "ProjectStatus_old";
ALTER TYPE "ProjectStatus_new" RENAME TO "ProjectStatus";
DROP TYPE "public"."ProjectStatus_old";
ALTER TABLE "movie_projects" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
COMMIT;

-- AlterTable
ALTER TABLE "movie_projects" DROP COLUMN "cancel_reason",
DROP COLUMN "cancelled_at";


ALTER TABLE "movie_projects" ADD CONSTRAINT "movie_projects_studio_check" CHECK ("status" NOT IN ('IN_PRODUCTION','COMPLETED','UNDER_REVISION') OR "studio_id" IS NOT NULL);