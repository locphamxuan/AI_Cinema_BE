-- DropIndex
DROP INDEX "support_knowledge_chunks_embedding_idx";

-- CreateTable
CREATE TABLE "user_genre_preferences" (
    "user_id" UUID NOT NULL,
    "genre_id" UUID NOT NULL,
    "preference_score" DOUBLE PRECISION NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_genre_preferences_pkey" PRIMARY KEY ("user_id","genre_id")
);

-- CreateIndex
CREATE INDEX "user_genre_preferences_user_id_idx" ON "user_genre_preferences"("user_id");

-- AddForeignKey
ALTER TABLE "user_genre_preferences" ADD CONSTRAINT "user_genre_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_genre_preferences" ADD CONSTRAINT "user_genre_preferences_genre_id_fkey" FOREIGN KEY ("genre_id") REFERENCES "genres"("id") ON DELETE CASCADE ON UPDATE CASCADE;
