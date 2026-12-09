import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { type Actor, bootApp, signIn } from './support/api';
import { readyEpisode, release, unpublish } from './support/media';
import { episodesOf, projectInProduction, type ProjectDetail } from './support/projects';

interface ReportEvent {
  action: string;
  movieTitle: string | null;
  episodeNumber: number | null;
  labelText: string | null;
  policyVersion: string | null;
  legalBasis: string | null;
}
interface Report {
  summary: { labelsApplied: number; labelsPublished: number; labelsWithdrawn: number; publishedWithValidLabel: number };
  publishedWithoutValidLabel: unknown[];
  events: ReportEvent[];
}

/** Điều 44 Luật 134/2025/QH15: the AI label audit trail of a movie, read and exported by the Admin only. */
describe('AI label report (e2e)', () => {
  let app: INestApplication<App>;
  let manager: Actor;
  let creator: Actor;
  let admin: Actor;
  let project: ProjectDetail;

  beforeAll(async () => {
    app = await bootApp();
    [manager, creator, admin] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
      signIn(app, 'admin@aicinema.com'),
    ]);
    project = await projectInProduction(manager, 1);
  }, 120000);

  afterAll(() => app.close());

  it('records labelling, compliance, release and take-down, and reports them to the Admin', async () => {
    const episodeId = episodesOf(project)[0].id;
    await readyEpisode(manager, creator, episodeId, 10);
    await manager.patch(`/projects/${project.id}`, { synopsis: 'Phim do AI dựng về một làng chài miền Trung.' });
    // The release answers with every publication of the episode, newest first.
    const [live] = await release<{ id: string }[]>(manager, `/episodes/${episodeId}/publications`);
    const path = `/admin/compliance/ai-labels?movieId=${project.id}`;

    let report = await admin.get<Report>(path);
    expect(report.events.map((e) => e.action)).toEqual(['AI_LABEL_APPLIED', 'COMPLIANCE_PASSED', 'AI_LABEL_PUBLISHED']);
    expect(report.events[0]).toMatchObject({
      episodeNumber: 1,
      labelText: 'Phim được tạo bằng trí tuệ nhân tạo (AI)',
      policyVersion: expect.any(String),
      legalBasis: expect.stringContaining('Điều 44 Luật số 134/2025/QH15'),
    });
    expect(report.summary).toMatchObject({ labelsApplied: 1, labelsPublished: 1, publishedWithValidLabel: 1 });
    expect(report.publishedWithoutValidLabel).toEqual([]);

    await unpublish(
      manager,
      `/publications/${live.id}/unpublish`,
      {
        reason: 'MANUAL',
        note: 'Gỡ hẳn tập này.',
        mode: 'REMOVAL',
      },
      200,
    );
    report = await admin.get<Report>(path);
    expect(report.summary.labelsWithdrawn).toBe(1);

    const csv = await admin.download(`/admin/compliance/ai-labels.csv?movieId=${project.id}`);
    expect(csv.type).toContain('text/csv');
    const text = csv.body.toString('utf8');
    expect(text.startsWith('\uFEFFThời điểm (giờ Việt Nam)')).toBe(true);
    expect(text).toContain('Nhãn AI ngừng hiển thị (gỡ tập)');
  });

  it('keeps the report away from the Content Manager, who cannot be granted it either', async () => {
    await manager.get('/admin/compliance/ai-labels', 403);
    const roles = await admin.get<{ role: string; permissions: string[] }[]>('/roles');
    const cm = roles.find((r) => r.role === 'CONTENT_MANAGER')!;
    await admin.put(
      '/roles/CONTENT_MANAGER/permissions',
      { permissions: [...cm.permissions, 'compliance:report.read'] },
      400,
    );
  });
});
