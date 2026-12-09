# AI Content Labeling & Compliance Engine

Điều 44 Luật số 134/2025/QH15 and Điều 18 Nghị định số 142/2026/NĐ-CP ask that content made or edited by AI carries a
visible label and a machine-readable tag, that nothing goes public without one, and that labelling can be shown to
the regulator. This is how the API does each.

## 1. Label and metadata tag

- The Content Manager confirms or changes the label the studio proposed (MF-1 step 10, `POST /media-assets/:id/ai-content-labels`).
  The text must say the content is AI-made: it contains "AI" or "trí tuệ nhân tạo"
  (`src/modules/production/content-review/ai-label-rules.ts`, same rule in the FE `LabelPanel`).
- Visible label: `aiLabel` of `POST /playback/sessions` (type, text, place, `legalBasis`); the Mobile player draws it
  over every picture (`AiLabelOverlay`).
- Metadata tag: every master playlist the API renders (`/api/playback/s/:session/master.m3u8` and the staff preview)
  starts with `#EXT-X-SESSION-DATA` lines (RFC 8216 §4.3.4.4), written by
  `src/modules/playback/streaming-session/ai-label-tags.ts`:

  ```
  #EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.type",VALUE="AI_GENERATED"
  #EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.text",VALUE="Phim được tạo bằng trí tuệ nhân tạo (AI)",LANGUAGE="vi"
  #EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.basis",VALUE="Điều 44 Luật số 134/2025/QH15; Điều 18 Nghị định số 142/2026/NĐ-CP",LANGUAGE="vi"
  #EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.policy-version",VALUE="1.0"
  ```

  The tag lives in the playlist, not in the video file: the label is set after the film is transcoded, and a changed
  label is in the next playlist with no re-encoding.

## 2. Nothing public without a valid label

A label is valid when it exists, says the content is AI-made, and the AI labeling policy it followed is still in force
(`labelProblem`). It is checked:

| Where | What happens |
|---|---|
| `missingForRelease` (publish now, schedule, release all) | 409 with what is missing |
| `recordLabelPublished` (the moment a release goes out, scheduled ones included) | refused; a scheduled release is withdrawn and the Content Manager told |
| DB trigger `episodes_publish_gate` (migration `publish_compliance_gate`) | no row reaches SCHEDULED/PUBLISHED without a label and four PASS checks |
| `PlaybackAccessService.verify` | 409 `AI_LABEL_MISSING`, nothing plays |

## 3. Audit trail for the regulator

`audit_logs` events: `AI_LABEL_APPLIED` (with the previous label, policy id/version, place, legal basis),
`COMPLIANCE_PASSED` / `COMPLIANCE_FAILED`, `AI_LABEL_PUBLISHED`, `AI_LABEL_WITHDRAWN`.

Admin only (`compliance:report.read`, locked on ADMIN and refused to every other role):

- `GET /api/admin/compliance/ai-labels?from=YYYY-MM-DD&to=YYYY-MM-DD[&movieId=]`: counts, every published episode
  without a valid label, and the events of the period.
- `GET /api/admin/compliance/ai-labels.csv`: the same events as CSV (UTF-8 BOM, Vietnam time).

### Append-only `audit_logs` (migration to create)

The owner creates the migration (no schema change, so create it empty, then paste the SQL below into it):

```bash
npx prisma migrate dev --create-only --name audit_logs_append_only
# paste the SQL into prisma/migrations/<timestamp>_audit_logs_append_only/migration.sql
npx prisma migrate dev
```

```sql
-- Điều 44 Luật 134/2025/QH15, Điều 18 NĐ 142/2026/NĐ-CP: the audit trail is the evidence handed to the regulator.
-- audit_logs is append-only: no row is ever changed or deleted, by the API or by hand. The one change allowed is
-- the ON DELETE SET NULL of its two foreign keys (an account or a project deleted), which keeps the row itself.
CREATE FUNCTION "audit_logs_append_only"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."id" = OLD."id"
           AND NEW."entity_type" = OLD."entity_type"
           AND NEW."entity_id" = OLD."entity_id"
           AND NEW."action" = OLD."action"
           AND NEW."actor_type" = OLD."actor_type"
           AND NEW."payload" IS NOT DISTINCT FROM OLD."payload"
           AND NEW."created_at" = OLD."created_at"
           AND (NEW."actor_id" IS NOT DISTINCT FROM OLD."actor_id" OR NEW."actor_id" IS NULL)
           AND (NEW."project_id" IS NOT DISTINCT FROM OLD."project_id" OR NEW."project_id" IS NULL) THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'audit_logs is append-only: % is refused', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_logs_no_update_delete"
    BEFORE UPDATE OR DELETE ON "audit_logs"
    FOR EACH ROW
    EXECUTE FUNCTION "audit_logs_append_only"();

CREATE TRIGGER "audit_logs_no_truncate"
    BEFORE TRUNCATE ON "audit_logs"
    FOR EACH STATEMENT
    EXECUTE FUNCTION "audit_logs_append_only"();
```

Like the other hand-written triggers, it does not show in `prisma migrate diff`: never drop it in a later migration.
Tried on the e2e database on 09/12/2026: UPDATE, DELETE and TRUNCATE are refused, `actor_id → NULL` passes, and the
whole e2e suite (33 suites, 193 tests) passes with the trigger on.
