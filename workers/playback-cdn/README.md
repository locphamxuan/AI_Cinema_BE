# playback-cdn Worker (MF-3 phase 2)

The only door into the **private** Cloudflare R2 bucket `ai-cinema-media`.

| Path | Access |
|---|---|
| `/public/hls/<assetId>/*` (playlists, segments, subtitles) | Signed token required: `?s=&exp=&sig=`, HMAC-SHA256 over `key\|assetId\|exp` |
| Under a `PUBLIC_PREFIXES` entry (default `public/`, `ai-film/posters/`) | Served without a token (posters, artwork) |
| Anything else (`private/`, original MP4 uploads under `ai-film/`) | 404, the bucket is never read |

The token key is a member's streaming session id, or `preview.<userId>` for staff previewing a delivered version in
the back office. A member's token is **bound to the device**: HMAC over `key|assetId|exp|deviceKey`, verified with the
request's `X-Device-Id`, so a copied URL answers 403 on any other device. Only a preview token is signed without a
device. Segments are **AES-128 encrypted**; their key is served by the API (`/api/playback/s/:id/key`), never by this
Worker. Only GET and HEAD are answered; a path with an empty, `.` or `..` segment is refused.

## Deploy

1. `npx wrangler login` (the Cloudflare account that owns the bucket).
2. `npx wrangler secret put PLAYBACK_URL_SECRET`: the same value as the API's env.
3. `npx wrangler deploy`. `wrangler.toml` already binds `MEDIA_BUCKET` and serves on the free `workers.dev` address.
4. Point the API at it: `CDN_BASE_URL` (segments) and, once stored URLs are moved, `STORAGE_PUBLIC_BASE_URL`.

Leave the bucket private: **disable its r2.dev URL** and do not attach a custom domain to the bucket itself. A custom
domain, if any, belongs to this Worker. `ORIGIN_BASE` exists only for local development against a plain HTTP origin
(MinIO); when `MEDIA_BUCKET` is bound it is ignored.

## Moving off r2.dev

Stored URLs (`stream_url`, subtitle `file_url`, `poster_url`, `thumbnail_url`) still name the r2.dev host. After the
Worker is deployed and the API uses it:

1. Back the database up.
2. `npm run media:rebase-public-url -- --from=https://pub-xxxx.r2.dev --to=https://<worker>.workers.dev` (dry run:
   counts per column and warns about paths the Worker would not serve).
3. Same command with `--apply`, then set `STORAGE_PUBLIC_BASE_URL` to the Worker and restart the API.
4. Check posters, subtitles and playback on a phone, then disable the bucket's r2.dev URL.

## Tests

`npm run test:worker` (Node's test runner, an in-memory bucket stands in for R2).

## Notes

- Token binds the key and the asset, not the path: one token opens master, variants, segments and subtitles of that
  asset until `exp` (default 1h, `PLAYBACK_URL_TTL_SECONDS`). The API re-signs child URLs on every master/variant
  serve, so active playback slides forward while a leaked link expires within the TTL. This is why the design does not
  use S3 presigned URLs: those sign one object each, and an episode has thousands of segments.
- Revocation is expiry-based plus a purge: `POST /sessions/:id/stop` stops the player from refreshing, playlist
  endpoints re-check the session row on every load, and a take-down calls Cloudflare's cache purge for
  `.../public/hls/<assetId>/` (needs a zone of your own; `workers.dev` has none).
- The third path segment of an HLS path must be a UUID; `Range` is answered as a 206 (206 bodies bypass the cache);
  conditional requests answer 304/412; a read failure becomes 502.
- Local dev needs no Worker: `CDN_BASE_URL` stays empty, `STORAGE_PUBLIC_BASE_URL` points at the API's `/media` and
  the static server ignores the query string.
