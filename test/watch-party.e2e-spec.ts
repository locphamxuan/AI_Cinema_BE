import { INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { type Actor, bootApp, signIn } from './support/api';
import { readyEpisode, release } from './support/media';
import { giveMonthlyPlan, registerMember } from './support/members';
import { episodesOf, projectInProduction, type ProjectDetail } from './support/projects';

interface Room {
  id: string;
  roomCode: string;
  episodeId: string;
  hostUserId: string;
  status: string;
  currentPositionSeconds: number;
  participantCount: number;
  serverTimestamp: number;
}

/** BR-69 Watch Party over REST (the gateway is covered by unit tests) and BR-68 recommendations. */
describe('Watch party and recommendations (e2e)', () => {
  let app: INestApplication<App>;
  let reviewer: Actor;
  let creator: Actor;
  let member: Actor;
  let admin: Actor;
  let project: ProjectDetail;
  const episodeId = (i: number) => episodesOf(project)[i].id;

  beforeAll(async () => {
    app = await bootApp();
    [reviewer, creator, member, admin] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
      signIn(app, 'member01@aicinema.com'),
      signIn(app, 'admin@aicinema.com'),
    ]);
    project = await projectInProduction(reviewer, 2);
    await reviewer.patch(`/projects/${project.id}`, {
      synopsis: 'Hai người bạn cùng xem lại những thước phim cũ của thành phố.',
    });
    // Episode 1 is free (no price); episode 2 is paid until the Content Manager frees it for members.
    for (let i = 0; i < 2; i += 1) {
      await readyEpisode(reviewer, creator, episodeId(i), 10, i === 0 ? { isFreeForMember: true } : undefined);
    }
    for (let i = 0; i < 2; i += 1) {
      await release(reviewer, `/episodes/${episodeId(i)}/publications`, {});
    }
  }, 120000);

  afterAll(() => app.close());

  it('refuses a room to a member without a running Monthly plan, to create or to join (BR-69)', async () => {
    const host = await registerMember(app);
    await giveMonthlyPlan(app, host.id);
    const room = await host.post<Room>('/watch-rooms', { episodeId: episodeId(0) }, 201);
    const outsider = await registerMember(app);
    for (const [path, body] of [
      ['/watch-rooms', { episodeId: episodeId(0) }],
      ['/watch-rooms/join', { roomCode: room.roomCode }],
    ] as const) {
      const refused = await outsider.post<{ error: { details: { reason: string } } }>(path, body, 403);
      expect(refused.error.details.reason).toBe('WATCH_PARTY_PLAN_REQUIRED');
    }
    await host.post(`/watch-rooms/${room.id}/leave`, { action: 'DISBAND' }, 200);
  });

  it('runs a room: create, join by code, Host-only sync, next episode, transfer and disband', async () => {
    // Watch rooms are for Members only (2026-11-13): the Admin is refused, a second Member joins.
    await admin.post('/watch-rooms/join', { roomCode: 'ABC-DEF' }, 403);
    // A fresh Host: the seeded member01 is shared with other suites, whose streams on its other devices can still
    // hold the plan's only concurrent-stream slot (MF-4) and turn the room down with DEVICE_LIMIT_EXCEEDED.
    const host = await registerMember(app);
    const viewer = await registerMember(app);
    await Promise.all([giveMonthlyPlan(app, host.id), giveMonthlyPlan(app, viewer.id)]);
    const room = await host.post<Room>('/watch-rooms', { episodeId: episodeId(0) }, 201);
    expect(room.roomCode).toMatch(/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);

    // Codes are case- and dash-insensitive; a wrong one is a plain 404.
    const joined = await viewer.post<Room>('/watch-rooms/join', { roomCode: room.roomCode.toLowerCase() }, 200);
    expect(joined.participantCount).toBe(2);
    await viewer.post('/watch-rooms/join', { roomCode: 'ZZZ-ZZZ' }, 404);

    // Only the Host drives the clock; a late reader gets it extrapolated with the server time.
    await viewer.call('put', `/watch-rooms/${room.id}`, { state: 'PLAYING', positionSeconds: 5 }, 403);
    await host.call('put', `/watch-rooms/${room.id}`, { state: 'PLAYING', positionSeconds: 30 }, 200);
    const snapshot = await viewer.get<Room>(`/watch-rooms/${room.id}`);
    expect(snapshot.status).toBe('PLAYING');
    expect(snapshot.currentPositionSeconds).toBeGreaterThanOrEqual(30);
    expect(snapshot.serverTimestamp).toEqual(expect.any(Number));
    await reviewer.get(`/watch-rooms/${room.id}`, 403);

    // The Monthly plan covers the paid episode, so the Host moves the room on; a member cannot.
    const moved = await host.post<Room & { blockedUserIds: string[] }>(`/watch-rooms/${room.id}/next-episode`, {}, 200);
    expect(moved).toMatchObject({ episodeId: episodeId(1), status: 'PAUSED', blockedUserIds: [] });
    await viewer.post(`/watch-rooms/${room.id}/next-episode`, {}, 403);

    // A leaving Host hands the room to the earliest member; that Host then closes it for everyone.
    const handed = await host.post<{ closed: boolean; newHostUserId: string }>(
      `/watch-rooms/${room.id}/leave`,
      {},
      200,
    );
    expect(handed.closed).toBe(false);
    const closed = await viewer.post<{ closed: boolean }>(`/watch-rooms/${room.id}/leave`, { action: 'DISBAND' }, 200);
    expect(closed.closed).toBe(true);
    await host.post(`/watch-rooms/${room.id}/join`, {}, 409);
  });

  it('hands the room to the member the Host picks, who then controls it (BR-69)', async () => {
    const host = await registerMember(app);
    const first = await registerMember(app);
    const chosen = await registerMember(app);
    for (const actor of [host, first, chosen]) await giveMonthlyPlan(app, actor.id);
    const room = await host.post<Room>('/watch-rooms', { episodeId: episodeId(0) }, 201);
    await first.post('/watch-rooms/join', { roomCode: room.roomCode }, 200);
    await chosen.post('/watch-rooms/join', { roomCode: room.roomCode }, 200);

    const leave = `/watch-rooms/${room.id}/leave`;
    const unnamed = await host.post<{ error: { details: { reason: string } } }>(leave, { action: 'TRANSFER' }, 400);
    expect(unnamed.error.details.reason).toBe('NEW_HOST_REQUIRED');
    const handed = await host.post<{ closed: boolean; newHostUserId: string }>(
      leave,
      { action: 'TRANSFER', newHostUserId: chosen.id },
      200,
    );
    expect(handed).toEqual({ closed: false, newHostUserId: chosen.id });
    await chosen.call('put', `/watch-rooms/${room.id}`, { state: 'PLAYING', positionSeconds: 5 }, 200);
    await first.call('put', `/watch-rooms/${room.id}`, { state: 'PAUSED', positionSeconds: 5 }, 403);
    await chosen.post(leave, { action: 'DISBAND' }, 200);
  });

  it('recommends to a member and shows trending titles (BR-68)', async () => {
    const forYou = await member.get<{ movieId: string; source: string }[]>('/recommendations/for-you');
    expect(Array.isArray(forYou)).toBe(true);
    expect(forYou.every((r) => r.source === 'hybrid')).toBe(true);

    await request(app.getHttpServer()).get('/api/recommendations/trending').expect(401);
    const rows =
      await member.get<{ movieId: string; ageRating: string | null; source: string; score: number }[]>(
        '/recommendations/trending',
      );
    // Other suites publish movies too: assert the ranking, not where this project lands in it.
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r, i) => i === 0 || rows[i - 1].score >= r.score)).toBe(true);
    expect(rows.every((r) => r.ageRating !== 'T18' && r.source === 'trending')).toBe(true);
  });

  it('reads viewing behavior: a movie watched to the end leaves the list and shapes the next picks (BR-68)', async () => {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
    try {
      await prisma.watchProgress.upsert({
        where: { userId_episodeId: { userId: member.id, episodeId: episodeId(0) } },
        create: {
          userId: member.id,
          episodeId: episodeId(0),
          positionSeconds: 600,
          durationSeconds: 600,
          completed: true,
        },
        update: { positionSeconds: 600, durationSeconds: 600, completed: true },
      });
    } finally {
      await prisma.$disconnect();
    }
    const forYou = await member.get<{ movieId: string; reason: string }[]>('/recommendations/for-you');
    expect(forYou.some((r) => r.movieId === project.id)).toBe(false);
    expect(forYou.every((r) => typeof r.reason === 'string')).toBe(true);

    const after = await member.get<{ movieId: string; source: string }[]>(`/recommendations/after/${project.id}`);
    expect(after.every((r) => r.movieId !== project.id && r.source === 'after')).toBe(true);
    await member.get('/recommendations/after/00000000-0000-4000-8000-000000000000', 404);
    await member.get('/recommendations/after/not-a-uuid', 400);
  });

  it('shows similar movies on a movie page, never the movie itself', async () => {
    const rows = await member.get<{ movieId: string; source: string; ageRating: string | null }[]>(
      `/recommendations/similar/${project.id}`,
    );
    expect(rows.every((r) => r.movieId !== project.id && r.source === 'similar' && r.ageRating !== 'T18')).toBe(true);
    await member.get('/recommendations/similar/00000000-0000-4000-8000-000000000000', 404);
  });

  it('adds, accepts, lists, blocks and unblocks a friend (BR-69 invites)', async () => {
    const friend = await registerMember(app);
    await member.post('/friends', {}, 400);
    const sent = await member.post<{ id: string; status: string }>('/friends', { receiverId: friend.id });
    expect(sent.status).toBe('PENDING');
    await friend.post(`/friends/${sent.id}/respond`, {}, 400);
    const accepted = await friend.post<{ status: string }>(`/friends/${sent.id}/respond`, { accept: true }, 201);
    expect(accepted.status).toBe('ACCEPTED');
    const friends = await member.get<{ id: string; friend?: { id: string } }[]>('/friends');
    expect(friends.find((f) => f.id === sent.id)?.friend?.id).toBe(friend.id);
    // A friend can be added by email too (2026-11-13); an unknown email is a 404.
    await member.post('/friends', { receiverEmail: 'khong-ton-tai@aicinema.test' }, 404);
    await member.post('/friends', {}, 400);
    await member.post('/friends', { receiverId: member.id }, 403);
    await member.post('/friends', { receiverId: '00000000-0000-4000-8000-000000000000' }, 404);
    await member.post('/friends', { receiverId: friend.id }, 409);
    await friend.post('/friends', { receiverId: member.id }, 409);
    await member.post(`/friends/${sent.id}/respond`, { accept: true }, 403);
    await friend.post(`/friends/${sent.id}/respond`, { accept: true }, 409);
    await friend.post('/friends/00000000-0000-4000-8000-000000000000/respond', { accept: true }, 404);
    await member.get('/friends?status=ACCEPTED');

    const stranger = await registerMember(app);
    const asked = await stranger.post<{ id: string }>('/friends', { receiverId: member.id });
    const refused = await member.post<{ status: string }>(`/friends/${asked.id}/respond`, { accept: false }, 201);
    expect(refused.status).toBe('BLOCKED');
    await stranger.post('/friends', { receiverId: member.id }, 403);

    await member.post(`/friends/${friend.id}/block`, {}, 201);
    await member.call('delete', `/friends/${friend.id}/block`);
  });
});
