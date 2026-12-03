-- 2026-12-01: the Admin permanently deletes a movie (sensitive administrative action). The Content Manager
-- owns the content lifecycle; only the Admin may destroy a movie for good, and only when no published episode
-- or production/financial record remains (enforced in MovieProjectService.remove).

INSERT INTO "permissions" ("key", "area", "description")
VALUES ('movie:delete', 'movie-project',
    'Permanently delete a movie project and its catalog movie (Admin, sensitive); refused while a published episode or financial records remain')
ON CONFLICT ("key") DO NOTHING;

-- Grants only touch a database that already has them; on an empty one the runtime seed grants the defaults.
INSERT INTO "role_permissions" ("role", "permission_key")
SELECT 'ADMIN', "key" FROM "permissions" WHERE "key" = 'movie:delete'
  AND EXISTS (SELECT 1 FROM "role_permissions" WHERE "role" = 'ADMIN')
ON CONFLICT DO NOTHING;