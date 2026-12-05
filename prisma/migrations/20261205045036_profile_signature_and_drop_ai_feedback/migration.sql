/*
  Warnings:

  - You are about to drop the column `ai_feedback` on the `support_messages` table. All the data in the column will be lost.
  - You are about to drop the column `ai_feedback_at` on the `support_messages` table. All the data in the column will be lost.
  - You are about to drop the column `ai_feedback_by_id` on the `support_messages` table. All the data in the column will be lost.
  - You are about to drop the column `ai_feedback_note` on the `support_messages` table. All the data in the column will be lost.

*/
-- DropForeignKey
ALTER TABLE "support_messages" DROP CONSTRAINT "support_messages_ai_feedback_by_id_fkey";

-- AlterTable
ALTER TABLE "support_messages" DROP COLUMN "ai_feedback",
DROP COLUMN "ai_feedback_at",
DROP COLUMN "ai_feedback_by_id",
DROP COLUMN "ai_feedback_note";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "signature_storage_key" VARCHAR(255),
ADD COLUMN     "signature_updated_at" TIMESTAMPTZ(6);

-- DropEnum
DROP TYPE "SupportAiFeedback";
