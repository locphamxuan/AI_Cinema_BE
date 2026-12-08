import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import worker, { accessOf, publicPrefixes } from './worker.js';

const SECRET = 'test-secret';
const ASSET = '00000000-0000-4000-8000-000000000001';
const BASE = 'https://cdn.example';

/** An in-memory stand-in for the R2 binding: only `get` is used by the Worker. */
function bucketOf(objects) {
  const reads = [];
  return {
    reads,
    async get(key) {
      reads.push(key);
      if (!(key in objects)) return null;
      const body = objects[key];
      return {
        size: body.length,
        httpEtag: '"etag"',
        body: new Response(body).body,
        writeHttpMetadata() {},
      };
    },
  };
}

const DEVICE = '9b2f4c1e-0000-4000-8000-00000000000d';

function signed(
  path,
  { exp = Math.floor(Date.now() / 1000) + 600, s = 'session-1', asset = ASSET, device = DEVICE } = {},
) {
  const message = device ? `${s}|${asset}|${exp}|${device}` : `${s}|${asset}|${exp}`;
  const sig = createHmac('sha256', SECRET).update(message).digest('hex');
  return `${BASE}/${path}?s=${s}&exp=${exp}&sig=${sig}`;
}

let bucket;
let env;
const call = (url, init = {}, device = DEVICE) =>
  worker.fetch(new Request(url, { ...init, headers: device ? { 'X-Device-Id': device } : {} }), env, { waitUntil() {} });

beforeEach(() => {
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  bucket = bucketOf({
    [`public/hls/${ASSET}/master.m3u8`]: '#EXTM3U',
    [`public/hls/${ASSET}/subtitles/vi.vtt`]: 'WEBVTT',
    'public/posters/p.jpg': 'jpg',
    'ai-film/posters/nexus.jpg': 'jpg',
    'ai-film/ep1.mp4': 'mp4',
    'private/briefs/b.pdf': 'pdf',
  });
  env = { PLAYBACK_URL_SECRET: SECRET, MEDIA_BUCKET: bucket };
});

describe('publicPrefixes', () => {
  it('falls back to the defaults and normalises a comma list', () => {
    assert.deepEqual(publicPrefixes(undefined), ['public/', 'ai-film/posters/']);
    assert.deepEqual(publicPrefixes(' /public , art '), ['public/', 'art/']);
  });
});

describe('accessOf', () => {
  const prefixes = publicPrefixes();
  it('asks a token for episodes and lets posters through', () => {
    assert.equal(accessOf(`public/hls/${ASSET}/720p/seg_000.ts`, prefixes), 'signed');
    assert.equal(accessOf('public/posters/p.jpg', prefixes), 'open');
    assert.equal(accessOf('ai-film/posters/nexus.jpg', prefixes), 'open');
  });
  it('never serves private objects, originals, junk ids or walked paths', () => {
    assert.equal(accessOf('private/briefs/b.pdf', prefixes), null);
    assert.equal(accessOf('ai-film/ep1.mp4', prefixes), null);
    assert.equal(accessOf('public/hls/not-a-uuid/master.m3u8', prefixes), null);
    assert.equal(accessOf('ai-film/posters/../ep1.mp4', prefixes), null);
    assert.equal(accessOf('public//hls/x', prefixes), null);
  });
});

describe('fetch', () => {
  it('refuses an episode without a valid token before reading the bucket', async () => {
    assert.equal((await call(`${BASE}/public/hls/${ASSET}/master.m3u8`)).status, 403);
    assert.equal((await call(signed(`public/hls/${ASSET}/master.m3u8`, { exp: 1000 }))).status, 403);
    const other = '00000000-0000-4000-8000-000000000002';
    assert.equal((await call(signed(`public/hls/${ASSET}/master.m3u8`, { asset: other }))).status, 403);
    assert.deepEqual(bucket.reads, []);
  });

  it('serves a signed playlist and subtitle', async () => {
    const master = await call(signed(`public/hls/${ASSET}/master.m3u8`));
    assert.equal(master.status, 200);
    assert.equal(await master.text(), '#EXTM3U');
    const vtt = await call(signed(`public/hls/${ASSET}/subtitles/vi.vtt`));
    assert.equal(vtt.status, 200);
    assert.equal(vtt.headers.get('Content-Type'), 'text/vtt');
  });

  it('binds a member token to its device and signs staff previews without one', async () => {
    const url = signed(`public/hls/${ASSET}/master.m3u8`);
    assert.equal((await call(url, {}, '')).status, 403);
    assert.equal((await call(url, {}, '00000000-0000-4000-8000-0000000000ff')).status, 403);
    assert.equal((await call(url)).status, 200);
    const deviceless = signed(`public/hls/${ASSET}/master.m3u8`, { device: '' });
    assert.equal((await call(deviceless, {}, '')).status, 403);
    const preview = signed(`public/hls/${ASSET}/master.m3u8`, { s: 'preview.user-7', device: '' });
    assert.equal((await call(preview, {}, '')).status, 200);
  });

  it('serves posters without a token, as images', async () => {
    for (const path of ['public/posters/p.jpg', 'ai-film/posters/nexus.jpg']) {
      const response = await call(`${BASE}/${path}`);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
    }
  });

  it('answers 404 for originals, private objects and encoded traversal', async () => {
    for (const path of ['ai-film/ep1.mp4', 'private/briefs/b.pdf', 'ai-film/posters/%2E%2E/ep1.mp4', 'x/%E0%A4%A']) {
      assert.equal((await call(`${BASE}/${path}`)).status, 404, path);
    }
    assert.deepEqual(bucket.reads, []);
  });

  it('only answers reads', async () => {
    assert.equal((await call(`${BASE}/public/posters/p.jpg`, { method: 'PUT', body: 'x' })).status, 405);
  });
});
