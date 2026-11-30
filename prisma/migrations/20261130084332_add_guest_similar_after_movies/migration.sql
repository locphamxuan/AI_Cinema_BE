-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "guest_similar_after_movies" INTEGER NOT NULL DEFAULT 1;

-- Advertising was removed from the platform: drop the data it left behind.
DELETE FROM "permissions" WHERE "key" = 'ad.manage';               -- role_permissions cascade
DELETE FROM "audit_logs" WHERE "action" = 'EPISODE_AD_SLOTS_SET';  -- 10 rows
DELETE FROM "support_knowledge_articles" WHERE "title" = 'Quảng cáo khi xem phim'; -- chunks cascade