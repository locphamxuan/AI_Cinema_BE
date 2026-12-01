-- AlterEnum
ALTER TYPE "ProjectStatus" ADD VALUE 'STOPPED';

-- AlterTable
ALTER TABLE "movie_projects" ADD COLUMN     "stop_reason" TEXT,
ADD COLUMN     "stopped_at" TIMESTAMPTZ(6);
