/*
  Warnings:

  - You are about to drop the column `email_message_id` on the `studio_handoffs` table. All the data in the column will be lost.

*/
-- DropForeignKey
ALTER TABLE "studio_handoffs" DROP CONSTRAINT "studio_handoffs_email_message_id_fkey";

-- AlterTable
ALTER TABLE "studio_handoffs" DROP COLUMN "email_message_id";
