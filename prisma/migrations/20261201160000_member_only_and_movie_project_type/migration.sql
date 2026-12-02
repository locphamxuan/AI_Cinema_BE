CREATE TYPE "MovieProjectType" AS ENUM (
    'FEATURE_FILM',
    'EPISODIC_SERIES',
    'MULTI_SEASON'
);

ALTER TABLE "movie_projects"
ADD COLUMN "project_type" "MovieProjectType";

-- Owner-approved cleanup: guest playback sessions are no longer supported.
DELETE FROM "streaming_sessions"
WHERE "user_id" IS NULL;

ALTER TABLE "streaming_sessions"
DROP CONSTRAINT "streaming_sessions_owner_check";

DROP INDEX "streaming_sessions_guest_key_idx";

ALTER TABLE "streaming_sessions"
ALTER COLUMN "user_id" SET NOT NULL,
DROP COLUMN "guest_key";

ALTER TABLE "episodes"
DROP COLUMN "is_free_for_guest";

ALTER TABLE "platform_settings"
DROP CONSTRAINT "platform_settings_free_starter_check",
DROP COLUMN "free_starter_episode_count";
