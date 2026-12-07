import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { GenreService } from './genre.service';

const tx = {
  genre: { findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
  movieGenre: { count: jest.fn(), findMany: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
  userGenrePreference: { findMany: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
};
const prisma = { ...tx, $transaction: jest.fn((work: (db: typeof tx) => Promise<unknown>) => work(tx)) };
const auditLog = { record: jest.fn() };
const service = new GenreService(prisma as unknown as PrismaService, auditLog as unknown as AuditLogService);
const active = (id: string) => ({ id, name: id, description: null, archivedAt: null });
const audited = (action: string, entityId: string, payload?: object) =>
  expect(auditLog.record).toHaveBeenCalledWith(
    { action, entityType: 'Genre', entityId, projectId: null, actorId: 'admin', payload: payload ?? expect.anything() },
    tx,
  );

beforeEach(() => jest.clearAllMocks());

describe('GenreService.create', () => {
  it('adds a genre the list does not have and logs it', async () => {
    tx.genre.findFirst.mockResolvedValue(null);
    tx.genre.create.mockResolvedValue({ id: 'new', name: 'Hậu tận thế' });

    await expect(service.create('admin', { name: 'Hậu tận thế' })).resolves.toEqual({ id: 'new', name: 'Hậu tận thế' });
    expect(tx.genre.findFirst).toHaveBeenCalledWith({
      where: { name: { equals: 'Hậu tận thế', mode: 'insensitive' } },
    });
    audited('GENRE_CREATED', 'new', { name: 'Hậu tận thế' });
  });

  it('returns the existing genre instead of a duplicate differing only in case, without logging', async () => {
    tx.genre.findFirst.mockResolvedValue({ id: 'kinh-di', name: 'Kinh dị', archivedAt: null });

    await expect(service.create('admin', { name: 'KINH DỊ' })).resolves.toMatchObject({ id: 'kinh-di' });
    expect(tx.genre.create).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('refuses the name of an archived genre', async () => {
    tx.genre.findFirst.mockResolvedValue({ id: 'cu', name: 'Cũ', archivedAt: new Date() });

    await expect(service.create('admin', { name: 'cũ' })).rejects.toMatchObject({
      status: 409,
      response: { details: { reason: 'GENRE_ARCHIVED' } },
    });
    expect(tx.genre.create).not.toHaveBeenCalled();
  });
});

describe('GenreService.update', () => {
  it('renames the genre, clears an empty description and logs both values', async () => {
    tx.genre.findUnique.mockResolvedValue({ id: 'g1', name: 'Tâm lí', description: 'cũ', archivedAt: null });
    tx.genre.findFirst.mockResolvedValue(null);
    tx.genre.update.mockResolvedValue({ id: 'g1', name: 'Tâm lý', description: null });

    await service.update('admin', 'g1', { name: 'Tâm lý', description: '' });

    expect(tx.genre.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { name: 'Tâm lý', description: null } });
    audited('GENRE_UPDATED', 'g1', {
      from: { name: 'Tâm lí', description: 'cũ' },
      to: { name: 'Tâm lý', description: null },
    });
  });

  it('keeps the same name in another case, but refuses a name another genre has', async () => {
    tx.genre.findUnique.mockResolvedValue(active('g1'));
    tx.genre.update.mockResolvedValue(active('g1'));
    tx.genre.findFirst.mockResolvedValue({ id: 'g1', name: 'g1' });
    await expect(service.update('admin', 'g1', { name: 'G1' })).resolves.toBeDefined();

    tx.genre.findFirst.mockResolvedValue({ id: 'g2', name: 'Hành động' });
    await expect(service.update('admin', 'g1', { name: 'hành động' })).rejects.toMatchObject({
      status: 409,
      response: { details: { reason: 'GENRE_NAME_TAKEN' } },
    });
  });
});

describe('GenreService archive / restore / merge / remove', () => {
  it('archives and restores a genre without touching the films that carry it, logging each step', async () => {
    tx.genre.findUnique.mockResolvedValue(active('g1'));
    tx.movieGenre.count.mockResolvedValue(4);

    await service.archive('admin', 'g1');
    expect(tx.genre.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { archivedAt: expect.any(Date) } });
    audited('GENRE_ARCHIVED', 'g1', { name: 'g1', movieCount: 4 });

    await service.restore('admin', 'g1');
    expect(tx.genre.update).toHaveBeenLastCalledWith({ where: { id: 'g1' }, data: { archivedAt: null } });
    audited('GENRE_RESTORED', 'g1', { name: 'g1' });
    expect(tx.movieGenre.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses to delete a genre films still carry, with the film count', async () => {
    tx.genre.findUnique.mockResolvedValue(active('g1'));
    tx.movieGenre.count.mockResolvedValue(3);

    await expect(service.remove('admin', 'g1')).rejects.toMatchObject({
      status: 409,
      response: { details: { reason: 'GENRE_IN_USE', movieCount: 3 } },
    });
    expect(tx.movieGenre.deleteMany).not.toHaveBeenCalled();
    expect(tx.genre.delete).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('deletes a genre no film carries and logs it', async () => {
    tx.genre.findUnique.mockResolvedValue(active('g1'));
    tx.movieGenre.count.mockResolvedValue(0);

    await service.remove('admin', 'g1');
    expect(tx.genre.delete).toHaveBeenCalledWith({ where: { id: 'g1' } });
    audited('GENRE_DELETED', 'g1', { name: 'g1' });
  });

  it('answers 404 for a genre that is not there', async () => {
    tx.genre.findUnique.mockResolvedValue(null);
    await expect(service.remove('admin', 'nope')).rejects.toMatchObject({ status: 404 });
    expect(tx.genre.delete).not.toHaveBeenCalled();
  });

  it('merges the films and preferences into the target, keeping the higher score, then deletes the source', async () => {
    tx.genre.findUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(active(where.id)));
    tx.movieGenre.findMany.mockResolvedValue([{ movieId: 'm1' }, { movieId: 'm2' }]);
    tx.userGenrePreference.findMany.mockResolvedValue([{ userId: 'u1', genreId: 'src', preferenceScore: 0.8 }]);

    await service.merge('admin', 'src', 'dst');

    expect(tx.movieGenre.createMany).toHaveBeenCalledWith({
      data: [
        { movieId: 'm1', genreId: 'dst' },
        { movieId: 'm2', genreId: 'dst' },
      ],
      skipDuplicates: true,
    });
    expect(tx.movieGenre.deleteMany).toHaveBeenCalledWith({ where: { genreId: 'src' } });
    expect(tx.userGenrePreference.upsert).toHaveBeenCalledWith({
      where: { userId_genreId: { userId: 'u1', genreId: 'dst' } },
      create: { userId: 'u1', genreId: 'dst', preferenceScore: 0.8 },
      update: {},
    });
    expect(tx.userGenrePreference.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', genreId: 'dst', preferenceScore: { lt: 0.8 } },
      data: { preferenceScore: 0.8 },
    });
    expect(tx.genre.delete).toHaveBeenCalledWith({ where: { id: 'src' } });
    audited('GENRE_MERGED', 'dst', { from: { id: 'src', name: 'src' }, into: 'dst', movieCount: 2, memberCount: 1 });
  });

  it('refuses to merge a genre into itself or into an archived genre', async () => {
    await expect(service.merge('admin', 'g1', 'g1')).rejects.toMatchObject({ status: 400 });
    tx.genre.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(where.id === 'dst' ? { ...active('dst'), name: 'Cũ', archivedAt: new Date() } : active(where.id)),
    );
    await expect(service.merge('admin', 'src', 'dst')).rejects.toMatchObject({ status: 409 });
    expect(tx.genre.delete).not.toHaveBeenCalled();
  });
});
