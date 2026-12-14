# AI Cinema — Backend

[![CI/CD](https://github.com/locphamxuan/AI_Cinema_BE/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/locphamxuan/AI_Cinema_BE/actions/workflows/ci-cd.yml)

NestJS 11 + Prisma 7 (PostgreSQL) API of AI Cinema, serving the back office (AI_Cinema_FE), Studio Web and the
mobile app. It covers the five main flows: movie projects commissioned from partner studios (contract, delivery,
review, AI label, compliance, pricing, release), the Coin wallet and Monthly Plan, playback on registered devices,
the Watch Party and recommendations, and AI customer support with Staff hand-off. Business rules are cited as
BR-01…BR-99, numbered as in Report 3; database triggers written in earlier migrations keep the older numbers in
their error texts.

Phát HLS qua CDN (Cloudflare R2 + Cloudflare CDN, URL có chữ ký, purge cache khi gỡ tập):
xem [`docs/cdn-cloudflare-r2.md`](docs/cdn-cloudflare-r2.md).

## Run it

Requires Node.js 24.9+ (as in `engines`, CI and the Dockerfile). Pick one of the two ways.

### A. Docker (Postgres + Redis + API, nothing else to install)

```bash
cp .env.example .env          # set JWT_SECRET; DATABASE_URL is ignored by compose
docker compose up -d --build  # migrates, then serves http://localhost:3001/api
docker compose logs -f api
docker compose down           # add -v to wipe the database
```

The database is published on `localhost:54320` (`postgres` / `postgres`, db `ai_cinema`), Redis on
`localhost:63790`. The API container runs media processing on the Redis queue and has FFmpeg.

### B. Node on your machine

```bash
npm ci                      # also generates the Prisma client (postinstall)
cp .env.example .env        # set DATABASE_URL and JWT_SECRET
npx prisma migrate deploy   # create or update the schema
npm run start:local         # http://localhost:3001/api, Swagger on /api/docs
```

Nothing is seeded. On start the API syncs the permission catalog from code and gives each role without any grant
its defaults. Accounts, policies, genres, plans, rewards, films and the support knowledge base are created on the
platform; a new database only needs its first Admin account inserted once. Public registration always creates
a `MEMBER` (18+, BR-48). The e2e suites create their own accounts and data in their own database
(`test/support/e2e-fixtures.ts`).

With a pooled `DATABASE_URL` (Neon's `-pooler` host), set `DIRECT_DATABASE_URL` to the direct host: the
Prisma CLI uses it, since a pooler cannot hold the lock `migrate deploy` takes (error P1002).

The baseline migration of 2026-10-01 expects an **empty** database: a database still holding the
old self-production schema has to be reset once (`npx prisma migrate reset`, development only).

## Tests

```bash
npm test                    # unit tests
npm run test:cov            # with coverage → coverage/lcov.info
npm run lint                # ESLint + Prettier (autofix), max 300 lines per file

npm run test:e2e:db         # throwaway Postgres on localhost:54329 (tmpfs)
npm run test:e2e            # migrate it, add the e2e fixtures, then the whole MF-1 flow
npm run test:e2e:cov        # with coverage → coverage-e2e/lcov.info (floor: 65% lines)
npm run test:e2e:db:down
```

The e2e suite only connects to `E2E_DATABASE_URL` and refuses any non-local host. It swaps FFmpeg
and the AI model for offline stand-ins (`test/support/test-doubles.ts`), so neither is needed for tests.

## CI/CD

`.github/workflows/ci-cd.yml` runs on every push and pull request:

| Job | What it checks |
| --- | --- |
| Lint, typecheck, unit tests, build | ESLint + Prettier without autofix, `tsc`, unit tests with coverage, `nest build` |
| E2E tests (Postgres, Redis) | the e2e suite with coverage against a Postgres service, then that `prisma/schema` matches the migrations |
| Dependency audit | no high or critical vulnerability in production dependencies |
| Docker image | builds the `runtime` image; on `main` or a `v*` tag, once everything above is green, pushes it to Docker Hub and deploys it to the VPS over SSH |

Repository settings (*Settings → Secrets and variables → Actions*):

- `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` — where the image is pushed.
- `VPS_HOST`, `VPS_USER`, `VPS_SSH_PRIVATE_KEY` — the server that pulls and restarts it; the container runs
  `npx prisma migrate deploy` before it starts.

## Code layout

```
src/
  common/            auth, permissions, decorators, guards, HTTP envelope, validation,
                     security (SSRF-safe URL fetching), time (business day in Vietnam),
                     hls (playlist parsing and the quality ladder shared by ingest and playback)
  config/            typed configuration, checked at start-up
  infrastructure/    Prisma, object storage (local / S3-R2), job queue (BullMQ or in-process), mailer,
                     media (FFmpeg/ffprobe processor used by media-ingest), AI model client
  modules/
    identity/        auth, user, access-control (accounts, sessions, RBAC)
    platform/        notification, audit-log, email outbox (password-reset codes), finance, genre, policy,
                     platform-setting
    production/      MF-1: movie-project, script, production-cost, project-access, studio, contract,
                     studio-handoff, studio-portal, media-ingest, content-review, publishing
    episode-access/  MF-2: Coin wallet, VNPay top-up, episode purchase, Monthly Plan, check-in, reward wheel
    playback/        MF-3/MF-4: devices, playback access and signed HLS sessions, watch progress, watch rooms
    catalog/, home-feed/, recommendation/, user-preference/, viewing-history/
                     what Members browse, the home feed and the rule-based recommendations (BR-59)
    support/         MF-5: AI chat over the knowledge base, Staff cases, AI console
prisma/              schema/*.prisma (one file per area), migrations/
test/                e2e suite (supertest against a real Postgres, plus Redis for the queue suite)
```

A module keeps its controller (HTTP only), services (one transaction per write), `dto/` and unit
specs (`<file>.spec.ts` next to the file they test) together; a large module splits into
sub-folders by concern, e.g. `media-ingest/pipeline`, `media-ingest/hls`,
`media-ingest/pipeline`. Imports inside a module are relative, across modules they start
with `src/`.

## MF-1 modules

All under `src/modules/production/` except `catalog`.

| Module | Steps | What it does |
| --- | --- | --- |
| `movie-project`, `production-cost`, `script` | 1–2 | projects owned by their Content Manager (BR-10), seasons, episodes, idea files, budget in VND (BR-40, BR-41), scripts per episode (BR-50) |
| `studio`, `contract`, `studio-handoff`, `studio-portal` | 3–4 | studio catalog and STUDIO accounts, contract PDF filled from the project and signed with signature images (BR-65, BR-66, BR-78), hand-off and studio change (BR-51, BR-52), the API Studio Web calls |
| `media-ingest` | 5–7 | direct upload of MP4/MOV to storage (BR-67), FFmpeg HLS ladder with AES-128, versions (BR-12) |
| `content-review` | 8–11 | review, AI label (BR-35) and the four compliance items (BR-37) |
| `publishing` | 12–16 | Coin price and price alerts (BR-42), scheduling, releases, take-downs to fix or for good (BR-49) |
| `catalog` | — | catalog, hearts and saved movies for signed-in Members (BR-55) |

The publish gate (BR-16) is also enforced by database triggers, so no code path can release an
episode without an approved, labeled, compliant and priced version.

## Background work

| What | How it runs | Settings |
| --- | --- | --- |
| Media processing | With `REDIS_URL` deliveries are queued (BullMQ, retries) and the client polls `GET /media-assets/:id`; without Redis they run inside the request. | `REDIS_URL`, `MEDIA_PIPELINE`, `MEDIA_CONCURRENCY` |
| Scheduled releases | due releases are published every 30 s | `PUBLICATION_SWEEP_MS` (0 = off) |
| Overdue episodes | episodes past their due date are flagged once | `OVERDUE_SWEEP_MS` |
| External HLS links | links of approved episodes delivered before direct upload are re-checked | `HLS_CHECK_MS` |
| Monthly Plan | renewals and retries, then the reminder 3 days before a renewal | `SUBSCRIPTION_RENEWAL_SWEEP_MS`, `SUBSCRIPTION_REMINDER_SWEEP_MS` |
| Payments | pending VNPay top-ups are checked and reconciled | `COIN_TOPUP_SWEEP_MS`, `PAYMENT_RECONCILE_SWEEP_MS` |
| Playback | timed-out sessions are closed and old ones purged | `STREAMING_SESSION_SWEEP_MS`, `STREAMING_SESSION_RETENTION_SWEEP_MS` |
| Support | inactive resolved cases are closed | `SUPPORT_AUTO_CLOSE_SWEEP_MS` |
