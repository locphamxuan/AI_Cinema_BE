/*
  Warnings:

  - You are about to drop the column `synopsis` on the `episodes` table. All the data in the column will be lost.
  - You are about to drop the `project_scripts` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `script_reviews` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `script_versions` table. If the table is not empty, all the data it contains will be lost.

*/
-- AlterEnum
ALTER TYPE "IdeaFilePurpose" ADD VALUE 'SCRIPT';

-- DropForeignKey
ALTER TABLE "project_scripts" DROP CONSTRAINT "project_scripts_project_id_fkey";

-- DropForeignKey
ALTER TABLE "script_reviews" DROP CONSTRAINT "script_reviews_project_id_fkey";

-- DropForeignKey
ALTER TABLE "script_reviews" DROP CONSTRAINT "script_reviews_reviewer_id_fkey";

-- DropForeignKey
ALTER TABLE "script_versions" DROP CONSTRAINT "script_versions_project_id_fkey";

-- DropForeignKey
ALTER TABLE "script_versions" DROP CONSTRAINT "script_versions_submitted_by_id_fkey";

-- AlterTable
ALTER TABLE "episodes" DROP COLUMN "synopsis",
ADD COLUMN     "script" TEXT;

-- AlterTable
ALTER TABLE "movie_idea_files" ADD COLUMN     "episode_id" UUID;

-- AlterTable
ALTER TABLE "movie_projects" ADD COLUMN     "script_completed_at" TIMESTAMPTZ(6);

-- DropTable
DROP TABLE "project_scripts";

-- DropTable
DROP TABLE "script_reviews";

-- DropTable
DROP TABLE "script_versions";

-- DropEnum
DROP TYPE "ScriptReviewStage";

-- DropEnum
DROP TYPE "ScriptStatus";

-- CreateIndex
CREATE INDEX "movie_idea_files_episode_id_idx" ON "movie_idea_files"("episode_id");

-- AddForeignKey
ALTER TABLE "movie_idea_files" ADD CONSTRAINT "movie_idea_files_episode_id_fkey" FOREIGN KEY ("episode_id") REFERENCES "episodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DELETE FROM "role_permissions" WHERE "permission_key" IN ('script:write', 'script:approve');
DELETE FROM "permissions" WHERE "key" IN ('script:write', 'script:approve');