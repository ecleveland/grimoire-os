import { Test, TestingModule } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { SrdService } from './srd.service';
import { ContentAccessService } from './content-access.service';
import { PrismaService } from '../prisma/prisma.service';
import { MockPrismaService, prismaMockProvider } from '../test/prisma-mock.factory';

// Every public /srd read is pinned to the global catalog — SRD + admin-published
// shared content — so owner-scoped homebrew never leaks (VEG-311).
const GLOBAL_WHERE = { contentSource: { in: ['srd', 'shared'] } };

describe('SrdService', () => {
  let service: SrdService;
  let prisma: MockPrismaService;
  let cache: { clear: jest.Mock };

  beforeEach(async () => {
    cache = { clear: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SrdService,
        ContentAccessService,
        prismaMockProvider(),
        { provide: CACHE_MANAGER, useValue: cache },
      ],
    }).compile();

    service = module.get<SrdService>(SrdService);
    prisma = module.get<MockPrismaService>(PrismaService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ── Spells ──────────────────────────────────────────

  describe('searchSpells', () => {
    type SqlFragment = { sql: string; values: unknown[] };

    function captureSql() {
      const calls = prisma.$queryRaw.mock.calls;
      return {
        dataQuery: calls[0]?.[0] as SqlFragment | undefined,
        countQuery: calls[1]?.[0] as SqlFragment | undefined,
      };
    }

    it('passes empty where when no filters provided', async () => {
      prisma.spell.findMany.mockResolvedValue([]);
      prisma.spell.count.mockResolvedValue(0);

      const result = await service.searchSpells({});

      expect(prisma.spell.findMany).toHaveBeenCalledWith({
        where: { ...GLOBAL_WHERE },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
      expect(result).toEqual({ data: [], total: 0, page: 1, lastPage: 1 });
    });

    it('uses pg_trgm similarity via $queryRaw when query is ≥2 chars', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchSpells({ q: 'fire' });

      expect(prisma.spell.findMany).not.toHaveBeenCalled();
      const { dataQuery, countQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"spells"');
      expect(dataQuery?.sql).toContain('"contentSource"');
      expect(countQuery?.sql).toContain('"contentSource"');
      expect(dataQuery?.values).toContain('srd');
      expect(dataQuery?.values).toContain('shared');
      expect(dataQuery?.sql).toContain('similarity');
      expect(dataQuery?.sql).toContain('ILIKE');
      expect(dataQuery?.sql).toContain('ORDER BY');
      expect(dataQuery?.sql).toContain('LIMIT');
      expect(dataQuery?.sql).toContain('OFFSET');
      expect(dataQuery?.values).toContain('fire');
      expect(dataQuery?.values).toContain('%fire%');
      expect(countQuery?.sql).toContain('COUNT');
      expect(countQuery?.sql).toContain('"spells"');
    });

    // The two arguments are not the same kind of thing: the ILIKE one is a
    // pattern, the similarity one is text. Escaping both would change the
    // trigram score; escaping neither is VEG-529.
    it('escapes LIKE metacharacters in the ILIKE pattern but not in the similarity text [VEG-529]', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchSpells({ q: '50%' });

      const { dataQuery } = captureSql();
      expect(dataQuery?.values).toContain('%50\\%%');
      expect(dataQuery?.values).toContain('50%');
      expect(dataQuery?.values).not.toContain('%50%%');
    });

    it('keeps exact substring matches scored highest (ILIKE branch beats similarity)', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchSpells({ q: 'Fireball' });

      const { dataQuery } = captureSql();
      // ILIKE substring branch must precede similarity branch in the score CASE.
      const ilikeIdx = dataQuery?.sql.indexOf('ILIKE') ?? -1;
      const simIdx = dataQuery?.sql.indexOf('similarity') ?? -1;
      expect(ilikeIdx).toBeGreaterThanOrEqual(0);
      expect(simIdx).toBeGreaterThanOrEqual(0);
      expect(ilikeIdx).toBeLessThan(simIdx);
    });

    it('falls back to legacy findMany substring path for single-char queries', async () => {
      prisma.spell.findMany.mockResolvedValue([]);
      prisma.spell.count.mockResolvedValue(0);

      await service.searchSpells({ q: 'a' });

      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.spell.findMany).toHaveBeenCalledWith({
        where: {
          AND: [
            { ...GLOBAL_WHERE },
            {
              OR: [
                { name: { contains: 'a', mode: 'insensitive' } },
                { description: { contains: 'a', mode: 'insensitive' } },
              ],
            },
          ],
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('applies class/level/school filters alongside fuzzy search SQL', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchSpells({ q: 'fire', class: 'Wizard', level: 3, school: 'Evocation' });

      const { dataQuery } = captureSql();
      expect(dataQuery?.sql).toMatch(/ANY\s*\(\s*"classes"\s*\)/);
      expect(dataQuery?.sql).toContain('"level"');
      expect(dataQuery?.sql).toContain('"school"');
      expect(dataQuery?.values).toContain('Wizard');
      expect(dataQuery?.values).toContain(3);
      expect(dataQuery?.values).toContain('Evocation');
    });

    it('paginates fuzzy results via SQL LIMIT/OFFSET and returns total from count query', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 42 }]);

      const result = await service.searchSpells({ q: 'fire', page: 3, limit: 10 });

      const { dataQuery } = captureSql();
      expect(dataQuery?.values).toContain(10);
      expect(dataQuery?.values).toContain(20);
      expect(result.total).toBe(42);
      expect(result.page).toBe(3);
      expect(result.lastPage).toBe(Math.ceil(42 / 10));
    });

    it('adds classes has filter when classFilter provided', async () => {
      prisma.spell.findMany.mockResolvedValue([]);
      prisma.spell.count.mockResolvedValue(0);

      await service.searchSpells({ class: 'Wizard' });

      expect(prisma.spell.findMany).toHaveBeenCalledWith({
        where: {
          ...GLOBAL_WHERE,
          classes: { has: 'Wizard' },
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    describe('maxLevel (VEG-707)', () => {
      const whereOf = () =>
        (prisma.spell.findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;

      beforeEach(() => {
        prisma.spell.findMany.mockResolvedValue([]);
        prisma.spell.count.mockResolvedValue(0);
      });

      it('bounds the level from above when maxLevel is sent alone', async () => {
        await service.searchSpells({ maxLevel: 3 });

        expect(whereOf()).toEqual({ ...GLOBAL_WHERE, level: { lte: 3 } });
        expect(prisma.spell.count).toHaveBeenCalledWith({
          where: { ...GLOBAL_WHERE, level: { lte: 3 } },
        });
      });

      it('combines maxLevel with the class filter', async () => {
        await service.searchSpells({ class: 'Wizard', maxLevel: 1 });

        expect(whereOf()).toEqual({
          ...GLOBAL_WHERE,
          classes: { has: 'Wizard' },
          level: { lte: 1 },
        });
      });

      it('applies both level and maxLevel when both are sent', async () => {
        await service.searchSpells({ level: 2, maxLevel: 3 });

        expect(whereOf()).toEqual({ ...GLOBAL_WHERE, level: { equals: 2, lte: 3 } });
      });

      it('applies maxLevel 0 instead of dropping it as falsy', async () => {
        await service.searchSpells({ maxLevel: 0 });

        expect(whereOf()).toEqual({ ...GLOBAL_WHERE, level: { lte: 0 } });
      });

      it('leaves level as a bare equality when maxLevel is absent', async () => {
        await service.searchSpells({ level: 2 });

        expect(whereOf()).toEqual({ ...GLOBAL_WHERE, level: 2 });
      });

      it('carries maxLevel into both fuzzy queries', async () => {
        prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

        await service.searchSpells({ q: 'fire', class: 'Wizard', maxLevel: 3 });

        const { dataQuery, countQuery } = captureSql();
        expect(dataQuery?.sql).toMatch(/"level"\s*<=/);
        expect(countQuery?.sql).toMatch(/"level"\s*<=/);
        expect(dataQuery?.values).toContain(3);
        expect(countQuery?.values).toContain(3);
        expect(countQuery?.values).toContain('Wizard');
      });

      // The data query's values already hold a 0 from OFFSET 0, so this reads
      // the count query, which has no LIMIT or OFFSET.
      it('carries maxLevel 0 into the fuzzy count query', async () => {
        prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

        await service.searchSpells({ q: 'fire', maxLevel: 0 });

        const { countQuery } = captureSql();
        expect(countQuery?.sql).toMatch(/"level"\s*<=/);
        expect(countQuery?.values).toContain(0);
      });
    });

    it('adds school filter when school provided', async () => {
      prisma.spell.findMany.mockResolvedValue([]);
      prisma.spell.count.mockResolvedValue(0);

      await service.searchSpells({ school: 'Evocation' });

      expect(prisma.spell.findMany).toHaveBeenCalledWith({
        where: {
          ...GLOBAL_WHERE,
          school: 'Evocation',
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    // ── Owner-aware reads (VEG-294): authenticated callers also see their own homebrew ──

    it('widens the where to the caller’s own homebrew when a userId is passed', async () => {
      prisma.spell.findMany.mockResolvedValue([]);
      prisma.spell.count.mockResolvedValue(0);

      await service.searchSpells({}, 'u1');

      expect(prisma.spell.findMany).toHaveBeenCalledWith({
        where: { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('keeps visibility and substring search independent for authed single-char queries', async () => {
      prisma.spell.findMany.mockResolvedValue([]);
      prisma.spell.count.mockResolvedValue(0);

      await service.searchSpells({ q: 'a' }, 'u1');

      expect(prisma.spell.findMany).toHaveBeenCalledWith({
        where: {
          AND: [
            { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
            {
              OR: [
                { name: { contains: 'a', mode: 'insensitive' } },
                { description: { contains: 'a', mode: 'insensitive' } },
              ],
            },
          ],
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('includes the caller’s homebrew in the fuzzy SQL path', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchSpells({ q: 'fire' }, 'u1');

      const { dataQuery, countQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"createdById" =');
      expect(dataQuery?.values).toContain('u1');
      expect(countQuery?.sql).toContain('"createdById" =');
      expect(countQuery?.values).toContain('u1');
    });

    it('keeps the fuzzy SQL pinned to the global catalog for anonymous callers', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchSpells({ q: 'fire' });

      const { dataQuery } = captureSql();
      expect(dataQuery?.sql).not.toContain('"createdById"');
    });
  });

  // ── Monsters ────────────────────────────────────────

  describe('searchMonsters', () => {
    type SqlFragment = { sql: string; values: unknown[] };

    function captureSql() {
      const calls = prisma.$queryRaw.mock.calls;
      return {
        dataQuery: calls[0]?.[0] as SqlFragment | undefined,
        countQuery: calls[1]?.[0] as SqlFragment | undefined,
      };
    }

    it('uses pg_trgm similarity via $queryRaw when query is ≥2 chars', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchMonsters({ q: 'drg' });

      expect(prisma.monster.findMany).not.toHaveBeenCalled();
      const { dataQuery, countQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"monsters"');
      expect(dataQuery?.sql).toContain('"contentSource"');
      expect(dataQuery?.values).toContain('srd');
      expect(dataQuery?.values).toContain('shared');
      expect(dataQuery?.sql).toContain('similarity');
      expect(dataQuery?.values).toContain('drg');
      expect(dataQuery?.values).toContain('%drg%');
      expect(countQuery?.sql).toContain('"monsters"');
    });

    it('falls back to legacy findMany substring path for single-char queries', async () => {
      prisma.monster.findMany.mockResolvedValue([]);
      prisma.monster.count.mockResolvedValue(0);

      await service.searchMonsters({ q: 'a' });

      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.monster.findMany).toHaveBeenCalledWith({
        where: {
          AND: [
            { ...GLOBAL_WHERE },
            {
              OR: [
                { name: { contains: 'a', mode: 'insensitive' } },
                { description: { contains: 'a', mode: 'insensitive' } },
              ],
            },
          ],
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    // ── Owner-aware reads (VEG-293): authenticated callers also see their own homebrew ──

    it('widens the where to the caller’s own homebrew when a userId is passed', async () => {
      prisma.monster.findMany.mockResolvedValue([]);
      prisma.monster.count.mockResolvedValue(0);

      await service.searchMonsters({}, 'u1');

      expect(prisma.monster.findMany).toHaveBeenCalledWith({
        where: { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('keeps visibility and substring search independent for authed single-char queries', async () => {
      prisma.monster.findMany.mockResolvedValue([]);
      prisma.monster.count.mockResolvedValue(0);

      await service.searchMonsters({ q: 'a' }, 'u1');

      expect(prisma.monster.findMany).toHaveBeenCalledWith({
        where: {
          AND: [
            { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
            {
              OR: [
                { name: { contains: 'a', mode: 'insensitive' } },
                { description: { contains: 'a', mode: 'insensitive' } },
              ],
            },
          ],
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('includes the caller’s homebrew in the fuzzy SQL path', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchMonsters({ q: 'drg' }, 'u1');

      const { dataQuery, countQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"createdById" =');
      expect(dataQuery?.values).toContain('u1');
      expect(countQuery?.sql).toContain('"createdById" =');
      expect(countQuery?.values).toContain('u1');
    });

    it('keeps the fuzzy SQL pinned to the global catalog for anonymous callers', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchMonsters({ q: 'drg' });

      const { dataQuery } = captureSql();
      expect(dataQuery?.sql).not.toContain('"createdById"');
    });

    it('applies type/size/cr filters alongside fuzzy search SQL', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchMonsters({ q: 'drg', type: 'Dragon', size: 'Large', cr: '5' });

      const { dataQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"type"');
      expect(dataQuery?.sql).toContain('"size"');
      expect(dataQuery?.sql).toContain('"challengeRating"');
      expect(dataQuery?.values).toContain('Dragon');
      expect(dataQuery?.values).toContain('Large');
      expect(dataQuery?.values).toContain(5);
    });

    it('applies minCr/maxCr range alongside fuzzy SQL', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchMonsters({ q: 'drg', minCr: '5', maxCr: '10' });

      const { dataQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"challengeRating" >=');
      expect(dataQuery?.sql).toContain('"challengeRating" <=');
      expect(dataQuery?.values).toContain(5);
      expect(dataQuery?.values).toContain(10);
    });

    it('applies parseFloat on cr filter', async () => {
      prisma.monster.findMany.mockResolvedValue([]);
      prisma.monster.count.mockResolvedValue(0);

      await service.searchMonsters({ cr: '0.25' });

      expect(prisma.monster.findMany).toHaveBeenCalledWith({
        where: {
          ...GLOBAL_WHERE,
          challengeRating: 0.25,
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('adds size filter when provided', async () => {
      prisma.monster.findMany.mockResolvedValue([]);
      prisma.monster.count.mockResolvedValue(0);

      await service.searchMonsters({ size: 'Large' });

      expect(prisma.monster.findMany).toHaveBeenCalledWith({
        where: {
          ...GLOBAL_WHERE,
          size: 'Large',
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('adds minCr and maxCr range filter', async () => {
      prisma.monster.findMany.mockResolvedValue([]);
      prisma.monster.count.mockResolvedValue(0);

      await service.searchMonsters({ minCr: '5', maxCr: '10' });

      expect(prisma.monster.findMany).toHaveBeenCalledWith({
        where: {
          ...GLOBAL_WHERE,
          challengeRating: { gte: 5, lte: 10 },
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });
  });

  // ── Items ───────────────────────────────────────────

  describe('searchItems', () => {
    type SqlFragment = { sql: string; values: unknown[] };

    function captureSql() {
      const calls = prisma.$queryRaw.mock.calls;
      return {
        dataQuery: calls[0]?.[0] as SqlFragment | undefined,
        countQuery: calls[1]?.[0] as SqlFragment | undefined,
      };
    }

    it('uses pg_trgm similarity via $queryRaw when query is ≥2 chars', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchItems({ q: 'ptn' });

      expect(prisma.item.findMany).not.toHaveBeenCalled();
      const { dataQuery, countQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"items"');
      expect(dataQuery?.sql).toContain('"contentSource"');
      expect(dataQuery?.values).toContain('srd');
      expect(dataQuery?.values).toContain('shared');
      expect(dataQuery?.sql).toContain('similarity');
      expect(dataQuery?.values).toContain('ptn');
      expect(dataQuery?.values).toContain('%ptn%');
      expect(countQuery?.sql).toContain('"items"');
    });

    it('falls back to legacy findMany substring path for single-char queries', async () => {
      prisma.item.findMany.mockResolvedValue([]);
      prisma.item.count.mockResolvedValue(0);

      await service.searchItems({ q: 'a' });

      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(prisma.item.findMany).toHaveBeenCalledWith({
        where: {
          AND: [
            { ...GLOBAL_WHERE },
            {
              OR: [
                { name: { contains: 'a', mode: 'insensitive' } },
                { description: { contains: 'a', mode: 'insensitive' } },
              ],
            },
          ],
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('tier=global narrows an authenticated substring read to the global catalog', async () => {
      prisma.item.findMany.mockResolvedValue([]);
      prisma.item.count.mockResolvedValue(0);

      await service.searchItems({ q: 'a', tier: 'global' }, 'u1');

      const arg = prisma.item.findMany.mock.calls[0][0];
      expect(arg.where.AND[0]).toEqual({ ...GLOBAL_WHERE });
    });

    it('tier=global narrows an authenticated fuzzy read to the global catalog', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchItems({ q: 'ptn', tier: 'global' }, 'u1');

      const { dataQuery } = captureSql();
      expect(dataQuery?.values).toContain('srd');
      expect(dataQuery?.values).not.toContain('u1');
    });

    // ── Owner-aware reads (VEG-296): authenticated callers also see their own homebrew ──

    it('widens the where to the caller’s own homebrew when a userId is passed', async () => {
      prisma.item.findMany.mockResolvedValue([]);
      prisma.item.count.mockResolvedValue(0);

      await service.searchItems({}, 'u1');

      expect(prisma.item.findMany).toHaveBeenCalledWith({
        where: { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('keeps visibility and substring search independent for authed single-char queries', async () => {
      prisma.item.findMany.mockResolvedValue([]);
      prisma.item.count.mockResolvedValue(0);

      await service.searchItems({ q: 'a' }, 'u1');

      expect(prisma.item.findMany).toHaveBeenCalledWith({
        where: {
          AND: [
            { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
            {
              OR: [
                { name: { contains: 'a', mode: 'insensitive' } },
                { description: { contains: 'a', mode: 'insensitive' } },
              ],
            },
          ],
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('includes the caller’s homebrew in the fuzzy SQL path', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchItems({ q: 'ptn' }, 'u1');

      const { dataQuery, countQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"createdById" =');
      expect(dataQuery?.values).toContain('u1');
      expect(countQuery?.sql).toContain('"createdById" =');
      expect(countQuery?.values).toContain('u1');
    });

    it('keeps the fuzzy SQL pinned to the global catalog for anonymous callers', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchItems({ q: 'ptn' });

      const { dataQuery } = captureSql();
      expect(dataQuery?.sql).not.toContain('"createdById"');
    });

    it('applies category/rarity/isMagic filters alongside fuzzy SQL', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

      await service.searchItems({ q: 'ptn', category: 'Potion', rarity: 'Rare', isMagic: 'true' });

      const { dataQuery } = captureSql();
      expect(dataQuery?.sql).toContain('"category"');
      expect(dataQuery?.sql).toContain('"rarity"');
      expect(dataQuery?.sql).toContain('"isMagic"');
      expect(dataQuery?.values).toContain('Potion');
      expect(dataQuery?.values).toContain('Rare');
      expect(dataQuery?.values).toContain(true);
    });

    it('adds category filter when provided', async () => {
      prisma.item.findMany.mockResolvedValue([]);
      prisma.item.count.mockResolvedValue(0);

      await service.searchItems({ category: 'Potion' });

      expect(prisma.item.findMany).toHaveBeenCalledWith({
        where: {
          ...GLOBAL_WHERE,
          category: 'Potion',
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('adds rarity filter when provided', async () => {
      prisma.item.findMany.mockResolvedValue([]);
      prisma.item.count.mockResolvedValue(0);

      await service.searchItems({ rarity: 'Rare' });

      expect(prisma.item.findMany).toHaveBeenCalledWith({
        where: {
          ...GLOBAL_WHERE,
          rarity: 'Rare',
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });

    it('adds isMagic filter when provided', async () => {
      prisma.item.findMany.mockResolvedValue([]);
      prisma.item.count.mockResolvedValue(0);

      await service.searchItems({ isMagic: 'true' });

      expect(prisma.item.findMany).toHaveBeenCalledWith({
        where: {
          ...GLOBAL_WHERE,
          isMagic: true,
        },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
    });
  });

  // ── Classes ─────────────────────────────────────────

  describe('findAllClasses', () => {
    it('returns all classes ordered by name with features included', async () => {
      const classes = [{ id: '1', name: 'Fighter', features: [] }];
      prisma.srdClass.findMany.mockResolvedValue(classes);

      const result = await service.findAllClasses();

      expect(prisma.srdClass.findMany).toHaveBeenCalledWith({
        where: { contentSource: { in: ['srd', 'shared'] } },
        orderBy: [{ name: 'asc' }, { contentSource: 'asc' }, { id: 'asc' }],
        include: { features: { orderBy: [{ level: 'asc' }, { name: 'asc' }] } },
      });
      expect(result).toEqual(classes);
    });

    // VEG-524. Sorting on name alone leaves two same-named rows tied, and
    // Postgres is free to return a tie in whatever order the plan produces — so
    // a client resolving by name could get a different row between two loads of
    // the same character. The tiebreak does not make the name unambiguous (only
    // the stored classId does that); it makes the ambiguity *stable*, which is
    // what stops a bug reproducing only intermittently.
    it('breaks a duplicate-name tie deterministically (VEG-524)', async () => {
      prisma.srdClass.findMany.mockResolvedValue([]);

      await service.findAllClasses('user-1');

      const [args] = prisma.srdClass.findMany.mock.calls[0];
      expect(Array.isArray(args.orderBy)).toBe(true);
      // Name first so the catalog still reads alphabetically; the remaining keys
      // only ever apply within a tie. `id` is the terminal key: it is unique, so
      // no tie can survive it.
      expect(args.orderBy[0]).toEqual({ name: 'asc' });
      expect(args.orderBy[args.orderBy.length - 1]).toEqual({ id: 'asc' });
    });
  });

  // ── Class/subclass tiering (VEG-505) ──────────────────────────────────
  //
  // Nothing can create a homebrew class until VEG-506, so these assert the
  // where-fragment rather than data: with zero homebrew rows the scoped query
  // is behaviourally identical to the unscoped one, and the fragment is the
  // only thing that will still be true when VEG-506 lands.
  describe('class/subclass visibility scoping (VEG-505)', () => {
    const GLOBAL = { contentSource: { in: ['srd', 'shared'] } };

    it('findAllClasses shows an anonymous caller the global catalog only', async () => {
      prisma.srdClass.findMany.mockResolvedValue([]);

      await service.findAllClasses();

      expect(prisma.srdClass.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: GLOBAL })
      );
    });

    it('findAllClasses adds the caller’s own homebrew, and nobody else’s', async () => {
      prisma.srdClass.findMany.mockResolvedValue([]);

      await service.findAllClasses('user-1');

      const [args] = prisma.srdClass.findMany.mock.calls[0];
      expect(args.where).toEqual({ OR: [GLOBAL, { createdById: 'user-1' }] });
    });

    it('findClass scopes by id AND visibility, so a stranger’s homebrew 404s', async () => {
      prisma.srdClass.findFirst.mockResolvedValue(null);

      await service.findClass('cls-1', 'user-1');

      expect(prisma.srdClass.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cls-1', OR: [GLOBAL, { createdById: 'user-1' }] },
        })
      );
    });

    // The nested include is a separate read path from the row itself. Scoping
    // the class but not its subclasses would hand every user's homebrew
    // subclass of an SRD class to everyone the moment VEG-509 allows one, which
    // is that ticket's *common* case, not an edge.
    it('findClass scopes the subclasses it includes, not just the class row', async () => {
      prisma.srdClass.findFirst.mockResolvedValue(null);

      await service.findClass('cls-1', 'user-1');

      const [args] = prisma.srdClass.findFirst.mock.calls[0];
      expect(args.include.subclasses.where).toEqual({
        OR: [GLOBAL, { createdById: 'user-1' }],
      });
    });

    it('searchSubclasses requires the subclass AND its parent class to be visible', async () => {
      prisma.subclass.findMany.mockResolvedValue([]);

      await service.searchSubclasses(undefined, 'user-1');

      const [args] = prisma.subclass.findMany.mock.calls[0];
      expect(args.where).toEqual({
        OR: [GLOBAL, { createdById: 'user-1' }],
        srdClass: { is: { OR: [GLOBAL, { createdById: 'user-1' }] } },
      });
    });

    it('searchSubclasses keeps the classId filter alongside the scoping', async () => {
      prisma.subclass.findMany.mockResolvedValue([]);

      await service.searchSubclasses('class-1', 'user-1');

      const [args] = prisma.subclass.findMany.mock.calls[0];
      expect(args.where.classId).toBe('class-1');
      expect(args.where.srdClass).toBeDefined();
    });

    it('findSubclass scopes by id, visibility, and parent visibility', async () => {
      prisma.subclass.findFirst.mockResolvedValue(null);

      await service.findSubclass('sub-1', 'user-1');

      expect(prisma.subclass.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'sub-1',
            OR: [GLOBAL, { createdById: 'user-1' }],
            srdClass: { is: { OR: [GLOBAL, { createdById: 'user-1' }] } },
          },
        })
      );
    });
  });

  // ── Feature-table visibility (VEG-507) ───────────────
  //
  // ClassFeature, SubclassFeature and BackgroundFeature carry no contentSource
  // of their own; their tier is their parent's. Every query against them has to
  // join back to a visibility-scoped parent or a homebrew class's features leak
  // into everyone else's search results — VEG-335 in a new place. There are two
  // encodings of the one rule (a Prisma relation filter, and an EXISTS subquery
  // in the unified search's raw SQL), so both are pinned here.
  describe('feature-table visibility scoping (VEG-507)', () => {
    const GLOBAL = { contentSource: { in: ['srd', 'shared'] } };
    const visible = (userId?: string) =>
      userId ? { OR: [GLOBAL, { createdById: userId }] } : GLOBAL;

    beforeEach(() => {
      for (const model of [
        prisma.classFeature,
        prisma.subclassFeature,
        prisma.raceTrait,
        prisma.backgroundFeature,
      ]) {
        model.findMany.mockResolvedValue([]);
        model.count.mockResolvedValue(0);
      }
    });

    describe('searchFeatures', () => {
      it('requires the parent class to be visible', async () => {
        await service.searchFeatures({ parentType: 'class' }, 'user-1');

        const [args] = prisma.classFeature.findMany.mock.calls[0];
        expect(args.where).toEqual({ class: { is: visible('user-1') } });
      });

      it('requires a subclass feature’s subclass AND its class to be visible', async () => {
        await service.searchFeatures({ parentType: 'subclass' }, 'user-1');

        const [args] = prisma.subclassFeature.findMany.mock.calls[0];
        expect(args.where).toEqual({
          subclass: { is: { ...visible('user-1'), srdClass: { is: visible('user-1') } } },
        });
      });

      it('requires the parent background to be visible', async () => {
        await service.searchFeatures({ parentType: 'background' }, 'user-1');

        const [args] = prisma.backgroundFeature.findMany.mock.calls[0];
        expect(args.where).toEqual({ background: { is: visible('user-1') } });
      });

      // Race is the one parent with no contentSource column: every row is seed
      // content, so there is nothing to scope and a filter would be a lie.
      it('leaves race traits unscoped, because Race is not tiered', async () => {
        await service.searchFeatures({ parentType: 'race' }, 'user-1');

        const [args] = prisma.raceTrait.findMany.mock.calls[0];
        expect(args.where).toEqual({});
      });

      it('shows an anonymous caller the global catalog only', async () => {
        await service.searchFeatures({ parentType: 'class' });

        const [args] = prisma.classFeature.findMany.mock.calls[0];
        expect(args.where).toEqual({ class: { is: GLOBAL } });
      });

      // The count is a second query, and `total` is what paginates. An unscoped
      // count would report rows the caller can never page to, which is both a
      // broken pager and a disclosure that the rows exist.
      it('scopes the count as well as the rows', async () => {
        await service.searchFeatures({ parentType: 'class' }, 'user-1');

        const [args] = prisma.classFeature.count.mock.calls[0];
        expect(args.where).toEqual({ class: { is: visible('user-1') } });
      });

      it('keeps the name and parentId filters alongside the scoping', async () => {
        await service.searchFeatures({ parentType: 'class', q: 'rage', parentId: 'cls-1' }, 'u-1');

        const [args] = prisma.classFeature.findMany.mock.calls[0];
        expect(args.where).toEqual({
          name: { contains: 'rage', mode: 'insensitive' },
          classId: 'cls-1',
          class: { is: visible('u-1') },
        });
      });
    });

    describe('findFeaturesByIds', () => {
      // The printable-cards batch endpoint hydrates by client-supplied id, so an
      // enumerated id must not resolve past the caller's visibility (VEG-311).
      it('scopes every one of the four tables it probes', async () => {
        await service.findFeaturesByIds(['f-1'], 'user-1');

        expect(prisma.classFeature.findMany.mock.calls[0][0].where).toEqual({
          id: { in: ['f-1'] },
          class: { is: visible('user-1') },
        });
        expect(prisma.subclassFeature.findMany.mock.calls[0][0].where).toEqual({
          id: { in: ['f-1'] },
          subclass: { is: { ...visible('user-1'), srdClass: { is: visible('user-1') } } },
        });
        expect(prisma.backgroundFeature.findMany.mock.calls[0][0].where).toEqual({
          id: { in: ['f-1'] },
          background: { is: visible('user-1') },
        });
        expect(prisma.raceTrait.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['f-1'] } });
      });

      it('scopes an anonymous caller to the global catalog', async () => {
        await service.findFeaturesByIds(['f-1']);

        expect(prisma.classFeature.findMany.mock.calls[0][0].where).toEqual({
          id: { in: ['f-1'] },
          class: { is: GLOBAL },
        });
      });
    });

    // VEG-507 makes a name tie the normal case within one class (ASI at 4, 8, 12,
    // 16, 19), and searchFeatures sorts in memory then slices. Without a
    // tiebreak the page boundary follows physical row order, so a row can land
    // on two pages or on none.
    describe('pagination is total, not just sorted by name', () => {
      const tied = (id: string, level: number) => ({
        id,
        name: 'Ability Score Improvement',
        level,
        description: '',
        classId: 'cls-1',
        class: { id: 'cls-1', name: 'Warden' },
      });

      it('orders rows sharing a name by id, whatever order the DB returned them', async () => {
        const rows = [tied('f-3', 12), tied('f-1', 4), tied('f-2', 8)];
        prisma.classFeature.findMany.mockResolvedValue(rows);
        prisma.classFeature.count.mockResolvedValue(rows.length);

        const forward = await service.searchFeatures({ parentType: 'class' }, 'u-1');

        // Same rows, hostile order: the answer must not move.
        prisma.classFeature.findMany.mockResolvedValue([...rows].reverse());
        const reversed = await service.searchFeatures({ parentType: 'class' }, 'u-1');

        expect(forward.data.map(f => f.id)).toEqual(['f-1', 'f-2', 'f-3']);
        expect(reversed.data.map(f => f.id)).toEqual(forward.data.map(f => f.id));
      });

      it('never serves one row on two pages, nor drops it from both', async () => {
        const rows = [tied('f-3', 12), tied('f-1', 4), tied('f-2', 8)];
        prisma.classFeature.findMany.mockResolvedValue(rows);
        prisma.classFeature.count.mockResolvedValue(rows.length);

        const first = await service.searchFeatures({ parentType: 'class', page: 1, limit: 2 }, 'u');
        prisma.classFeature.findMany.mockResolvedValue([...rows].reverse());
        const second = await service.searchFeatures(
          { parentType: 'class', page: 2, limit: 2 },
          'u'
        );

        const seen = [...first.data, ...second.data].map(f => f.id);
        expect([...seen].sort()).toEqual(['f-1', 'f-2', 'f-3']);
      });
    });

    describe('unified search (raw SQL)', () => {
      beforeEach(() => {
        prisma.$queryRaw.mockResolvedValue([]);
        prisma.spell.findMany.mockResolvedValue([]);
        prisma.feat.findMany.mockResolvedValue([]);
        prisma.item.findMany.mockResolvedValue([]);
      });

      const idSql = () => (prisma.$queryRaw.mock.calls[0][0] as { sql: string }).sql;
      const idValues = () => (prisma.$queryRaw.mock.calls[0][0] as { values: unknown[] }).values;

      it('gates each tiered feature table on a visible parent', async () => {
        await service.search({ types: ['feature'] }, 'user-1');

        const sql = idSql();
        expect(sql).toContain('"srd_classes"');
        expect(sql).toContain('"subclasses"');
        expect(sql).toContain('"backgrounds"');
        expect(sql).toContain('EXISTS');
      });

      it('binds the caller’s id as a parameter, not as interpolated SQL', async () => {
        await service.search({ types: ['feature'] }, 'user-1');

        expect(idValues()).toContain('user-1');
        expect(idSql()).not.toContain('user-1');
      });

      it('gates an anonymous caller on the global catalog with no owner clause', async () => {
        await service.search({ types: ['feature'] });

        expect(idSql()).toContain('EXISTS');
        expect(idSql()).not.toContain('"createdById"');
      });

      // A subclass feature is two hops from a tier: its subclass has one, and so
      // does that subclass's class. Matching visibleSubclassWhere on the Prisma
      // side means the join has to climb both.
      it('climbs from a subclass feature to its subclass AND that subclass’s class', async () => {
        await service.search({ types: ['feature'], parentType: 'subclass' }, 'user-1');

        const sql = idSql();
        expect(sql).toContain('"subclasses"');
        expect(sql).toContain('"srd_classes"');
      });

      it('adds no parent gate for race traits', async () => {
        await service.search({ types: ['feature'], parentType: 'race' }, 'user-1');

        expect(idSql()).not.toContain('EXISTS');
      });

      // The count query paginates the response; scoping only the id query would
      // report a total the caller can never reach.
      it('gates the count query the same way as the id query', async () => {
        await service.search({ types: ['feature'] }, 'user-1');

        const countSql = (prisma.$queryRaw.mock.calls[1][0] as { sql: string }).sql;
        expect(countSql).toContain('EXISTS');
        expect(countSql).toContain('"srd_classes"');
      });

      describe('the class source', () => {
        it('includes the class source by default and when types names it [VEG-510]', async () => {
          await service.search({});

          // The tag is bound, not interpolated, so it lands in values. The table
          // name on its own proves nothing here, since the class-feature gate
          // names "srd_classes" too.
          expect(idSql()).toContain('"srd_classes"');
          expect(idValues()).toContain('class');

          prisma.$queryRaw.mockClear();
          await service.search({ types: ['class'] });

          expect(idSql()).toContain('"srd_classes"');
          expect(idValues()).toContain('class');
        });

        it('omits the class source when types excludes it [VEG-510]', async () => {
          await service.search({ types: ['spell'] });

          expect(idSql()).not.toContain('"srd_classes"');
        });

        it("gates the class source on the caller's visibility, with the id bound as a parameter [VEG-510]", async () => {
          await service.search({ types: ['class'] }, 'user-1');

          expect(idSql()).toContain('"createdById" =');
          expect(idValues()).toContain('user-1');
          expect(idSql()).not.toContain('user-1');
        });

        it('pins an anonymous class search to the global catalog [VEG-510]', async () => {
          await service.search({ types: ['class'] });

          expect(idSql()).toContain('"srd_classes"');
          expect(idSql()).not.toContain('"createdById"');
          // The absent owner clause is only half of it. Without the catalog
          // predicate as well, dropping the gate for anonymous callers reads as
          // "no filter" rather than "srd + shared", and every user's homebrew
          // class is public.
          expect(idSql()).toContain('"contentSource"');
          expect(idValues()).toContain('srd');
          expect(idValues()).toContain('shared');
        });

        it('matches a class on name or description [VEG-510]', async () => {
          await service.search({ types: ['class'], q: 'warden' });

          expect(idSql()).toContain('ILIKE');
          expect(idValues()).toContain('%warden%');
        });

        it('hydrates a class id row as a class hit [VEG-510]', async () => {
          prisma.$queryRaw
            .mockResolvedValueOnce([{ source: 'class', id: 'c1' }])
            .mockResolvedValueOnce([{ total: 1 }]);
          prisma.srdClass.findMany.mockResolvedValue([{ id: 'c1', name: 'Warden' }]);

          const page = await service.search({ types: ['class'] }, 'user-1');

          expect(page.total).toBe(1);
          expect(page.data).toEqual([{ kind: 'class', data: { id: 'c1', name: 'Warden' } }]);
          // Summary columns only. The rule JSON a card never shows and the
          // owner's user id are both what this select exists to leave behind,
          // so the assertion is the whole object rather than a subset.
          expect(prisma.srdClass.findMany).toHaveBeenCalledWith({
            where: { id: { in: ['c1'] } },
            select: {
              id: true,
              name: true,
              hitDie: true,
              subclassLevel: true,
              description: true,
              contentSource: true,
            },
          });
        });
      });
    });
  });

  describe('findClass', () => {
    it('includes subclasses and features (with subclass features) ordered', async () => {
      prisma.srdClass.findFirst.mockResolvedValue({
        id: '1',
        name: 'Fighter',
        subclasses: [],
        features: [],
      });

      await service.findClass('1');

      expect(prisma.srdClass.findFirst).toHaveBeenCalledWith({
        where: { id: '1', ...{ contentSource: { in: ['srd', 'shared'] } } },
        include: {
          subclasses: {
            where: { contentSource: { in: ['srd', 'shared'] } },
            orderBy: [{ name: 'asc' }, { contentSource: 'asc' }, { id: 'asc' }],
            include: { features: { orderBy: [{ level: 'asc' }, { name: 'asc' }] } },
          },
          features: { orderBy: [{ level: 'asc' }, { name: 'asc' }] },
        },
      });
    });
  });

  // ── Races ───────────────────────────────────────────

  describe('findAllRaces', () => {
    it('returns all races ordered by name with traits included', async () => {
      const races = [{ id: '1', name: 'Elf', traits: [] }];
      prisma.race.findMany.mockResolvedValue(races);

      const result = await service.findAllRaces();

      expect(prisma.race.findMany).toHaveBeenCalledWith({
        orderBy: { name: 'asc' },
        include: { traits: { orderBy: { name: 'asc' } } },
      });
      expect(result).toEqual(races);
    });
  });

  describe('findRace', () => {
    it('includes subraces and traits relations', async () => {
      prisma.race.findUnique.mockResolvedValue({
        id: '1',
        name: 'Elf',
        subraces: [],
        traits: [],
      });

      await service.findRace('1');

      expect(prisma.race.findUnique).toHaveBeenCalledWith({
        where: { id: '1' },
        include: {
          subraces: true,
          traits: { orderBy: { name: 'asc' } },
        },
      });
    });
  });

  // ── Subclasses ──────────────────────────────────────

  describe('searchSubclasses', () => {
    it('passes empty where when no filter, with features included', async () => {
      prisma.subclass.findMany.mockResolvedValue([]);

      await service.searchSubclasses();

      expect(prisma.subclass.findMany).toHaveBeenCalledWith({
        where: {
          ...{ contentSource: { in: ['srd', 'shared'] } },
          srdClass: { is: { contentSource: { in: ['srd', 'shared'] } } },
        },
        orderBy: [{ name: 'asc' }, { contentSource: 'asc' }, { id: 'asc' }],
        include: { features: { orderBy: [{ level: 'asc' }, { name: 'asc' }] } },
      });
    });

    it('filters by classId, with features included', async () => {
      prisma.subclass.findMany.mockResolvedValue([]);

      await service.searchSubclasses('class-1');

      expect(prisma.subclass.findMany).toHaveBeenCalledWith({
        where: {
          ...{ contentSource: { in: ['srd', 'shared'] } },
          srdClass: { is: { contentSource: { in: ['srd', 'shared'] } } },
          classId: 'class-1',
        },
        orderBy: [{ name: 'asc' }, { contentSource: 'asc' }, { id: 'asc' }],
        include: { features: { orderBy: [{ level: 'asc' }, { name: 'asc' }] } },
      });
    });
  });

  // ── Subraces ────────────────────────────────────────

  describe('searchSubraces', () => {
    it('filters by raceId', async () => {
      prisma.subrace.findMany.mockResolvedValue([]);

      await service.searchSubraces('race-1');

      expect(prisma.subrace.findMany).toHaveBeenCalledWith({
        where: { raceId: 'race-1' },
        orderBy: { name: 'asc' },
      });
    });
  });

  // ── Backgrounds ─────────────────────────────────────

  describe('searchBackgrounds', () => {
    it('scopes anonymous callers to the global catalog (VEG-431)', async () => {
      prisma.background.findMany.mockResolvedValue([]);

      await service.searchBackgrounds();

      expect(prisma.background.findMany).toHaveBeenCalledWith({
        where: { ...GLOBAL_WHERE },
        orderBy: { name: 'asc' },
        include: {
          features: { orderBy: { name: 'asc' } },
          originFeat: { select: { id: true, name: true } },
        },
      });
    });

    it("includes the caller's own homebrew when a userId is passed", async () => {
      prisma.background.findMany.mockResolvedValue([]);

      await service.searchBackgrounds(undefined, 'u1');

      expect(prisma.background.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
        })
      );
    });

    it('AND-joins visibility with the free-text query so neither clobbers the other', async () => {
      prisma.background.findMany.mockResolvedValue([]);

      await service.searchBackgrounds('grave', 'u1');

      expect(prisma.background.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
              {
                OR: [
                  { name: { contains: 'grave', mode: 'insensitive' } },
                  { description: { contains: 'grave', mode: 'insensitive' } },
                ],
              },
            ],
          },
        })
      );
    });

    it('surfaces the structured origin-feat reference (VEG-429)', async () => {
      const rows = [
        {
          id: '1',
          name: 'Acolyte',
          originFeatId: 'feat-mi',
          originFeatOption: 'Cleric',
          originFeat: { id: 'feat-mi', name: 'Magic Initiate' },
        },
      ];
      prisma.background.findMany.mockResolvedValue(rows);

      const result = await service.searchBackgrounds();

      expect(result).toEqual(rows);
    });

    // The list cards render the same body as the background page, so the list
    // has to carry the feature rows the page gets from findBackground.
    it('carries the feature rows for every background', async () => {
      const rows = [
        {
          id: '1',
          name: 'Acolyte',
          features: [{ name: 'Shelter of the Faithful', description: 'You are welcome.' }],
        },
      ];
      prisma.background.findMany.mockResolvedValue(rows);

      const result = await service.searchBackgrounds();

      expect(result).toEqual(rows);
    });
  });

  // ── Feats ───────────────────────────────────────────

  describe('searchFeats', () => {
    beforeEach(() => {
      prisma.feat.findMany.mockResolvedValue([]);
      prisma.feat.count.mockResolvedValue(0);
    });

    it('returns a paginated global-catalog page when no filters provided', async () => {
      const result = await service.searchFeats({});

      expect(prisma.feat.findMany).toHaveBeenCalledWith({
        where: { ...GLOBAL_WHERE },
        orderBy: { name: 'asc' },
        skip: 0,
        take: 20,
      });
      expect(result).toEqual(expect.objectContaining({ data: [], total: 0, page: 1 }));
    });

    it('paginates via skip/take', async () => {
      await service.searchFeats({ page: 3, limit: 10 });

      expect(prisma.feat.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 20, take: 10 })
      );
    });

    it('AND-joins visibility with the free-text query so neither clobbers the other', async () => {
      await service.searchFeats({ q: 'tough' });

      expect(prisma.feat.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              { ...GLOBAL_WHERE },
              {
                OR: [
                  { name: { contains: 'tough', mode: 'insensitive' } },
                  { description: { contains: 'tough', mode: 'insensitive' } },
                ],
              },
            ],
          },
        })
      );
    });

    it('applies category, hasPrerequisite=true, and repeatable=true filters', async () => {
      await service.searchFeats({
        category: 'Origin',
        hasPrerequisite: 'true',
        repeatable: 'true',
      });

      const where = prisma.feat.findMany.mock.calls[0][0].where;
      expect(where.category).toBe('Origin');
      expect(where.prerequisite).toEqual({ not: null });
      expect(where.repeatable).toBe(true);
    });

    it('applies hasPrerequisite=false and repeatable=false filters', async () => {
      await service.searchFeats({ hasPrerequisite: 'false', repeatable: 'false' });

      const where = prisma.feat.findMany.mock.calls[0][0].where;
      expect(where.prerequisite).toBeNull();
      expect(where.repeatable).toBe(false);
    });

    it('keeps column filters alongside the AND-joined free-text query', async () => {
      await service.searchFeats({ q: 'tough', category: 'Origin' });

      const where = prisma.feat.findMany.mock.calls[0][0].where;
      // The q branch builds { AND: [...] }; the column filters must survive as
      // sibling keys (implicit Prisma AND), not be dropped by the q rewrite.
      expect(where.AND).toHaveLength(2);
      expect(where.category).toBe('Origin');
    });

    it('widens the where to the caller’s own homebrew when a userId is passed (VEG-295)', async () => {
      await service.searchFeats({}, 'u1');

      expect(prisma.feat.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
        })
      );
    });

    it('keeps visibility and substring search independent for authed callers', async () => {
      await service.searchFeats({ q: 'tough' }, 'u1');

      expect(prisma.feat.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              { OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
              {
                OR: [
                  { name: { contains: 'tough', mode: 'insensitive' } },
                  { description: { contains: 'tough', mode: 'insensitive' } },
                ],
              },
            ],
          },
        })
      );
    });
  });

  // ── Conditions ──────────────────────────────────────

  describe('findAllConditions', () => {
    it('returns all conditions ordered by name', async () => {
      prisma.condition.findMany.mockResolvedValue([]);

      await service.findAllConditions();

      expect(prisma.condition.findMany).toHaveBeenCalledWith({
        orderBy: { name: 'asc' },
      });
    });
  });

  // ── Skills ──────────────────────────────────────────

  describe('searchSkills', () => {
    it('filters by ability', async () => {
      prisma.skill.findMany.mockResolvedValue([]);

      await service.searchSkills('Dexterity');

      expect(prisma.skill.findMany).toHaveBeenCalledWith({
        where: { ability: 'Dexterity' },
        orderBy: { name: 'asc' },
      });
    });
  });

  // ── Languages ───────────────────────────────────────

  describe('searchLanguages', () => {
    it('filters by type', async () => {
      prisma.language.findMany.mockResolvedValue([]);

      await service.searchLanguages('Standard');

      expect(prisma.language.findMany).toHaveBeenCalledWith({
        where: { type: 'Standard' },
        orderBy: { name: 'asc' },
      });
    });
  });

  // ── Game Rules ─────────────────────────────────────

  describe('findAllRules', () => {
    it('returns all game rules ordered by category then key', async () => {
      const mockRules = [
        { id: '1', category: 'hp-calculation', key: 'rules', value: {}, source: 'SRD 5.2.1' },
        { id: '2', category: 'proficiency-bonus', key: 'table', value: {}, source: 'SRD 5.2.1' },
      ];
      prisma.gameRule.findMany.mockResolvedValue(mockRules);

      const result = await service.findAllRules();

      expect(prisma.gameRule.findMany).toHaveBeenCalledWith({
        orderBy: [{ category: 'asc' }, { key: 'asc' }],
      });
      expect(result).toEqual(mockRules);
    });
  });

  describe('findRulesByCategory', () => {
    it('filters rules by category', async () => {
      const mockRules = [
        { id: '1', category: 'proficiency-bonus', key: 'formula', value: {}, source: 'SRD 5.2.1' },
        { id: '2', category: 'proficiency-bonus', key: 'table', value: {}, source: 'SRD 5.2.1' },
      ];
      prisma.gameRule.findMany.mockResolvedValue(mockRules);

      const result = await service.findRulesByCategory('proficiency-bonus');

      expect(prisma.gameRule.findMany).toHaveBeenCalledWith({
        where: { category: 'proficiency-bonus' },
        orderBy: { key: 'asc' },
      });
      expect(result).toEqual(mockRules);
    });
  });

  // ── Find-by-ID methods ─────────────────────────────

  describe('findSpell', () => {
    it('returns spell by id, scoped to the global catalog', async () => {
      const spell = { id: '1', name: 'Fireball' };
      prisma.spell.findFirst.mockResolvedValue(spell);

      const result = await service.findSpell('1');

      expect(prisma.spell.findFirst).toHaveBeenCalledWith({ where: { id: '1', ...GLOBAL_WHERE } });
      expect(result).toEqual(spell);
    });

    it('also resolves the caller’s own homebrew when a userId is passed (VEG-294)', async () => {
      const spell = { id: 'hb1', name: 'Arcane Burst', contentSource: 'homebrew' };
      prisma.spell.findFirst.mockResolvedValue(spell);

      const result = await service.findSpell('hb1', 'u1');

      expect(prisma.spell.findFirst).toHaveBeenCalledWith({
        where: { id: 'hb1', OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
      });
      expect(result).toEqual(spell);
    });
  });

  describe('findMonster', () => {
    it('returns monster by id, scoped to the global catalog', async () => {
      const monster = { id: '1', name: 'Dragon' };
      prisma.monster.findFirst.mockResolvedValue(monster);

      const result = await service.findMonster('1');

      expect(prisma.monster.findFirst).toHaveBeenCalledWith({
        where: { id: '1', ...GLOBAL_WHERE },
      });
      expect(result).toEqual(monster);
    });

    it('also resolves the caller’s own homebrew when a userId is passed (VEG-293)', async () => {
      const monster = { id: 'hb1', name: 'Cave Troll', contentSource: 'homebrew' };
      prisma.monster.findFirst.mockResolvedValue(monster);

      const result = await service.findMonster('hb1', 'u1');

      expect(prisma.monster.findFirst).toHaveBeenCalledWith({
        where: { id: 'hb1', OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
      });
      expect(result).toEqual(monster);
    });
  });

  describe('findItem', () => {
    it('returns item by id, scoped to the global catalog, without contents for non-packs', async () => {
      const item = { id: '1', name: 'Healing Potion', bundleContents: [] };
      prisma.item.findFirst.mockResolvedValue(item);

      const result = await service.findItem('1');

      expect(prisma.item.findFirst).toHaveBeenCalledWith({
        where: { id: '1', ...GLOBAL_WHERE },
        include: {
          bundleContents: {
            include: { component: { select: { id: true, name: true } } },
            orderBy: { component: { name: 'asc' } },
          },
        },
      });
      expect(result).toEqual({ id: '1', name: 'Healing Potion' });
      expect(result).not.toHaveProperty('contents');
    });

    it('resolves an equipment pack to its component items with quantities (VEG-308)', async () => {
      prisma.item.findFirst.mockResolvedValue({
        id: 'pack-1',
        name: 'Burglar’s Pack',
        category: 'Equipment Pack',
        bundleContents: [
          { quantity: 10, component: { id: 'c-1', name: 'Candle' } },
          { quantity: 1, component: { id: 'c-2', name: 'Crowbar' } },
        ],
      });

      const result = await service.findItem('pack-1');

      expect(result).toMatchObject({
        id: 'pack-1',
        name: 'Burglar’s Pack',
        contents: [
          { itemId: 'c-1', name: 'Candle', quantity: 10 },
          { itemId: 'c-2', name: 'Crowbar', quantity: 1 },
        ],
      });
      expect(result).not.toHaveProperty('bundleContents');
    });

    it('returns null when the item does not exist', async () => {
      prisma.item.findFirst.mockResolvedValue(null);

      expect(await service.findItem('missing')).toBeNull();
    });

    it('widens visibility to the caller’s own homebrew when a userId is passed (VEG-296)', async () => {
      prisma.item.findFirst.mockResolvedValue({
        id: 'hb-1',
        name: 'Cloak of Whispers',
        bundleContents: [],
      });

      const result = await service.findItem('hb-1', 'u1');

      expect(prisma.item.findFirst).toHaveBeenCalledWith({
        where: { id: 'hb-1', OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
        include: {
          bundleContents: {
            include: { component: { select: { id: true, name: true } } },
            orderBy: { component: { name: 'asc' } },
          },
        },
      });
      expect(result).toEqual({ id: 'hb-1', name: 'Cloak of Whispers' });
    });
  });

  describe('findSubclass', () => {
    it('returns subclass by id with features included', async () => {
      const subclass = { id: '1', name: 'Champion', features: [] };
      prisma.subclass.findFirst.mockResolvedValue(subclass);

      const result = await service.findSubclass('1');

      expect(prisma.subclass.findFirst).toHaveBeenCalledWith({
        where: {
          id: '1',
          ...{ contentSource: { in: ['srd', 'shared'] } },
          srdClass: { is: { contentSource: { in: ['srd', 'shared'] } } },
        },
        include: { features: { orderBy: [{ level: 'asc' }, { name: 'asc' }] } },
      });
      expect(result).toEqual(subclass);
    });
  });

  describe('findSubrace', () => {
    it('returns subrace by id', async () => {
      const subrace = { id: '1', name: 'High Elf' };
      prisma.subrace.findUnique.mockResolvedValue(subrace);

      const result = await service.findSubrace('1');

      expect(prisma.subrace.findUnique).toHaveBeenCalledWith({ where: { id: '1' } });
      expect(result).toEqual(subrace);
    });
  });

  describe('findBackground', () => {
    it('returns background by id with features and origin feat included, scoped to the global catalog for anonymous callers', async () => {
      const bg = {
        id: '1',
        name: 'Acolyte',
        features: [],
        originFeatId: 'feat-mi',
        originFeatOption: 'Cleric',
        originFeat: { id: 'feat-mi', name: 'Magic Initiate' },
      };
      prisma.background.findFirst.mockResolvedValue(bg);

      const result = await service.findBackground('1');

      expect(prisma.background.findFirst).toHaveBeenCalledWith({
        where: { id: '1', ...GLOBAL_WHERE },
        include: {
          features: { orderBy: { name: 'asc' } },
          originFeat: { select: { id: true, name: true } },
        },
      });
      expect(result).toEqual(bg);
    });

    it("resolves the caller's own homebrew when a userId is passed (VEG-431)", async () => {
      const bg = { id: 'bg1', name: 'Gravedigger', contentSource: 'homebrew' };
      prisma.background.findFirst.mockResolvedValue(bg);

      const result = await service.findBackground('bg1', 'u1');

      expect(prisma.background.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'bg1', OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
        })
      );
      expect(result).toEqual(bg);
    });

    it("returns null for another user's homebrew — invisible rows must not leak", async () => {
      prisma.background.findFirst.mockResolvedValue(null);

      await expect(service.findBackground('bg-foreign', 'u2')).resolves.toBeNull();
    });
  });

  describe('findFeat', () => {
    it('returns feat by id, scoped to the global catalog for anonymous callers', async () => {
      const feat = { id: '1', name: 'Tough' };
      prisma.feat.findFirst.mockResolvedValue(feat);

      const result = await service.findFeat('1');

      expect(prisma.feat.findFirst).toHaveBeenCalledWith({ where: { id: '1', ...GLOBAL_WHERE } });
      expect(result).toEqual(feat);
    });

    it('resolves the caller’s own homebrew when a userId is passed (VEG-295)', async () => {
      const feat = { id: 'f1', name: 'Homebrew Feat', contentSource: 'homebrew' };
      prisma.feat.findFirst.mockResolvedValue(feat);

      const result = await service.findFeat('f1', 'u1');

      expect(prisma.feat.findFirst).toHaveBeenCalledWith({
        where: { id: 'f1', OR: [GLOBAL_WHERE, { createdById: 'u1' }] },
      });
      expect(result).toEqual(feat);
    });
  });

  describe('findCondition', () => {
    it('returns condition by id', async () => {
      const condition = { id: '1', name: 'Blinded' };
      prisma.condition.findUnique.mockResolvedValue(condition);

      const result = await service.findCondition('1');

      expect(prisma.condition.findUnique).toHaveBeenCalledWith({ where: { id: '1' } });
      expect(result).toEqual(condition);
    });
  });

  describe('findSkill', () => {
    it('returns skill by id', async () => {
      const skill = { id: '1', name: 'Acrobatics' };
      prisma.skill.findUnique.mockResolvedValue(skill);

      const result = await service.findSkill('1');

      expect(prisma.skill.findUnique).toHaveBeenCalledWith({ where: { id: '1' } });
      expect(result).toEqual(skill);
    });
  });

  describe('findLanguage', () => {
    it('returns language by id', async () => {
      const lang = { id: '1', name: 'Common' };
      prisma.language.findUnique.mockResolvedValue(lang);

      const result = await service.findLanguage('1');

      expect(prisma.language.findUnique).toHaveBeenCalledWith({ where: { id: '1' } });
      expect(result).toEqual(lang);
    });
  });

  // ── Features (cross-parent search) ──────────────────

  describe('searchFeatures', () => {
    beforeEach(() => {
      prisma.classFeature.findMany.mockResolvedValue([]);
      prisma.classFeature.count.mockResolvedValue(0);
      prisma.subclassFeature.findMany.mockResolvedValue([]);
      prisma.subclassFeature.count.mockResolvedValue(0);
      prisma.raceTrait.findMany.mockResolvedValue([]);
      prisma.raceTrait.count.mockResolvedValue(0);
      prisma.backgroundFeature.findMany.mockResolvedValue([]);
      prisma.backgroundFeature.count.mockResolvedValue(0);
    });

    it('queries all four feature tables when no parentType filter', async () => {
      await service.searchFeatures({});

      expect(prisma.classFeature.findMany).toHaveBeenCalled();
      expect(prisma.subclassFeature.findMany).toHaveBeenCalled();
      expect(prisma.raceTrait.findMany).toHaveBeenCalled();
      expect(prisma.backgroundFeature.findMany).toHaveBeenCalled();
    });

    it('queries only the requested parentType', async () => {
      await service.searchFeatures({ parentType: 'class' });

      expect(prisma.classFeature.findMany).toHaveBeenCalled();
      expect(prisma.subclassFeature.findMany).not.toHaveBeenCalled();
      expect(prisma.raceTrait.findMany).not.toHaveBeenCalled();
      expect(prisma.backgroundFeature.findMany).not.toHaveBeenCalled();
    });

    it('filters by name with case-insensitive contains', async () => {
      await service.searchFeatures({ q: 'rage' });

      const call = prisma.classFeature.findMany.mock.calls[0][0];
      expect(call.where).toMatchObject({
        name: { contains: 'rage', mode: 'insensitive' },
      });
    });

    it('filters by parentId on the matching parent column', async () => {
      await service.searchFeatures({ parentType: 'class', parentId: 'cls-1' });

      const call = prisma.classFeature.findMany.mock.calls[0][0];
      expect(call.where).toMatchObject({ classId: 'cls-1' });
    });

    it('returns discriminated rows tagged with kind and parent info', async () => {
      prisma.classFeature.findMany.mockResolvedValue([
        {
          id: 'cf-1',
          name: 'Rage',
          level: 1,
          description: 'Bonus action.',
          classId: 'cls-1',
          class: { id: 'cls-1', name: 'Barbarian' },
        },
      ]);
      prisma.classFeature.count.mockResolvedValue(1);

      const result = await service.searchFeatures({ parentType: 'class' });

      expect(result.data[0]).toMatchObject({
        kind: 'class',
        id: 'cf-1',
        name: 'Rage',
        level: 1,
        description: 'Bonus action.',
        parent: { id: 'cls-1', name: 'Barbarian' },
      });
      expect(result.total).toBe(1);
    });

    it('carries the class id on a subclass row’s parent (VEG-558)', async () => {
      prisma.subclassFeature.findMany.mockResolvedValue([
        {
          id: 'scf-1',
          name: 'Combat Superiority',
          level: 3,
          description: 'Maneuvers.',
          subclassId: 'sc-1',
          subclass: { id: 'sc-1', name: 'Battle Master', classId: 'cls-1' },
        },
      ]);
      prisma.subclassFeature.count.mockResolvedValue(1);

      const result = await service.searchFeatures({ parentType: 'subclass' });

      expect(prisma.subclassFeature.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: { subclass: { select: { id: true, name: true, classId: true } } },
        })
      );
      expect(result.data[0]).toMatchObject({
        kind: 'subclass',
        id: 'scf-1',
        parent: { id: 'sc-1', name: 'Battle Master', classId: 'cls-1' },
      });
    });

    it('paginates by combined total across all tables', async () => {
      prisma.classFeature.count.mockResolvedValue(3);
      prisma.subclassFeature.count.mockResolvedValue(2);
      prisma.raceTrait.count.mockResolvedValue(4);
      prisma.backgroundFeature.count.mockResolvedValue(1);

      const result = await service.searchFeatures({});

      expect(result.total).toBe(10);
      expect(result.page).toBe(1);
      expect(result.lastPage).toBe(1);
    });

    it('respects page and limit defaults (page 1, limit 20) on the response shape', async () => {
      const result = await service.searchFeatures({});

      expect(result.page).toBe(1);
      expect(result.lastPage).toBe(1);
      expect(result.data.length).toBeLessThanOrEqual(20);
    });

    it('paginates the merged in-memory list by page/limit slice', async () => {
      const makeRow = (i: number) => ({
        id: `cf-${i}`,
        name: `Feat ${String(i).padStart(2, '0')}`,
        level: 1,
        description: 'd',
        classId: 'cls-1',
        class: { id: 'cls-1', name: 'Barb' },
      });
      prisma.classFeature.findMany.mockResolvedValue([1, 2, 3, 4, 5].map(makeRow));
      prisma.classFeature.count.mockResolvedValue(5);

      const result = await service.searchFeatures({ parentType: 'class', page: 2, limit: 2 });

      expect(result.total).toBe(5);
      expect(result.page).toBe(2);
      expect(result.lastPage).toBe(3);
      expect(result.data).toHaveLength(2);
      expect((result.data[0] as { name: string }).name).toBe('Feat 03');
    });
  });

  // ── Unified search (spells + feats + features) ──────

  describe('search (unified)', () => {
    type SqlFragment = { sql: string; values: unknown[] };

    beforeEach(() => {
      prisma.$queryRaw.mockResolvedValue([]);
      prisma.spell.findMany.mockResolvedValue([]);
      prisma.feat.findMany.mockResolvedValue([]);
      prisma.item.findMany.mockResolvedValue([]);
      prisma.srdClass.findMany.mockResolvedValue([]);
      prisma.classFeature.findMany.mockResolvedValue([]);
      prisma.subclassFeature.findMany.mockResolvedValue([]);
      prisma.raceTrait.findMany.mockResolvedValue([]);
      prisma.backgroundFeature.findMany.mockResolvedValue([]);
    });

    function captureSql() {
      const calls = prisma.$queryRaw.mock.calls;
      return {
        idQuery: calls[0]?.[0] as SqlFragment | undefined,
        countQuery: calls[1]?.[0] as SqlFragment | undefined,
      };
    }

    function mockUnifiedQueryResults(idRows: { source: string; id: string }[], total: number) {
      prisma.$queryRaw.mockResolvedValueOnce(idRows).mockResolvedValueOnce([{ total }]);
    }

    it('runs UNION ALL across all eight sources when types is unset', async () => {
      await service.search({});
      const { idQuery, countQuery } = captureSql();
      for (const table of [
        '"spells"',
        '"feats"',
        '"items"',
        '"srd_classes"',
        '"class_features"',
        '"subclass_features"',
        '"race_traits"',
        '"background_features"',
      ]) {
        expect(idQuery?.sql).toContain(table);
        expect(countQuery?.sql).toContain(table);
      }
      expect(idQuery?.sql).toContain('UNION ALL');
    });

    it('paginates in SQL via ORDER BY, LIMIT, and OFFSET (not in JS)', async () => {
      await service.search({ page: 3, limit: 10 });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('ORDER BY');
      expect(idQuery?.sql).toContain('LIMIT');
      expect(idQuery?.sql).toContain('OFFSET');
      expect(idQuery?.values).toContain(10);
      expect(idQuery?.values).toContain(20);
    });

    it('only includes the spell source when types=["spell"]', async () => {
      await service.search({ types: ['spell'] });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"spells"');
      expect(idQuery?.sql).not.toContain('"feats"');
      expect(idQuery?.sql).not.toContain('"items"');
      expect(idQuery?.sql).not.toContain('"class_features"');
      expect(idQuery?.sql).not.toContain('"subclass_features"');
      expect(idQuery?.sql).not.toContain('"race_traits"');
      expect(idQuery?.sql).not.toContain('"background_features"');
    });

    it('only includes the item source when types=["item"]', async () => {
      await service.search({ types: ['item'] });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"items"');
      expect(idQuery?.sql).not.toContain('"spells"');
      expect(idQuery?.sql).not.toContain('"feats"');
      expect(idQuery?.sql).not.toContain('"class_features"');
    });

    it('only includes the feat source when types=["feat"]', async () => {
      await service.search({ types: ['feat'] });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"feats"');
      expect(idQuery?.sql).not.toContain('"spells"');
      expect(idQuery?.sql).not.toContain('"class_features"');
    });

    it('only includes the four feature tables when types=["feature"]', async () => {
      await service.search({ types: ['feature'] });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).not.toContain('"spells"');
      expect(idQuery?.sql).not.toContain('"feats"');
      expect(idQuery?.sql).toContain('"class_features"');
      expect(idQuery?.sql).toContain('"subclass_features"');
      expect(idQuery?.sql).toContain('"race_traits"');
      expect(idQuery?.sql).toContain('"background_features"');
    });

    it('applies q as ILIKE on name and description in every enabled source', async () => {
      await service.search({ q: 'fire' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('ILIKE');
      const wildcardMatches = idQuery?.values.filter(v => v === '%fire%') ?? [];
      // 8 sources × 2 columns (name + description) per source.
      expect(wildcardMatches.length).toBe(16);
    });

    it('escapes LIKE metacharacters in q for every source [VEG-529]', async () => {
      await service.search({ q: '50%' });
      const { idQuery, countQuery } = captureSql();
      // Same 8 sources × 2 columns, every one of them escaped: a single source
      // left unescaped still answers `%` with the whole catalog.
      expect(idQuery?.values.filter(v => v === '%50\\%%').length).toBe(16);
      expect(countQuery?.values.filter(v => v === '%50\\%%').length).toBe(16);
      expect(idQuery?.values).not.toContain('%50%%');
    });

    it('restricts the spell and feat sources to the global catalog (srd + shared)', async () => {
      await service.search({ types: ['spell', 'feat'] });
      const { idQuery, countQuery } = captureSql();
      expect(idQuery?.sql).toContain('"contentSource"');
      expect(countQuery?.sql).toContain('"contentSource"');
      // Both content sources (spell + feat) contribute the srd/shared params.
      expect(idQuery?.values.filter(v => v === 'srd').length).toBe(2);
      expect(idQuery?.values.filter(v => v === 'shared').length).toBe(2);
    });

    // ── Owner-aware spells (VEG-294), feats (VEG-295), and items (VEG-296):
    // the caller’s homebrew surfaces in unified search ──

    it('widens the spell source to the caller’s homebrew when a userId is passed', async () => {
      await service.search({ types: ['spell'] }, 'u1');
      const { idQuery, countQuery } = captureSql();
      expect(idQuery?.sql).toContain('"createdById" =');
      expect(idQuery?.values).toContain('u1');
      expect(countQuery?.sql).toContain('"createdById" =');
      expect(countQuery?.values).toContain('u1');
    });

    it('widens the feat source to the caller’s homebrew when a userId is passed', async () => {
      await service.search({ types: ['feat'] }, 'u1');
      const { idQuery, countQuery } = captureSql();
      expect(idQuery?.sql).toContain('"createdById" =');
      expect(idQuery?.values).toContain('u1');
      expect(countQuery?.sql).toContain('"createdById" =');
      expect(countQuery?.values).toContain('u1');
    });

    it('widens the item source to the caller’s homebrew when a userId is passed', async () => {
      await service.search({ types: ['item'] }, 'u1');
      const { idQuery, countQuery } = captureSql();
      expect(idQuery?.sql).toContain('"createdById" =');
      expect(idQuery?.values).toContain('u1');
      expect(countQuery?.sql).toContain('"createdById" =');
      expect(countQuery?.values).toContain('u1');
    });

    it('keeps the spell, feat, and item sources pinned to the global catalog for anonymous callers', async () => {
      await service.search({ types: ['spell', 'feat', 'item'] });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).not.toContain('"createdById"');
    });

    it('applies spell sub-filters (class via ANY, level, school)', async () => {
      await service.search({
        types: ['spell'],
        class: 'Wizard',
        level: 3,
        school: 'Evocation',
      });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toMatch(/ANY\s*\(\s*"classes"\s*\)/);
      expect(idQuery?.values).toContain('Wizard');
      expect(idQuery?.values).toContain(3);
      expect(idQuery?.values).toContain('Evocation');
    });

    it('applies hasPrerequisite=true as IS NOT NULL', async () => {
      await service.search({ types: ['feat'], hasPrerequisite: 'true' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"prerequisite" IS NOT NULL');
    });

    it('applies hasPrerequisite=false as IS NULL', async () => {
      await service.search({ types: ['feat'], hasPrerequisite: 'false' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"prerequisite" IS NULL');
    });

    it('applies feat category filter as a parameterized value', async () => {
      await service.search({ types: ['feat'], category: 'Origin' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"category"');
      expect(idQuery?.values).toContain('Origin');
    });

    it('applies feat repeatable=true filter', async () => {
      await service.search({ types: ['feat'], repeatable: 'true' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"repeatable" = TRUE');
    });

    it('applies feat repeatable=false filter', async () => {
      await service.search({ types: ['feat'], repeatable: 'false' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"repeatable" = FALSE');
    });

    it('applies item sub-filters (category, rarity, isMagic) as parameterized values', async () => {
      await service.search({ types: ['item'], category: 'Ring', rarity: 'Rare', isMagic: 'true' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"category"');
      expect(idQuery?.sql).toContain('"rarity"');
      expect(idQuery?.sql).toContain('"isMagic" = TRUE');
      expect(idQuery?.values).toContain('Ring');
      expect(idQuery?.values).toContain('Rare');
    });

    it('applies isMagic=false as a FALSE filter on the item source', async () => {
      await service.search({ types: ['item'], isMagic: 'false' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"isMagic" = FALSE');
    });

    it('restricts feature sources to the requested parentType', async () => {
      await service.search({ types: ['feature'], parentType: 'class' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"class_features"');
      expect(idQuery?.sql).not.toContain('"subclass_features"');
      expect(idQuery?.sql).not.toContain('"race_traits"');
      expect(idQuery?.sql).not.toContain('"background_features"');
    });

    it('applies parentId on the matching parent FK column', async () => {
      await service.search({ types: ['feature'], parentType: 'class', parentId: 'cls-1' });
      const { idQuery } = captureSql();
      expect(idQuery?.sql).toContain('"classId"');
      expect(idQuery?.values).toContain('cls-1');
    });

    it('hydrates spell hits via findMany with id IN page IDs', async () => {
      mockUnifiedQueryResults([{ source: 'spell', id: 'sp-1' }], 1);
      const fullSpell = {
        id: 'sp-1',
        name: 'Fireball',
        level: 3,
        school: 'Evocation',
        castingTime: '1 action',
        range: '150 feet',
        components: 'V, S, M',
        duration: 'Instantaneous',
        description: 'A bright streak.',
        classes: ['Sorcerer', 'Wizard'],
        ritual: false,
        concentration: false,
        material: 'A tiny ball of bat guano and sulfur',
        higherLevels: 'Higher slot increases damage by 1d6.',
        source: 'SRD 5.2.1',
      };
      prisma.spell.findMany.mockResolvedValue([fullSpell]);

      const result = await service.search({ types: ['spell'] });

      expect(prisma.spell.findMany).toHaveBeenCalledWith({ where: { id: { in: ['sp-1'] } } });
      expect(result.data[0]).toEqual({ kind: 'spell', data: fullSpell });
      expect(result.total).toBe(1);
    });

    it('hydrates feat hits via findMany with id IN page IDs', async () => {
      mockUnifiedQueryResults([{ source: 'feat', id: 'feat-1' }], 1);
      const fullFeat = {
        id: 'feat-1',
        name: 'Sharpshooter',
        prerequisite: null,
        description: 'You have mastered ranged weapons.',
        benefits: ['No long-range disadvantage'],
        category: 'General',
        repeatable: false,
        source: 'SRD 5.2.1',
      };
      prisma.feat.findMany.mockResolvedValue([fullFeat]);

      const result = await service.search({ types: ['feat'] });

      expect(prisma.feat.findMany).toHaveBeenCalledWith({ where: { id: { in: ['feat-1'] } } });
      expect(result.data[0]).toEqual({ kind: 'feat', data: fullFeat });
    });

    it('hydrates item hits via findMany with id IN page IDs', async () => {
      mockUnifiedQueryResults([{ source: 'item', id: 'item-1' }], 1);
      const fullItem = {
        id: 'item-1',
        name: 'Cloak of Whispers',
        category: 'Wondrous Item',
        rarity: 'Rare',
        requiresAttunement: true,
        isMagic: true,
        properties: [],
        description: 'A cloak woven from twilight.',
        source: 'SRD 5.2.1',
        contentSource: 'srd',
      };
      prisma.item.findMany.mockResolvedValue([fullItem]);

      const result = await service.search({ types: ['item'] });

      expect(prisma.item.findMany).toHaveBeenCalledWith({ where: { id: { in: ['item-1'] } } });
      expect(result.data[0]).toEqual({ kind: 'item', data: fullItem });
    });

    it('hydrates class-feature hits with parent metadata', async () => {
      mockUnifiedQueryResults([{ source: 'feature:class', id: 'cf-1' }], 1);
      prisma.classFeature.findMany.mockResolvedValue([
        {
          id: 'cf-1',
          name: 'Sneak Attack',
          level: 1,
          description: 'Deals extra damage.',
          classId: 'cls-1',
          class: { id: 'cls-1', name: 'Rogue' },
        },
      ]);

      const result = await service.search({ types: ['feature'], parentType: 'class' });

      expect(prisma.classFeature.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['cf-1'] } },
        include: { class: { select: { id: true, name: true } } },
      });
      expect(result.data[0]).toEqual({
        kind: 'feature',
        data: {
          id: 'cf-1',
          name: 'Sneak Attack',
          level: 1,
          description: 'Deals extra damage.',
          parent: { kind: 'class', id: 'cls-1', name: 'Rogue' },
        },
      });
    });

    it('hydrates subclass-feature hits with the parent class id (VEG-558)', async () => {
      mockUnifiedQueryResults([{ source: 'feature:subclass', id: 'scf-1' }], 1);
      prisma.subclassFeature.findMany.mockResolvedValue([
        {
          id: 'scf-1',
          name: 'Combat Superiority',
          level: 3,
          description: 'Maneuvers.',
          subclassId: 'sc-1',
          subclass: { id: 'sc-1', name: 'Battle Master', classId: 'cls-1' },
        },
      ]);

      const result = await service.search({ types: ['feature'], parentType: 'subclass' });

      expect(prisma.subclassFeature.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['scf-1'] } },
        include: { subclass: { select: { id: true, name: true, classId: true } } },
      });
      expect(result.data[0]).toEqual({
        kind: 'feature',
        data: {
          id: 'scf-1',
          name: 'Combat Superiority',
          level: 3,
          description: 'Maneuvers.',
          parent: { kind: 'subclass', id: 'sc-1', name: 'Battle Master', classId: 'cls-1' },
        },
      });
    });

    it('returns total from the SQL count query (not from row counts)', async () => {
      mockUnifiedQueryResults([{ source: 'spell', id: 'sp-1' }], 42);
      prisma.spell.findMany.mockResolvedValue([
        {
          id: 'sp-1',
          name: 'X',
          level: 0,
          school: '',
          castingTime: '',
          range: '',
          components: '',
          duration: '',
          description: '',
          classes: [],
          ritual: false,
          concentration: false,
          material: null,
          higherLevels: null,
          source: '',
        },
      ]);

      const result = await service.search({});

      expect(result.total).toBe(42);
      expect(result.lastPage).toBe(Math.ceil(42 / 20));
    });

    it('preserves SQL-given page order across kinds in the response', async () => {
      mockUnifiedQueryResults(
        [
          { source: 'feat', id: 'feat-1' },
          { source: 'spell', id: 'sp-1' },
          { source: 'feature:class', id: 'cf-1' },
        ],
        3
      );
      prisma.spell.findMany.mockResolvedValue([
        {
          id: 'sp-1',
          name: 'Bless',
          level: 1,
          school: '',
          castingTime: '',
          range: '',
          components: '',
          duration: '',
          description: '',
          classes: [],
          ritual: false,
          concentration: false,
          material: null,
          higherLevels: null,
          source: '',
        },
      ]);
      prisma.feat.findMany.mockResolvedValue([
        {
          id: 'feat-1',
          name: 'Alert',
          prerequisite: null,
          description: '',
          benefits: null,
          category: null,
          repeatable: false,
          source: '',
        },
      ]);
      prisma.classFeature.findMany.mockResolvedValue([
        {
          id: 'cf-1',
          name: 'Cunning Action',
          level: 2,
          description: '',
          classId: 'cls-1',
          class: { id: 'cls-1', name: 'Rogue' },
        },
      ]);

      const result = await service.search({});

      expect(result.data.map(h => (h.data as { name: string }).name)).toEqual([
        'Alert',
        'Bless',
        'Cunning Action',
      ]);
    });
  });

  describe('invalidateCache', () => {
    it('calls clear() on the injected cache manager', async () => {
      await service.invalidateCache();
      expect(cache.clear).toHaveBeenCalledTimes(1);
    });
  });

  // ── findFeaturesByIds (unified feature hydration) ────

  describe('findFeaturesByIds', () => {
    beforeEach(() => {
      prisma.classFeature.findMany.mockResolvedValue([]);
      prisma.subclassFeature.findMany.mockResolvedValue([]);
      prisma.raceTrait.findMany.mockResolvedValue([]);
      prisma.backgroundFeature.findMany.mockResolvedValue([]);
    });

    it('returns an empty array for empty input without querying', async () => {
      const result = await service.findFeaturesByIds([]);

      expect(result).toEqual([]);
      expect(prisma.classFeature.findMany).not.toHaveBeenCalled();
      expect(prisma.subclassFeature.findMany).not.toHaveBeenCalled();
      expect(prisma.raceTrait.findMany).not.toHaveBeenCalled();
      expect(prisma.backgroundFeature.findMany).not.toHaveBeenCalled();
    });

    it('resolves ids across all four feature tables into UnifiedFeatureData', async () => {
      prisma.classFeature.findMany.mockResolvedValue([
        {
          id: 'cf-1',
          name: 'Action Surge',
          level: 2,
          description: 'Extra action.',
          classId: 'cls-1',
          class: { id: 'cls-1', name: 'Fighter' },
        },
      ]);
      prisma.subclassFeature.findMany.mockResolvedValue([
        {
          id: 'scf-1',
          name: 'Combat Superiority',
          level: 3,
          description: 'Maneuvers.',
          subclassId: 'sc-1',
          subclass: { id: 'sc-1', name: 'Battle Master', classId: 'cls-1' },
        },
      ]);
      prisma.raceTrait.findMany.mockResolvedValue([
        {
          id: 'rt-1',
          name: 'Darkvision',
          description: 'See in dim light.',
          raceId: 'r-1',
          race: { id: 'r-1', name: 'Elf' },
        },
      ]);
      prisma.backgroundFeature.findMany.mockResolvedValue([
        {
          id: 'bf-1',
          name: 'Shelter of the Faithful',
          description: 'Temple aid.',
          backgroundId: 'b-1',
          background: { id: 'b-1', name: 'Acolyte' },
        },
      ]);

      const ids = ['cf-1', 'scf-1', 'rt-1', 'bf-1'];
      const result = await service.findFeaturesByIds(ids);

      // The id filter survives alongside the parent-visibility scoping VEG-507
      // added; the exact scoping shape is pinned in its own describe above.
      for (const model of [
        prisma.classFeature,
        prisma.subclassFeature,
        prisma.raceTrait,
        prisma.backgroundFeature,
      ]) {
        expect(model.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ id: { in: ids } }) })
        );
      }

      // The subclass parent carries its own class id so a hit can link to the
      // class page the subclass card lives on (VEG-558).
      expect(prisma.subclassFeature.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: { subclass: { select: { id: true, name: true, classId: true } } },
        })
      );

      expect(result).toEqual([
        {
          id: 'cf-1',
          name: 'Action Surge',
          level: 2,
          description: 'Extra action.',
          parent: { kind: 'class', id: 'cls-1', name: 'Fighter' },
        },
        {
          id: 'scf-1',
          name: 'Combat Superiority',
          level: 3,
          description: 'Maneuvers.',
          parent: { kind: 'subclass', id: 'sc-1', name: 'Battle Master', classId: 'cls-1' },
        },
        {
          id: 'rt-1',
          name: 'Darkvision',
          description: 'See in dim light.',
          parent: { kind: 'race', id: 'r-1', name: 'Elf' },
        },
        {
          id: 'bf-1',
          name: 'Shelter of the Faithful',
          description: 'Temple aid.',
          parent: { kind: 'background', id: 'b-1', name: 'Acolyte' },
        },
      ]);
    });

    it('omits level for race traits and background features', async () => {
      prisma.raceTrait.findMany.mockResolvedValue([
        {
          id: 'rt-1',
          name: 'Darkvision',
          description: 'd',
          raceId: 'r-1',
          race: { id: 'r-1', name: 'Elf' },
        },
      ]);

      const result = await service.findFeaturesByIds(['rt-1']);

      expect(result[0].level).toBeUndefined();
    });

    it('skips unknown ids without throwing', async () => {
      const result = await service.findFeaturesByIds(['nope']);
      expect(result).toEqual([]);
    });
  });
});
