-- Only the Admin manages the genre catalog (07/12/2026); a Content Manager picks from it.
DELETE FROM "role_permissions"
WHERE "role" = 'CONTENT_MANAGER' AND "permission_key" = 'genre:manage';

INSERT INTO "role_permissions" ("role", "permission_key")
SELECT 'ADMIN', "key" FROM "permissions" WHERE "key" = 'genre:manage'
  AND EXISTS (SELECT 1 FROM "role_permissions" WHERE "role" = 'ADMIN')
ON CONFLICT DO NOTHING;