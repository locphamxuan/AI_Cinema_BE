import { loadConfig } from './app-config';

const base = { DATABASE_URL: 'postgresql://localhost/db', JWT_SECRET: 'dev-secret' };

describe('loadConfig', () => {
  it('fills in development defaults', () => {
    const config = loadConfig(base);
    expect(config.isProduction).toBe(false);
    expect(config.swaggerEnabled).toBe(true);
    expect(config.storage).toMatchObject({ driver: 'local', publicBaseUrl: 'http://localhost:3001/media' });
    expect(config.jwt.accessTtlSeconds).toBe(1800);
    expect(config.redisUrl).toBeNull();
  });

  it('serves HLS from the storage origin when no CDN is configured (local dev/demo)', () => {
    const config = loadConfig(base);
    expect(config.cdn.enabled).toBe(false);
    expect(config.cdn.baseUrl).toBe('http://localhost:3001/media');
    expect(config.cdn.purge).toMatchObject({ zoneId: undefined, apiToken: undefined });
  });

  it('puts the Cloudflare custom domain in front of the bucket when CDN_BASE_URL is set', () => {
    const config = loadConfig({
      ...base,
      STORAGE_PUBLIC_BASE_URL: 'https://pub-r2.example',
      CDN_BASE_URL: 'https://stream.aicinema.example/',
      CLOUDFLARE_ZONE_ID: 'zone-1',
      CLOUDFLARE_API_TOKEN: 'cf-token',
    });
    expect(config.cdn).toMatchObject({ baseUrl: 'https://stream.aicinema.example', enabled: true });
    expect(config.cdn.purge).toMatchObject({ zoneId: 'zone-1', apiToken: 'cf-token' });
  });

  it('refuses a relative CDN_BASE_URL and half-configured purge credentials', () => {
    expect(() => loadConfig({ ...base, CDN_BASE_URL: '/media' })).toThrow('CDN_BASE_URL must be an absolute');
    expect(() => loadConfig({ ...base, CLOUDFLARE_ZONE_ID: 'zone-1' })).toThrow(
      'CLOUDFLARE_ZONE_ID and CLOUDFLARE_API_TOKEN must be set together',
    );
  });

  it('lists every invalid or missing setting at once', () => {
    const failure = () => loadConfig({ PORT: 'abc', STORAGE_DRIVER: 'ftp' });
    for (const problem of [
      'DATABASE_URL is required',
      'JWT_SECRET is required',
      'PORT must be',
      'STORAGE_DRIVER must be',
    ]) {
      expect(failure).toThrow(problem);
    }
  });

  it('refuses a weak JWT secret and private media URLs in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', MEDIA_ALLOW_PRIVATE_URLS: 'true' })).toThrow(
      /JWT_SECRET must be a random string[\s\S]*MEDIA_ALLOW_PRIVATE_URLS/,
    );
  });

  it('refuses to start production without Redis or with unsigned S3 streams', () => {
    const production = { ...base, NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(48) };
    expect(() => loadConfig(production)).toThrow(/REDIS_URL/);
    const s3 = {
      STORAGE_DRIVER: 's3',
      S3_BUCKET: 'b',
      S3_ACCESS_KEY_ID: 'k',
      S3_SECRET_ACCESS_KEY: 's',
      STORAGE_PUBLIC_BASE_URL: 'https://cdn.example.com',
    };
    const withRedis = { ...production, REDIS_URL: 'redis://r:6379' };
    expect(() => loadConfig({ ...withRedis, ...s3 })).toThrow(/PLAYBACK_URL_SECRET is required/);
    expect(loadConfig({ ...withRedis, ...s3, PLAYBACK_URL_SECRET: 'y'.repeat(32) }).isProduction).toBe(true);
    // The local-disk demo (docker compose) keeps direct URLs.
    expect(loadConfig(withRedis).playback.urlSecret).toBeUndefined();
  });

  it('hides Swagger in production unless it is switched on', () => {
    const production = { ...base, NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(48), REDIS_URL: 'redis://r:6379' };
    expect(loadConfig(production).swaggerEnabled).toBe(false);
    expect(loadConfig({ ...production, SWAGGER_ENABLED: 'true' }).swaggerEnabled).toBe(true);
  });

  it('gives playback its own rate budgets: tight on creation, generous on heartbeats', () => {
    const config = loadConfig(base);
    expect(config.rateLimit).toMatchObject({
      limit: 300,
      playbackSessionLimit: 60,
      playbackHeartbeatLimit: 1200,
    });
    const tuned = loadConfig({ ...base, RATE_LIMIT_PLAYBACK_HEARTBEAT_MAX: '5000' });
    expect(tuned.rateLimit.playbackHeartbeatLimit).toBe(5000);
  });

  it('hands out master URLs that live 5 minutes unless configured', () => {
    const config = loadConfig(base);
    expect(config.playback.urlTtlSeconds).toBe(300);
    expect(loadConfig({ ...base, PLAYBACK_URL_TTL_SECONDS: '1800' }).playback.urlTtlSeconds).toBe(1800);
  });

  it('retains finished playback sessions for a window, switchable off', () => {
    const config = loadConfig(base);
    expect(config.playback.sessionRetentionDays).toBe(90);
    expect(config.schedules.streamingSessionRetentionSweepMs).toBe(86_400_000);
    const off = loadConfig({ ...base, STREAMING_SESSION_RETENTION_DAYS: '0' });
    expect(off.playback.sessionRetentionDays).toBe(0);
  });

  it('leaves payment gateways unconfigured by default (sandbox URLs kept)', () => {
    const config = loadConfig(base);
    expect(config.payments.vnpay).toMatchObject({
      tmnCode: undefined,
      hashSecret: undefined,
      payUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
      returnUrl: undefined,
      apiUrl: 'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction',
    });
  });

  it('reads payment gateway credentials from the environment', () => {
    const config = loadConfig({
      ...base,
      VNPAY_TMN_CODE: 'TMN123',
      VNPAY_HASH_SECRET: 'hash',
      VNPAY_RETURN_URL: 'https://api.example.com/api/payments/vnpay/return',
    });
    expect(config.payments.vnpay).toMatchObject({
      tmnCode: 'TMN123',
      hashSecret: 'hash',
      returnUrl: 'https://api.example.com/api/payments/vnpay/return',
    });
  });

  it('keeps the AI recommendation layer off with plan defaults until enabled', () => {
    const config = loadConfig(base);
    expect(config.recommendationAi).toMatchObject({
      mode: 'off',
      rolloutPercent: 100,
      recallTopK: 120,
      rerankTopK: 15,
      timeoutMs: 3500,
      cacheTtlSeconds: 21600,
      profileTtlSeconds: 86400,
      profileHalfLifeDays: 45,
      mmrLambda: 0.75,
      similarMinScore: 0.65,
      dailyRerankLimit: 0,
      logRetentionDays: 90,
      sweepMs: 600000,
    });
    const tuned = loadConfig({
      ...base,
      RECOMMENDATION_AI_MODE: 'full',
      RECOMMENDATION_AI_ROLLOUT_PERCENT: '10',
      RECOMMENDATION_AI_DAILY_RERANK_LIMIT: '500',
    });
    expect(tuned.recommendationAi).toMatchObject({ mode: 'full', rolloutPercent: 10, dailyRerankLimit: 500 });
  });

  it('refuses out-of-range AI recommendation settings', () => {
    expect(() => loadConfig({ ...base, RECOMMENDATION_AI_MODE: 'auto' })).toThrow(
      'RECOMMENDATION_AI_MODE must be one of off, embeddings, full',
    );
    expect(() => loadConfig({ ...base, RECOMMENDATION_AI_ROLLOUT_PERCENT: '101' })).toThrow(
      'RECOMMENDATION_AI_ROLLOUT_PERCENT must be <= 100',
    );
    expect(() => loadConfig({ ...base, RECOMMENDATION_AI_MMR_LAMBDA: '1.5' })).toThrow(
      'RECOMMENDATION_AI_MMR_LAMBDA must be <= 1',
    );
    expect(() => loadConfig({ ...base, RECOMMENDATION_AI_SIMILAR_MIN_SCORE: '2' })).toThrow(
      'RECOMMENDATION_AI_SIMILAR_MIN_SCORE must be <= 1',
    );
  });

  it('requires the bucket credentials only with the S3 driver', () => {
    expect(() => loadConfig({ ...base, STORAGE_DRIVER: 's3' })).toThrow(/S3_BUCKET is required/);
    const config = loadConfig({
      ...base,
      STORAGE_DRIVER: 's3',
      S3_BUCKET: 'media',
      S3_ACCESS_KEY_ID: 'id',
      S3_SECRET_ACCESS_KEY: 'secret',
      STORAGE_PUBLIC_BASE_URL: 'https://cdn.example.com/',
    });
    expect(config.storage.publicBaseUrl).toBe('https://cdn.example.com');
  });
});
