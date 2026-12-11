import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { clamp01, cosineSimilarity, mmrReorder, SemanticRecallService } from './semantic-recall.service';

describe('cosineSimilarity / clamp01', () => {
  it('computes cosine and clamps it into a 0..1 semantic score', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(clamp01(-0.2)).toBe(0);
    expect(clamp01(1.2)).toBe(1);
  });
});

describe('mmrReorder', () => {
  const items = [
    { id: 'a', relevance: 0.9, vector: [1, 0] },
    { id: 'b', relevance: 0.85, vector: [1, 0] },
    { id: 'c', relevance: 0.8, vector: [0, 1] },
  ];
  const relevance = (item: (typeof items)[number]) => item.relevance;
  const similarity = (x: (typeof items)[number], y: (typeof items)[number]) =>
    clamp01(cosineSimilarity(x.vector, y.vector));

  it('demotes a near-duplicate of the top pick below a diverse runner-up', () => {
    expect(mmrReorder(items, relevance, similarity, 0.75).map((i) => i.id)).toEqual(['a', 'c', 'b']);
  });

  it('keeps the input order when lambda disables diversity', () => {
    expect(mmrReorder(items, relevance, similarity, 1).map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('applies the soft per-group cap only while an alternative remains', () => {
    const grouped = [
      { id: 'a', relevance: 0.9, group: 'Drama' },
      { id: 'b', relevance: 0.85, group: 'Drama' },
      { id: 'c', relevance: 0.8, group: 'Drama' },
      { id: 'd', relevance: 0.7, group: 'Comedy' },
    ];
    const cap = (item: (typeof grouped)[number], selected: (typeof grouped)[number][]) =>
      selected.length >= 3 || selected.filter((s) => s.group === item.group).length < 2;
    const ordered = mmrReorder(
      grouped,
      (i) => i.relevance,
      () => 0,
      0.75,
      cap,
    );
    expect(ordered.map((i) => i.id)).toEqual(['a', 'b', 'd', 'c']);
  });
});

function buildRecall() {
  const prisma = { $queryRaw: jest.fn() };
  const config = {
    support: { aiEmbeddingModel: 'embed-model', aiEmbeddingDimensions: 2 },
    recommendationAi: { recallTopK: 2 },
  } as unknown as AppConfig;
  return { prisma, service: new SemanticRecallService(prisma as unknown as PrismaService, config) };
}

describe('SemanticRecallService', () => {
  it('recallForTaste clamps scores into 0..1 and maps them by movie', async () => {
    const { prisma, service } = buildRecall();
    prisma.$queryRaw.mockResolvedValue([
      { movieId: 'a', semanticScore: 0.9 },
      { movieId: 'b', semanticScore: -0.1 },
    ]);

    const scores = await service.recallForTaste([1, 0], true);

    expect(scores.get('a')).toBeCloseTo(0.9);
    expect(scores.get('b')).toBe(0);
  });

  it('vectorsOf parses stored vectors and drops wrong-dimension rows', async () => {
    const { prisma, service } = buildRecall();
    prisma.$queryRaw.mockResolvedValue([
      { movieId: 'a', embedding: '[1,0]' },
      { movieId: 'b', embedding: '[1,2,3]' },
    ]);

    const vectors = await service.vectorsOf(['a', 'b']);

    expect(vectors.get('a')).toEqual([1, 0]);
    expect(vectors.has('b')).toBe(false);
  });
});
