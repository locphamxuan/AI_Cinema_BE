/*
  Warnings:

  - You are about to drop the `transaction_flags` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "transaction_flags" DROP CONSTRAINT "transaction_flags_coin_transaction_id_fkey";

-- DropForeignKey
ALTER TABLE "transaction_flags" DROP CONSTRAINT "transaction_flags_reviewed_by_id_fkey";

-- DropTable
DROP TABLE "transaction_flags";

-- DropEnum
DROP TYPE "TransactionFlagStatus";
