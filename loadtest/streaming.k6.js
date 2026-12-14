/**
 * k6 load test: N members watch one episode at the same time (Main Flow 3).
 *
 * Each virtual user signs in with its own member account, opens a streaming session
 * from its own device, reads the signed master and variant playlists and the AES key,
 * then "plays": it downloads the segments at real-time pace and sends a heartbeat every
 * HEARTBEAT_SECONDS until HOLD_SECONDS have passed, then stops the session.
 *
 * Run (see loadtest/README.md):
 *   k6 run -e BASE_URL=http://localhost:3000 -e EPISODE_ID=<uuid> -e VUS=50 loadtest/streaming.k6.js
 */
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';
import { uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';
import { textSummary } from 'https://jslib.k6.io/k6-summary/0.1.0/index.js';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const API = `${BASE_URL}/api`;
const EPISODE_ID = __ENV.EPISODE_ID;
const VUS = int('VUS', 10);
const HOLD_SECONDS = int('HOLD_SECONDS', 300);
const RAMP_SECONDS = int('RAMP_SECONDS', 60);
const HEARTBEAT_SECONDS = int('HEARTBEAT_SECONDS', 12);
const FETCH_SEGMENTS = (__ENV.FETCH_SEGMENTS || '1') !== '0';
const QUALITY = __ENV.QUALITY || '';
const USER_PREFIX = __ENV.USER_PREFIX || 'loadtest';
const USER_DOMAIN = __ENV.USER_DOMAIN || 'aicinema.test';
const USER_PASSWORD = __ENV.USER_PASSWORD || 'Loadtest@123';
const REGISTER = __ENV.REGISTER === '1';
const PLATFORM = __ENV.DEVICE_PLATFORM || 'ANDROID';
// Shared mode: one existing account opens one session in setup() and every VU plays it,
// so no test accounts are needed (the plan allows one concurrent stream per account).
const SHARED_EMAIL = __ENV.EMAIL || '';
const SHARED = SHARED_EMAIL !== '';

// The access token lives 30 minutes and this script does not refresh it.
if (HOLD_SECONDS + RAMP_SECONDS > 1500) throw new Error('HOLD_SECONDS + RAMP_SECONDS must stay under 1500');
// The master URL from POST /sessions lives PLAYBACK_URL_TTL_SECONDS (5 minutes): the last VU must read it before then.
if (SHARED && RAMP_SECONDS > 240) throw new Error('With EMAIL (shared session) keep RAMP_SECONDS at 240 or less');

const streamsOpened = new Counter('streams_opened');
const streamStartOk = new Rate('stream_start_ok');
const timeToFirstSegment = new Trend('time_to_first_segment', true);
const segmentStall = new Rate('segment_stall');
const heartbeatOk = new Rate('heartbeat_ok');

// Only read by `k6 cloud run`: where Grafana generates the load (near the viewers by default).
const LOAD_ZONE = __ENV.LOAD_ZONE || 'amazon:sg:singapore';

export const options = {
  cloud: {
    name: `AI Cinema streaming ${VUS} viewers${FETCH_SEGMENTS ? '' : ' (API only)'}`,
    distribution: { viewers: { loadZone: LOAD_ZONE, percent: 100 } },
  },
  setupTimeout: SHARED ? '1m' : '30m', // Grafana Cloud allows 10m at most
  scenarios: {
    viewers: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: 1,
      maxDuration: `${RAMP_SECONDS + HOLD_SECONDS + 120}s`,
    },
  },
  thresholds: {
    stream_start_ok: ['rate>0.99'],
    heartbeat_ok: ['rate>0.99'],
    segment_stall: ['rate<0.01'],
    'http_req_duration{name:session_open}': ['p(95)<1000'],
    'http_req_duration{name:heartbeat}': ['p(95)<500'],
    'http_req_duration{name:master_playlist}': ['p(95)<500'],
    'http_req_duration{name:variant_playlist}': ['p(95)<500'],
    time_to_first_segment: ['p(95)<3000'],
  },
};

/** Signs every account in once, slowly enough for the per-IP auth limit (RATE_LIMIT_AUTH_MAX). */
export function setup() {
  if (!EPISODE_ID) fail('Set EPISODE_ID to an episode every test account can watch');
  if (SHARED) {
    const login = signIn('login', { email: SHARED_EMAIL, password: __ENV.PASSWORD || USER_PASSWORD });
    if (!login) fail(`Could not sign in ${SHARED_EMAIL}`);
    const deviceId = __ENV.DEVICE_ID || uuidv4();
    const session = openSession(login.accessToken, deviceId, 'k6 shared viewer');
    if (!session) fail('Could not open the shared session: see the warning above');
    console.log(`Shared session ${session.sessionId} on device ${deviceId}`);
    return { shared: { email: SHARED_EMAIL, token: login.accessToken, deviceId, session } };
  }
  const accounts = [];
  for (let i = 1; i <= VUS; i++) {
    const email = `${USER_PREFIX}+${i}@${USER_DOMAIN}`;
    let session = signIn('login', { email, password: USER_PASSWORD });
    if (!session && REGISTER) {
      session = signIn('register', {
        email,
        password: USER_PASSWORD,
        fullName: `Load Test ${i}`,
        dateOfBirth: '2000-01-01',
        acceptedTerms: true,
      });
    }
    if (!session) fail(`Could not sign in ${email}`);
    accounts.push({ email, token: session.accessToken });
  }
  console.log(`Signed in ${accounts.length} accounts`);
  return { accounts };
}

export default function (data) {
  const account = data.shared || data.accounts[exec.vu.idInTest - 1];
  // Spread session openings over the ramp so the start looks like real viewers arriving.
  sleep((RAMP_SECONDS * (exec.vu.idInTest - 1)) / Math.max(VUS, 1));

  const deviceId = data.shared ? data.shared.deviceId : uuidv4();
  const auth = { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' };
  const started = Date.now();

  const session = data.shared ? data.shared.session : openSession(account.token, deviceId, `k6 viewer ${exec.vu.idInTest}`);
  if (!session) {
    streamStartOk.add(false);
    return;
  }
  const device = { 'X-Device-Id': deviceId };

  const master = http.get(session.stream.masterUrl, { headers: device, tags: { name: 'master_playlist' } });
  const variantUrl = check(master, { 'master playlist 200': (r) => r.status === 200 }) && pickVariant(master.body);
  if (!variantUrl) {
    streamStartOk.add(false);
    return;
  }
  const variant = http.get(variantUrl, { headers: device, tags: { name: 'variant_playlist' } });
  if (!check(variant, { 'variant playlist 200': (r) => r.status === 200 })) {
    streamStartOk.add(false);
    return;
  }
  const media = parseVariant(variant.body);
  if (media.keyUrl) {
    const key = http.get(media.keyUrl, { headers: device, tags: { name: 'aes_key' } });
    check(key, { 'AES key 16 bytes': (r) => r.status === 200 && (r.body || '').length >= 16 });
  }
  if (media.segments.length === 0) {
    streamStartOk.add(false);
    return;
  }

  streamsOpened.add(1);
  streamStartOk.add(true);
  play(session.sessionId, media.segments, auth, device, started);
}

function play(sessionId, segments, auth, device, started) {
  const until = Date.now() + HOLD_SECONDS * 1000;
  let position = 0;
  let index = 0;
  let lastBeat = Date.now();
  let first = true;

  while (Date.now() < until) {
    const segment = segments[index % segments.length];
    const t0 = Date.now();
    if (FETCH_SEGMENTS) {
      // The CDN worker binds segments to the session's device, like the playlists and the key.
      const res = http.get(segment.url, { headers: device, tags: { name: 'segment' }, responseType: 'none' });
      check(res, { 'segment 200': (r) => r.status === 200 });
      const took = (Date.now() - t0) / 1000;
      segmentStall.add(took > segment.duration);
      if (first) timeToFirstSegment.add(Date.now() - started);
    }
    first = false;
    sleep(Math.max(0, segment.duration - (Date.now() - t0) / 1000));
    position += segment.duration;
    index += 1;
    if (index % segments.length === 0) position = 0; // loop the episode for long holds

    if (Date.now() - lastBeat >= HEARTBEAT_SECONDS * 1000) {
      const watched = Math.round((Date.now() - lastBeat) / 1000);
      const beat = http.patch(
        `${API}/playback/sessions/${sessionId}/heartbeat`,
        JSON.stringify({ positionSeconds: Math.floor(position), watchedSeconds: watched }),
        { headers: { ...auth, ...device }, tags: { name: 'heartbeat' } },
      );
      heartbeatOk.add(check(beat, { 'heartbeat 2xx': (r) => r.status >= 200 && r.status < 300 }));
      lastBeat = Date.now();
    }
  }

  // The shared session stays open for the other VUs; teardown() stops it.
  if (!SHARED) stopSession(sessionId, auth, device, position);
}

/** Shared mode: free the account's only stream slot once every VU is done. */
export function teardown(data) {
  if (!data || !data.shared) return;
  const { token, deviceId, session } = data.shared;
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  stopSession(session.sessionId, auth, { 'X-Device-Id': deviceId }, 0);
}

function openSession(token, deviceId, deviceName) {
  const res = http.post(
    `${API}/playback/sessions`,
    JSON.stringify({ episodeId: EPISODE_ID, deviceName, devicePlatform: PLATFORM }),
    {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Device-Id': deviceId, 'Idempotency-Key': uuidv4() },
      tags: { name: 'session_open' },
    },
  );
  if (check(res, { 'session opened (2xx)': (r) => r.status >= 200 && r.status < 300 })) return res.json();
  console.warn(`${deviceName}: open session ${res.status} ${res.body}`);
  return null;
}

function stopSession(sessionId, auth, device, position) {
  const stop = http.post(
    `${API}/playback/sessions/${sessionId}/stop`,
    JSON.stringify({ positionSeconds: Math.floor(position) }),
    { headers: { ...auth, ...device }, tags: { name: 'session_stop' } },
  );
  check(stop, { 'session stopped': (r) => r.status >= 200 && r.status < 300 });
}

function signIn(route, body) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const res = http.post(`${API}/auth/${route}`, JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json' },
      tags: { name: `auth_${route}` },
    });
    if (res.status === 200 || res.status === 201) return res.json();
    if (res.status !== 429) return null;
    sleep(Number(res.headers['Retry-After']) || 10);
  }
  return null;
}

/** First variant whose URL names QUALITY, else the first one listed. */
function pickVariant(text) {
  const urls = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  if (urls.length === 0) return null;
  return urls.find((url) => QUALITY && url.includes(`/${QUALITY}/`)) || urls[0];
}

function parseVariant(text) {
  const segments = [];
  let keyUrl = null;
  let duration = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-KEY')) {
      const match = /URI="([^"]+)"/.exec(line);
      if (match) keyUrl = match[1];
    } else if (line.startsWith('#EXTINF:')) {
      duration = parseFloat(line.slice(8)) || 4;
    } else if (line && !line.startsWith('#')) {
      segments.push({ url: line, duration: duration || 4 });
      duration = 0;
    }
  }
  return { keyUrl, segments };
}

function int(name, fallback) {
  const value = parseInt(__ENV[name] || '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function handleSummary(data) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return {
    stdout: textSummary(data, { indent: ' ', enableColors: true }),
    [`loadtest/results/streaming-${VUS}vus-${stamp}.json`]: JSON.stringify(data, null, 2),
  };
}
