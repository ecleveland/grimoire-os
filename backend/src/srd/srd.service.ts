import { Inject, Injectable } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { Spell, Monster, Item, Feat, SrdClass, Prisma } from '../generated/prisma/client';
import { SEARCH_KINDS, type SearchClassHitField, type SearchKind } from '@grimoire-os/shared';
import { PrismaService } from '../prisma/prisma.service';
import { buildPaginatedResponse } from '../common/helpers/paginate';
import { QuerySpellsDto } from './dto/query-spells.dto';
import { QueryMonstersDto } from './dto/query-monsters.dto';
import { QueryItemsDto, SearchItemsDto } from './dto/query-items.dto';
import { QueryFeatsDto } from './dto/query-feats.dto';
import { QueryFeaturesDto, FeatureParentType } from './dto/query-features.dto';
import { QuerySearchDto } from './dto/query-search.dto';
import { ContentAccessService, GLOBAL_CONTENT_SOURCES } from './content-access.service';
import { containsInsensitive, ilikeContains } from '../common/helpers/like';

// Raw-SQL counterpart of ContentAccessService.globalWhere(), for the pg_trgm and
// unified-search queries that build SQL by hand. Pins a content table to the
// global catalog (SRD + admin-published shared), keeping owner-scoped homebrew
// out of the public `/srd/*` responses (VEG-311). The `::text` cast lets the
// enum column compare against the bound string parameters.
const GLOBAL_SOURCE_SQL = Prisma.sql`"contentSource"::text IN (${Prisma.join([
  ...GLOBAL_CONTENT_SOURCES,
])})`;

// Owner-aware raw-SQL counterpart of ContentAccessService.visibleTo() (VEG-293):
// the global catalog plus, for authenticated callers, their own homebrew rows.
function visibleSourceSql(userId?: string): Prisma.Sql {
  if (!userId) return GLOBAL_SOURCE_SQL;
  return Prisma.sql`(${GLOBAL_SOURCE_SQL} OR "createdById" = ${userId})`;
}

// The same predicate, qualified by a table alias. The unqualified form above is
// fine for the flat spell/feat/item sources, where the only table in scope is
// the one being filtered; the feature sources below reach into a parent table
// inside a subquery, where a bare "contentSource" would be ambiguous or — worse,
// since Postgres resolves an unqualified name to the innermost table that has it
// — would silently filter the wrong one.
function aliasedVisibleSourceSql(alias: Prisma.Sql, userId?: string): Prisma.Sql {
  const global = Prisma.sql`${alias}."contentSource"::text IN (${Prisma.join([
    ...GLOBAL_CONTENT_SOURCES,
  ])})`;
  if (!userId) return global;
  return Prisma.sql`(${global} OR ${alias}."createdById" = ${userId})`;
}

// Raw-SQL counterpart of SrdService.visibleFeatureParentWhere (VEG-507).
//
// A feature row carries no contentSource of its own — its tier is its parent's —
// so every query against the four feature tables has to climb to that parent.
// The unified search assembles its sources as `SELECT … FROM <table> <where>`
// fragments UNION ALLed together, so this has to be a WHERE condition rather
// than a JOIN: adding a join would make the outer `"id"` and `"name"` ambiguous
// (the parents have both) and force aliasing every source, feature or not.
// EXISTS keeps the change confined to the one fragment that needs it.
//
// This and the Prisma relation filter are two encodings of one rule, and nothing
// at the type level forces them to agree — a type over string fragments could
// only prove shape, not semantics. So the enforcement is a real database:
// backend/test/db/class-features.db-spec.ts drives both encodings over one
// fixture set covering all four parent types, with absolute per-parent
// assertions rather than only comparing the two totals to each other (two
// encodings broken the same way would still agree). Deleting any one of these
// predicates fails it.
function featureParentVisibilitySql(parent: FeatureParentType, userId?: string): Prisma.Sql | null {
  switch (parent) {
    case 'class':
      return Prisma.sql`EXISTS (
        SELECT 1 FROM "srd_classes" AS p
        WHERE p."id" = "class_features"."classId"
          AND ${aliasedVisibleSourceSql(Prisma.sql`p`, userId)}
      )`;
    // Two hops, matching visibleSubclassWhere: a subclass has its own tier and
    // so does the class it hangs off, and either one being invisible hides the
    // feature. Dropping the second check would leak a shared subclass's features
    // out of a homebrew class nobody else can see.
    case 'subclass':
      return Prisma.sql`EXISTS (
        SELECT 1 FROM "subclasses" AS p
        JOIN "srd_classes" AS gp ON gp."id" = p."classId"
        WHERE p."id" = "subclass_features"."subclassId"
          AND ${aliasedVisibleSourceSql(Prisma.sql`p`, userId)}
          AND ${aliasedVisibleSourceSql(Prisma.sql`gp`, userId)}
      )`;
    case 'background':
      return Prisma.sql`EXISTS (
        SELECT 1 FROM "backgrounds" AS p
        WHERE p."id" = "background_features"."backgroundId"
          AND ${aliasedVisibleSourceSql(Prisma.sql`p`, userId)}
      )`;
    // Race has no contentSource column and no CRUD — every row is seed content,
    // so there is no tier to check. Returning null rather than a tautology keeps
    // an unnecessary subquery out of the plan and makes the absence deliberate
    // rather than an omission.
    case 'race':
      return null;
  }
}

// The two columns every free-text search reads. Named so a builder composes
// `ilikeContains` against them instead of spelling the operator out.
const NAME_COLUMN = Prisma.sql`"name"`;
const DESCRIPTION_COLUMN = Prisma.sql`"description"`;

// Minimum query length that triggers pg_trgm similarity matching. Below this we
// fall back to plain ILIKE substring matching — single-char fuzzy queries return
// too much noise (every word has at least one character of overlap).
const FUZZY_MIN_QUERY_LENGTH = 2;

// Per-entity similarity thresholds. Tune independently if one resource grows
// noisier than another (spells skew long, items skew short, etc.).
const SPELL_FUZZY_THRESHOLD = 0.2;
const MONSTER_FUZZY_THRESHOLD = 0.2;
const ITEM_FUZZY_THRESHOLD = 0.2;

// A feature hit links to the page its parent lives on. Three of the four
// parents have a page of their own, so id and name are enough. A subclass has
// no page: it renders as a card on its class page, so the link needs the class
// id as well as the subclass id for the anchor.
export type UnifiedFeatureParent =
  | { kind: Exclude<FeatureParentType, 'subclass'>; id: string; name: string }
  | { kind: 'subclass'; id: string; name: string; classId: string };

export type UnifiedFeatureData = {
  id: string;
  name: string;
  level?: number;
  description: string;
  parent: UnifiedFeatureParent;
};

// The columns a class search card renders. The rest of the row is the
// multiclassing, spellcasting and equipment JSON, which no hit shows and the
// anonymous cache would hold for 24h per cached page. The annotation is what
// ties this to the shared field list: a key missing or extra fails to compile.
const UNIFIED_CLASS_SELECT: Record<SearchClassHitField, true> = {
  id: true,
  name: true,
  hitDie: true,
  subclassLevel: true,
  description: true,
  contentSource: true,
};

export type UnifiedClassHitData = Pick<SrdClass, SearchClassHitField>;

export type UnifiedSearchHit =
  | { kind: 'spell'; data: Spell }
  | { kind: 'feat'; data: Feat }
  | { kind: 'item'; data: Item }
  | { kind: 'class'; data: UnifiedClassHitData }
  | { kind: 'feature'; data: UnifiedFeatureData };

const CLASS_FEATURE_ORDER = [{ level: 'asc' as const }, { name: 'asc' as const }];
const SUBCLASS_FEATURE_ORDER = [{ level: 'asc' as const }, { name: 'asc' as const }];
const NAME_ORDER = { name: 'asc' as const };
// The sort for every tiered list whose names can repeat. A user's homebrew row
// may share its name with an SRD or shared row (a homebrew "Fighter", a second
// "Life Domain"), and a tie has no defined order: Postgres returns whatever the
// plan produces, so the same list can come back shuffled between loads.
// `contentSource` then `id` makes it total, since `id` is unique.
//
// Do not read a tier preference into the `contentSource` key. Postgres sorts an
// enum by its internal sort order, not alphabetically or by the order in
// schema.prisma. `shared` was appended by a later ALTER TYPE ADD VALUE, so the
// real order is srd, homebrew, shared. Stability is the only property claimed.
//
// One constant for classes and subclasses, so duplicate names in either list
// sort by the same rule.
const TIERED_NAME_ORDER = [
  { name: 'asc' as const },
  { contentSource: 'asc' as const },
  { id: 'asc' as const },
];

// The parent-typed variant of a feature hit: `kind` names the parent table, so
// the parent itself carries no kind. It splits on the same rule as
// UnifiedFeatureParent: a subclass parent adds the class id its page lives on.
type FeatureSearchHit = {
  id: string;
  name: string;
  description: string;
  level?: number;
} & (
  | { kind: Exclude<FeatureParentType, 'subclass'>; parent: { id: string; name: string } }
  | { kind: 'subclass'; parent: { id: string; name: string; classId: string } }
);

// One source per kind, except `feature`, which fans out to one source per
// parent table. Derived from SEARCH_KINDS rather than restated: a sixth kind
// added in shared would otherwise compile here and answer `{ total: 0 }` as
// though nothing matched, since `types` filters against a list this union never
// sees. Written out, it leaves the kind missing from `idsBySource` and from the
// hydrate switch's never default, both of which stop the build.
type UnifiedSourceTag = Exclude<SearchKind, 'feature'> | `feature:${FeatureParentType}`;

type UnifiedSource = {
  tag: UnifiedSourceTag;
  table: Prisma.Sql;
  whereSql: Prisma.Sql;
};

type UnifiedIdRow = { source: UnifiedSourceTag; id: string };

const FEATURE_TABLE: Record<FeatureParentType, Prisma.Sql> = {
  class: Prisma.sql`"class_features"`,
  subclass: Prisma.sql`"subclass_features"`,
  race: Prisma.sql`"race_traits"`,
  background: Prisma.sql`"background_features"`,
};

const FEATURE_PARENT_COLUMN: Record<FeatureParentType, Prisma.Sql> = {
  class: Prisma.sql`"classId"`,
  subclass: Prisma.sql`"subclassId"`,
  race: Prisma.sql`"raceId"`,
  background: Prisma.sql`"backgroundId"`,
};

const FEATURE_TAG: Record<FeatureParentType, UnifiedSourceTag> = {
  class: 'feature:class',
  subclass: 'feature:subclass',
  race: 'feature:race',
  background: 'feature:background',
};

const ALL_FEATURE_PARENTS: FeatureParentType[] = ['class', 'subclass', 'race', 'background'];

function joinWhere(conditions: Prisma.Sql[]): Prisma.Sql {
  if (conditions.length === 0) return Prisma.empty;
  return Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`;
}

function shouldUseFuzzy(q?: string): q is string {
  return typeof q === 'string' && q.length >= FUZZY_MIN_QUERY_LENGTH;
}

// Builds a fuzzy text-match condition that combines case-insensitive substring
// matching (so exact matches always qualify) with pg_trgm similarity (so typos
// and partial fragments still match). The matching CASE expression mirrors the
// branches so substring hits score 1.0 / 0.9 and similarity hits fall below.
//
// The substring halves are patterns and the similarity halves are plain text, so
// only the former is escaped. `ilikeContains` carries that escaping; escaping the
// similarity arguments too would change the trigrams a score is computed from and
// break the exact-match branch below.
function buildFuzzyMatchSql(query: string, threshold: number): Prisma.Sql {
  return Prisma.sql`(
    ${ilikeContains(NAME_COLUMN, query)}
    OR ${ilikeContains(DESCRIPTION_COLUMN, query)}
    OR similarity("name", ${query}) >= ${threshold}
    OR similarity(coalesce("description", ''), ${query}) >= ${threshold}
  )`;
}

function buildFuzzyScoreSql(query: string): Prisma.Sql {
  return Prisma.sql`CASE
    WHEN LOWER("name") = LOWER(${query}) THEN 2.0
    WHEN ${ilikeContains(NAME_COLUMN, query)} THEN 1.0
    WHEN ${ilikeContains(DESCRIPTION_COLUMN, query)} THEN 0.9
    ELSE GREATEST(
      similarity("name", ${query}),
      similarity(coalesce("description", ''), ${query})
    )
  END`;
}

@Injectable()
export class SrdService {
  constructor(
    private prisma: PrismaService,
    private contentAccess: ContentAccessService,
    @Inject(CACHE_MANAGER) private cache: Cache
  ) {}

  async invalidateCache(): Promise<void> {
    await this.cache.clear();
  }

  // ── Spells ──────────────────────────────────────────

  // Spell reads take an optional userId (VEG-294): authenticated callers see
  // the global catalog plus their own homebrew; anonymous callers see only the
  // catalog. The visibility fragment can itself be an OR, so a free-text query
  // joins it under AND instead of clobbering it.
  async searchSpells(dto: QuerySpellsDto, userId?: string) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;

    if (shouldUseFuzzy(dto.q)) {
      return this.fuzzySearchSpells(dto, dto.q, page, limit, userId);
    }

    const visible = this.contentAccess.visibleTo(userId);
    const where: Record<string, unknown> = dto.q
      ? {
          AND: [
            { ...visible },
            {
              OR: [
                { name: containsInsensitive(dto.q) },
                { description: containsInsensitive(dto.q) },
              ],
            },
          ],
        }
      : { ...visible };
    if (dto.class) where.classes = { has: dto.class };
    // `maxLevel` is an inclusive upper bound. It joins `level` in one filter
    // object when both are sent, so neither replaces the other.
    if (dto.maxLevel !== undefined) {
      where.level =
        dto.level !== undefined ? { equals: dto.level, lte: dto.maxLevel } : { lte: dto.maxLevel };
    } else if (dto.level !== undefined) {
      where.level = dto.level;
    }
    if (dto.school) where.school = dto.school;

    const [data, total] = await Promise.all([
      this.prisma.spell.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.spell.count({ where }),
    ]);

    return buildPaginatedResponse(data, total, page, limit);
  }

  private async fuzzySearchSpells(
    dto: QuerySpellsDto,
    q: string,
    page: number,
    limit: number,
    userId?: string
  ) {
    const conds: Prisma.Sql[] = [
      visibleSourceSql(userId),
      buildFuzzyMatchSql(q, SPELL_FUZZY_THRESHOLD),
    ];
    if (dto.class) conds.push(Prisma.sql`${dto.class} = ANY("classes")`);
    if (dto.level !== undefined) conds.push(Prisma.sql`"level" = ${dto.level}`);
    if (dto.maxLevel !== undefined) conds.push(Prisma.sql`"level" <= ${dto.maxLevel}`);
    if (dto.school) conds.push(Prisma.sql`"school" = ${dto.school}`);
    const whereSql = joinWhere(conds);
    const score = buildFuzzyScoreSql(q);
    const offset = (page - 1) * limit;

    const [data, countRows] = await Promise.all([
      this.prisma.$queryRaw<Spell[]>(
        Prisma.sql`SELECT * FROM "spells" ${whereSql} ORDER BY ${score} DESC, "name" ASC LIMIT ${limit} OFFSET ${offset}`
      ),
      this.prisma.$queryRaw<{ total: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS total FROM "spells" ${whereSql}`
      ),
    ]);

    const total = Number(countRows[0]?.total ?? 0);
    return buildPaginatedResponse(data, total, page, limit);
  }

  async findSpell(id: string, userId?: string) {
    return this.prisma.spell.findFirst({
      where: { id, ...this.contentAccess.visibleTo(userId) },
    });
  }

  // ── Monsters ────────────────────────────────────────

  // Monster reads take an optional userId (VEG-293): authenticated callers see
  // the global catalog plus their own homebrew; anonymous callers see only the
  // catalog. The visibility fragment can itself be an OR, so a free-text query
  // joins it under AND instead of clobbering it.
  async searchMonsters(dto: QueryMonstersDto, userId?: string) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;

    if (shouldUseFuzzy(dto.q)) {
      return this.fuzzySearchMonsters(dto, dto.q, page, limit, userId);
    }

    const visible = this.contentAccess.visibleTo(userId);
    const where: Record<string, unknown> = dto.q
      ? {
          AND: [
            { ...visible },
            {
              OR: [
                { name: containsInsensitive(dto.q) },
                { description: containsInsensitive(dto.q) },
              ],
            },
          ],
        }
      : { ...visible };
    if (dto.type) where.type = dto.type;
    if (dto.cr) where.challengeRating = parseFloat(dto.cr);
    if (dto.size) where.size = dto.size;
    if (dto.minCr || dto.maxCr) {
      where.challengeRating = {
        ...(dto.minCr ? { gte: parseFloat(dto.minCr) } : {}),
        ...(dto.maxCr ? { lte: parseFloat(dto.maxCr) } : {}),
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.monster.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.monster.count({ where }),
    ]);

    return buildPaginatedResponse(data, total, page, limit);
  }

  private async fuzzySearchMonsters(
    dto: QueryMonstersDto,
    q: string,
    page: number,
    limit: number,
    userId?: string
  ) {
    const conds: Prisma.Sql[] = [
      visibleSourceSql(userId),
      buildFuzzyMatchSql(q, MONSTER_FUZZY_THRESHOLD),
    ];
    if (dto.type) conds.push(Prisma.sql`"type" = ${dto.type}`);
    if (dto.size) conds.push(Prisma.sql`"size" = ${dto.size}`);
    if (dto.cr) conds.push(Prisma.sql`"challengeRating" = ${parseFloat(dto.cr)}`);
    if (dto.minCr) conds.push(Prisma.sql`"challengeRating" >= ${parseFloat(dto.minCr)}`);
    if (dto.maxCr) conds.push(Prisma.sql`"challengeRating" <= ${parseFloat(dto.maxCr)}`);
    const whereSql = joinWhere(conds);
    const score = buildFuzzyScoreSql(q);
    const offset = (page - 1) * limit;

    const [data, countRows] = await Promise.all([
      this.prisma.$queryRaw<Monster[]>(
        Prisma.sql`SELECT * FROM "monsters" ${whereSql} ORDER BY ${score} DESC, "name" ASC LIMIT ${limit} OFFSET ${offset}`
      ),
      this.prisma.$queryRaw<{ total: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS total FROM "monsters" ${whereSql}`
      ),
    ]);

    const total = Number(countRows[0]?.total ?? 0);
    return buildPaginatedResponse(data, total, page, limit);
  }

  async findMonster(id: string, userId?: string) {
    return this.prisma.monster.findFirst({
      where: { id, ...this.contentAccess.visibleTo(userId) },
    });
  }

  // ── Items ───────────────────────────────────────────

  // Item reads take an optional userId (VEG-296): authenticated callers see
  // the global catalog plus their own homebrew; anonymous callers see only the
  // catalog. The visibility fragment can itself be an OR, so a free-text query
  // joins it under AND instead of clobbering it.
  async searchItems(dto: SearchItemsDto, userId?: string) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;
    // tier=global narrows an authenticated read to the srd + shared catalog,
    // the same scope an anonymous caller gets. Pickers that feed a write
    // validated against that tier ask for it so they never offer a row the
    // save would refuse.
    const scopeUserId = dto.tier === 'global' ? undefined : userId;

    if (shouldUseFuzzy(dto.q)) {
      return this.fuzzySearchItems(dto, dto.q, page, limit, scopeUserId);
    }

    const visible = this.contentAccess.visibleTo(scopeUserId);
    const where: Record<string, unknown> = dto.q
      ? {
          AND: [
            { ...visible },
            {
              OR: [
                { name: containsInsensitive(dto.q) },
                { description: containsInsensitive(dto.q) },
              ],
            },
          ],
        }
      : { ...visible };
    if (dto.category) where.category = dto.category;
    if (dto.rarity) where.rarity = dto.rarity;
    if (dto.isMagic !== undefined) where.isMagic = dto.isMagic === 'true';

    const [data, total] = await Promise.all([
      this.prisma.item.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.item.count({ where }),
    ]);

    return buildPaginatedResponse(data, total, page, limit);
  }

  private async fuzzySearchItems(
    dto: QueryItemsDto,
    q: string,
    page: number,
    limit: number,
    userId?: string
  ) {
    const conds: Prisma.Sql[] = [
      visibleSourceSql(userId),
      buildFuzzyMatchSql(q, ITEM_FUZZY_THRESHOLD),
    ];
    if (dto.category) conds.push(Prisma.sql`"category" = ${dto.category}`);
    if (dto.rarity) conds.push(Prisma.sql`"rarity" = ${dto.rarity}`);
    if (dto.isMagic !== undefined) conds.push(Prisma.sql`"isMagic" = ${dto.isMagic === 'true'}`);
    const whereSql = joinWhere(conds);
    const score = buildFuzzyScoreSql(q);
    const offset = (page - 1) * limit;

    const [data, countRows] = await Promise.all([
      this.prisma.$queryRaw<Item[]>(
        Prisma.sql`SELECT * FROM "items" ${whereSql} ORDER BY ${score} DESC, "name" ASC LIMIT ${limit} OFFSET ${offset}`
      ),
      this.prisma.$queryRaw<{ total: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS total FROM "items" ${whereSql}`
      ),
    ]);

    const total = Number(countRows[0]?.total ?? 0);
    return buildPaginatedResponse(data, total, page, limit);
  }

  // Equipment packs resolve their bundle contents to real catalog rows
  // (VEG-308); `contents` is present on the response only when non-empty.
  async findItem(id: string, userId?: string) {
    const item = await this.prisma.item.findFirst({
      where: { id, ...this.contentAccess.visibleTo(userId) },
      include: {
        bundleContents: {
          include: { component: { select: { id: true, name: true } } },
          orderBy: { component: { name: 'asc' } },
        },
      },
    });
    if (!item) return null;
    const { bundleContents, ...rest } = item;
    if (bundleContents.length === 0) return rest;
    return {
      ...rest,
      contents: bundleContents.map(e => ({
        itemId: e.component.id,
        name: e.component.name,
        quantity: e.quantity,
      })),
    };
  }

  // ── Classes ─────────────────────────────────────────

  // Tiered since VEG-505: the response now varies per caller, which is why the
  // class routes moved off SrdController's blanket URL-keyed cache and onto
  // ClassesController's AnonymousCacheInterceptor. Since VEG-506 shipped, users
  // really can add rows here, so callers no longer all see the same catalog.
  //
  // The sort carries a tiebreak past `name` (VEG-524). Once VEG-506 let a user
  // own a homebrew "Fighter" beside the SRD one, a name-only sort left the two
  // tied, and a tie has no defined order — Postgres returns whatever the plan
  // produces, so a client picking the first match could resolve the same
  // character differently between loads. TIERED_NAME_ORDER, which explains its
  // keys, makes that stable. This does not make the name
  // unambiguous — only the character's stored `classId` does that — it just
  // stops the ambiguity being intermittent.
  //
  // VEG-528 deleted the tier preference loadClassData used to apply. An
  // ambiguous name now resolves to nothing on both sides rather than to a
  // guessed tier, so a character's stored `classId` is the only thing that
  // picks between duplicate names.
  async findAllClasses(userId?: string) {
    return this.prisma.srdClass.findMany({
      where: { ...this.contentAccess.visibleTo(userId) },
      orderBy: TIERED_NAME_ORDER,
      include: { features: { orderBy: CLASS_FEATURE_ORDER } },
    });
  }

  // findFirst, not findUnique: the visibility fragment is not part of any
  // unique key. The confidentiality property is that a row the caller cannot
  // see is indistinguishable from one that does not exist — both return null,
  // so nothing confirms the row is there. (Null serialises as 200 with an empty
  // body, not 404; findBackground has the same shape.)
  async findClass(id: string, userId?: string) {
    return this.prisma.srdClass.findFirst({
      where: { id, ...this.contentAccess.visibleTo(userId) },
      include: {
        // The nested include is its own read path. Scoping only the class row
        // would return every user's homebrew subclass of an SRD class to
        // everyone — the parent check `visibleSubclassWhere` adds elsewhere is
        // redundant here, since the parent is the row being fetched and is
        // already scoped by the `where` above.
        subclasses: {
          where: { ...this.contentAccess.visibleTo(userId) },
          // The class page renders this list, and each card can carry its
          // owner's Edit and Delete. A name-only sort leaves two same-named
          // subclasses tied, so those controls could move between loads.
          orderBy: TIERED_NAME_ORDER,
          include: { features: { orderBy: SUBCLASS_FEATURE_ORDER } },
        },
        features: { orderBy: CLASS_FEATURE_ORDER },
      },
    });
  }

  // ── Races ───────────────────────────────────────────

  async findAllRaces() {
    return this.prisma.race.findMany({
      orderBy: { name: 'asc' },
      include: { traits: { orderBy: NAME_ORDER } },
    });
  }

  async findRace(id: string) {
    return this.prisma.race.findUnique({
      where: { id },
      include: {
        subraces: true,
        traits: { orderBy: NAME_ORDER },
      },
    });
  }

  // ── Subclasses ──────────────────────────────────────

  // A subclass is only as visible as its parent class (VEG-505). Scoping the
  // subclass row alone would expose a homebrew subclass hanging off a class the
  // caller cannot see — and once VEG-509 lets a user attach a subclass to any
  // class visible to *them*, the parent check is what stops that subclass
  // leaking back to everyone who can see the parent.
  private visibleSubclassWhere(userId?: string): Prisma.SubclassWhereInput {
    const visible = this.contentAccess.visibleTo(userId);
    return { ...visible, srdClass: { is: visible } };
  }

  async searchSubclasses(classId?: string, userId?: string) {
    // Typed, not Record<string, unknown>: this fragment IS the subclass
    // visibility boundary, and a misspelled `srdClass` relation key would
    // silently delete the parent check. Note the annotation cannot catch a
    // later `where.OR = [...]` clobbering the visibility fragment — a free-text
    // filter added here must nest under `AND`, as every sibling search does.
    const where: Prisma.SubclassWhereInput = this.visibleSubclassWhere(userId);
    if (classId) where.classId = classId;
    return this.prisma.subclass.findMany({
      where,
      orderBy: TIERED_NAME_ORDER,
      include: { features: { orderBy: SUBCLASS_FEATURE_ORDER } },
    });
  }

  async findSubclass(id: string, userId?: string) {
    return this.prisma.subclass.findFirst({
      where: { id, ...this.visibleSubclassWhere(userId) },
      include: { features: { orderBy: SUBCLASS_FEATURE_ORDER } },
    });
  }

  // ── Subraces ────────────────────────────────────────

  async searchSubraces(raceId?: string) {
    const where: Record<string, unknown> = {};
    if (raceId) where.raceId = raceId;
    return this.prisma.subrace.findMany({ where, orderBy: { name: 'asc' } });
  }

  async findSubrace(id: string) {
    return this.prisma.subrace.findUnique({ where: { id } });
  }

  // ── Backgrounds ─────────────────────────────────────

  // Backgrounds are tier-scoped like feats (VEG-431): anonymous callers see the
  // global catalog, an authenticated caller's own homebrew rides along. The
  // response deliberately stays a bare (unpaginated) array — the catalog is a
  // small closed set and the builder/editor pickers are typed against it.
  async searchBackgrounds(query?: string, userId?: string) {
    const visible = this.contentAccess.visibleTo(userId);
    const where: Record<string, unknown> = query
      ? {
          AND: [
            { ...visible },
            {
              OR: [
                { name: containsInsensitive(query) },
                { description: containsInsensitive(query) },
              ],
            },
          ],
        }
      : { ...visible };
    return this.prisma.background.findMany({
      where,
      orderBy: { name: 'asc' },
      // The list cards render the same body as the background page, so this
      // include matches findBackground's. Feature rows are a handful per
      // background across a small closed catalog.
      include: {
        features: { orderBy: NAME_ORDER },
        originFeat: { select: { id: true, name: true } },
      },
    });
  }

  async findBackground(id: string, userId?: string) {
    // findFirst (not findUnique) so an out-of-visibility id resolves to null —
    // another user's homebrew background must not leak its existence.
    return this.prisma.background.findFirst({
      where: { id, ...this.contentAccess.visibleTo(userId) },
      include: {
        features: { orderBy: NAME_ORDER },
        originFeat: { select: { id: true, name: true } },
      },
    });
  }

  // ── Features (cross-parent search) ──────────────────

  /**
   * Where-fragment restricting a feature table to rows whose parent the caller
   * may read (VEG-507).
   *
   * A feature row has no `contentSource` of its own; its tier is its parent's.
   * Every one of these tables is therefore only as scoped as the join it carries,
   * and a query without one hands a homebrew class's features to every user —
   * the VEG-335 leak in a new place.
   *
   * Each branch's literal is annotated with that table's generated
   * `*WhereInput`, so a misspelled relation key (`clas`, `subClass`) is an
   * excess-property error rather than a silently-deleted check — the failure
   * mode VEG-505 hit and fixed the same way on `visibleSubclassWhere`. The
   * annotations sit on the locals because one function serves four tables and
   * there is no single honest return type to declare, not because a declared
   * return type would fail to check: it checks a returned object literal
   * identically. `Record<string, unknown>` is the widening the four kinds force,
   * and it costs nothing downstream, since every caller spreads the result into
   * a `where` that Prisma accepts.
   *
   * The slip this does NOT catch is a wrong tag rather than a wrong spelling.
   * Passing `'subclass'` in the class branch is caught, because Prisma brands
   * its filters per model. Passing `'race'` returns `{}`, which is assignable to
   * every `WhereInput`, compiles silently, and hands every homebrew feature to
   * everyone. Only `backend/test/db/class-features.db-spec.ts` catches that.
   *
   * The raw-SQL counterpart is `featureParentVisibilitySql` at the top of this
   * file; the two must agree, and backend/test/db drives both.
   */
  private visibleFeatureParentWhere(
    kind: FeatureParentType,
    userId?: string
  ): Record<string, unknown> {
    switch (kind) {
      case 'class': {
        const where: Prisma.ClassFeatureWhereInput = {
          class: { is: this.contentAccess.visibleTo(userId) },
        };
        return where;
      }
      case 'subclass': {
        const where: Prisma.SubclassFeatureWhereInput = {
          subclass: { is: this.visibleSubclassWhere(userId) },
        };
        return where;
      }
      case 'background': {
        const where: Prisma.BackgroundFeatureWhereInput = {
          background: { is: this.contentAccess.visibleTo(userId) },
        };
        return where;
      }
      // Race carries no contentSource and has no CRUD: every row is seed
      // content, so there is nothing to scope. Empty on purpose, not by
      // oversight — see the matching branch in featureParentVisibilitySql.
      case 'race':
        return {};
    }
  }

  async searchFeatures(dto: QueryFeaturesDto, userId?: string) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;
    const types: FeatureParentType[] = dto.parentType
      ? [dto.parentType]
      : ['class', 'subclass', 'race', 'background'];

    const nameFilter = dto.q ? { name: containsInsensitive(dto.q) } : {};

    const queries = await Promise.all(
      types.map(type => this.queryFeatureTable(type, nameFilter, dto.parentId, userId))
    );

    const allHits: FeatureSearchHit[] = queries.flatMap(q => q.hits);
    const total = queries.reduce((sum, q) => sum + q.total, 0);

    // Sorted by name, then broken by id. The tiebreak is not decoration: this
    // sorts the whole result set in memory and then slices a page out of it, so
    // rows that compare equal are ordered by whatever Postgres happened to
    // return. Before VEG-507 a name tie inside one class was impossible
    // (`@@unique([classId, name])`); widening that key makes ties the normal
    // case, because Ability Score Improvement recurs at 4, 8, 12, 16 and 19. An
    // unbroken tie means the page boundary moves with physical row order, so a
    // row can be served on two pages or on none — and the new parent EXISTS
    // filter is exactly the kind of change that flips the plan and reorders the
    // tie group. `id` is unique across every feature table, so the order is
    // total.
    allHits.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const start = (page - 1) * limit;
    const data = allHits.slice(start, start + limit);

    return buildPaginatedResponse(data, total, page, limit);
  }

  // `where` is shared between the findMany and the count in every branch below,
  // deliberately: computing them apart is how a scoped page ends up with an
  // unscoped total, which both breaks the pager and discloses that rows the
  // caller cannot see exist.
  //
  // Each is annotated because the visibility fragment spreads in as
  // `Record<string, unknown>` (see `visibleFeatureParentWhere`), which would
  // otherwise widen the whole literal and leave `classId`, `subclassId`,
  // `raceId` and `backgroundId` as unchecked strings.
  private async queryFeatureTable(
    kind: FeatureParentType,
    nameFilter: Record<string, unknown>,
    parentId: string | undefined,
    userId?: string
  ): Promise<{ hits: FeatureSearchHit[]; total: number }> {
    if (kind === 'class') {
      const where: Prisma.ClassFeatureWhereInput = {
        ...nameFilter,
        ...(parentId ? { classId: parentId } : {}),
        ...this.visibleFeatureParentWhere('class', userId),
      };
      const [rows, total] = await Promise.all([
        this.prisma.classFeature.findMany({
          where,
          include: { class: { select: { id: true, name: true } } },
        }),
        this.prisma.classFeature.count({ where }),
      ]);
      return {
        total,
        hits: rows.map(r => ({
          kind: 'class' as const,
          id: r.id,
          name: r.name,
          description: r.description,
          level: r.level,
          parent: { id: r.class.id, name: r.class.name },
        })),
      };
    }
    if (kind === 'subclass') {
      const where: Prisma.SubclassFeatureWhereInput = {
        ...nameFilter,
        ...(parentId ? { subclassId: parentId } : {}),
        ...this.visibleFeatureParentWhere('subclass', userId),
      };
      const [rows, total] = await Promise.all([
        this.prisma.subclassFeature.findMany({
          where,
          include: { subclass: { select: { id: true, name: true, classId: true } } },
        }),
        this.prisma.subclassFeature.count({ where }),
      ]);
      return {
        total,
        hits: rows.map(r => ({
          kind: 'subclass' as const,
          id: r.id,
          name: r.name,
          description: r.description,
          level: r.level,
          parent: {
            id: r.subclass.id,
            name: r.subclass.name,
            classId: r.subclass.classId,
          },
        })),
      };
    }
    if (kind === 'race') {
      const where: Prisma.RaceTraitWhereInput = {
        ...nameFilter,
        ...(parentId ? { raceId: parentId } : {}),
        ...this.visibleFeatureParentWhere('race', userId),
      };
      const [rows, total] = await Promise.all([
        this.prisma.raceTrait.findMany({
          where,
          include: { race: { select: { id: true, name: true } } },
        }),
        this.prisma.raceTrait.count({ where }),
      ]);
      return {
        total,
        hits: rows.map(r => ({
          kind: 'race' as const,
          id: r.id,
          name: r.name,
          description: r.description,
          parent: { id: r.race.id, name: r.race.name },
        })),
      };
    }
    // background
    const where: Prisma.BackgroundFeatureWhereInput = {
      ...nameFilter,
      ...(parentId ? { backgroundId: parentId } : {}),
      ...this.visibleFeatureParentWhere('background', userId),
    };
    const [rows, total] = await Promise.all([
      this.prisma.backgroundFeature.findMany({
        where,
        include: { background: { select: { id: true, name: true } } },
      }),
      this.prisma.backgroundFeature.count({ where }),
    ]);
    return {
      total,
      hits: rows.map(r => ({
        kind: 'background' as const,
        id: r.id,
        name: r.name,
        description: r.description,
        parent: { id: r.background.id, name: r.background.name },
      })),
    };
  }

  // ── Feature hydration by id (unified across the four feature tables) ──
  //
  // Resolves bare feature ids — no parent kind attached — by probing all four
  // feature tables in parallel. Used by the printable-cards batch endpoint,
  // whose clients only hold { type: 'feature', id } pairs. Unknown ids simply
  // produce no row. Results are ordered class → subclass → race → background,
  // matching the unified-search source order; callers needing request order
  // re-sort by id.
  //
  // Scoped to the caller's visibility (VEG-507). This endpoint hydrates by
  // client-supplied id, so the id alone cannot be trusted to be one the caller
  // was ever shown — an id out of visibility must resolve to nothing, exactly as
  // hydrateBackgrounds already does (VEG-311/331). An id that scopes out is
  // indistinguishable from one that never existed, which is the point.

  async findFeaturesByIds(ids: string[], userId?: string): Promise<UnifiedFeatureData[]> {
    if (ids.length === 0) return [];

    const byId = { id: { in: ids } };
    const [classFeatures, subclassFeatures, raceTraits, backgroundFeatures] = await Promise.all([
      this.prisma.classFeature.findMany({
        where: { ...byId, ...this.visibleFeatureParentWhere('class', userId) },
        include: { class: { select: { id: true, name: true } } },
      }),
      this.prisma.subclassFeature.findMany({
        where: { ...byId, ...this.visibleFeatureParentWhere('subclass', userId) },
        include: { subclass: { select: { id: true, name: true, classId: true } } },
      }),
      this.prisma.raceTrait.findMany({
        where: { ...byId, ...this.visibleFeatureParentWhere('race', userId) },
        include: { race: { select: { id: true, name: true } } },
      }),
      this.prisma.backgroundFeature.findMany({
        where: { ...byId, ...this.visibleFeatureParentWhere('background', userId) },
        include: { background: { select: { id: true, name: true } } },
      }),
    ]);

    return [
      ...classFeatures.map(r => ({
        id: r.id,
        name: r.name,
        level: r.level,
        description: r.description,
        parent: { kind: 'class' as const, id: r.class.id, name: r.class.name },
      })),
      ...subclassFeatures.map(r => ({
        id: r.id,
        name: r.name,
        level: r.level,
        description: r.description,
        parent: {
          kind: 'subclass' as const,
          id: r.subclass.id,
          name: r.subclass.name,
          classId: r.subclass.classId,
        },
      })),
      ...raceTraits.map(r => ({
        id: r.id,
        name: r.name,
        description: r.description,
        parent: { kind: 'race' as const, id: r.race.id, name: r.race.name },
      })),
      ...backgroundFeatures.map(r => ({
        id: r.id,
        name: r.name,
        description: r.description,
        parent: { kind: 'background' as const, id: r.background.id, name: r.background.name },
      })),
    ];
  }

  // ── Feats ───────────────────────────────────────────

  // Feat reads take an optional userId (VEG-295): authenticated callers see
  // the global catalog plus their own homebrew; anonymous callers see only the
  // catalog. The visibility fragment can itself be an OR, so a free-text query
  // joins it under AND instead of clobbering it.
  async searchFeats(dto: QueryFeatsDto, userId?: string) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;

    const visible = this.contentAccess.visibleTo(userId);
    const where: Record<string, unknown> = dto.q
      ? {
          AND: [
            { ...visible },
            {
              OR: [
                { name: containsInsensitive(dto.q) },
                { description: containsInsensitive(dto.q) },
              ],
            },
          ],
        }
      : { ...visible };
    if (dto.category) where.category = dto.category;
    if (dto.hasPrerequisite === 'true') where.prerequisite = { not: null };
    else if (dto.hasPrerequisite === 'false') where.prerequisite = null;
    if (dto.repeatable === 'true') where.repeatable = true;
    else if (dto.repeatable === 'false') where.repeatable = false;

    const [data, total] = await Promise.all([
      this.prisma.feat.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.feat.count({ where }),
    ]);

    return buildPaginatedResponse(data, total, page, limit);
  }

  async findFeat(id: string, userId?: string) {
    return this.prisma.feat.findFirst({
      where: { id, ...this.contentAccess.visibleTo(userId) },
    });
  }

  // ── Conditions ──────────────────────────────────────

  async findAllConditions() {
    return this.prisma.condition.findMany({ orderBy: { name: 'asc' } });
  }

  async findCondition(id: string) {
    return this.prisma.condition.findUnique({ where: { id } });
  }

  // ── Skills ──────────────────────────────────────────

  async searchSkills(ability?: string) {
    const where: Record<string, unknown> = {};
    if (ability) where.ability = ability;
    return this.prisma.skill.findMany({ where, orderBy: { name: 'asc' } });
  }

  async findSkill(id: string) {
    return this.prisma.skill.findUnique({ where: { id } });
  }

  // ── Languages ───────────────────────────────────────

  async searchLanguages(type?: string) {
    const where: Record<string, unknown> = {};
    if (type) where.type = type;
    return this.prisma.language.findMany({ where, orderBy: { name: 'asc' } });
  }

  async findLanguage(id: string) {
    return this.prisma.language.findUnique({ where: { id } });
  }

  // ── Game Rules ─────────────────────────────────────

  async findAllRules() {
    return this.prisma.gameRule.findMany({
      orderBy: [{ category: 'asc' }, { key: 'asc' }],
    });
  }

  async findRulesByCategory(category: string) {
    return this.prisma.gameRule.findMany({
      where: { category },
      orderBy: { key: 'asc' },
    });
  }

  // ── Unified search (spells + feats + items + classes + features) ──────
  //
  // Pagination happens at the SQL layer via UNION ALL + LIMIT/OFFSET so that
  // the catalog never has to be loaded into Node memory to slice a single page.
  // The flow is:
  //   1) UNION ALL across enabled sources, projecting only (source, id, name).
  //   2) Order by name, page with LIMIT/OFFSET — returns at most `limit` rows.
  //   3) Sum-of-counts query for the grand total.
  //   4) Hydrate full payloads by primary key per source.

  // Takes an optional userId (VEG-294/295/296): the spell, feat, and item
  // sources widen to the caller's own homebrew. Feature sources do too, as of
  // VEG-507: a feature row still carries no tier of its own, but it inherits its
  // parent's, so each feature source gates on an EXISTS against a
  // visibility-scoped parent. Race traits are the exception — Race is untiered,
  // so that source carries no gate.
  async search(dto: QuerySearchDto, userId?: string) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;
    const offset = (page - 1) * limit;
    const types: SearchKind[] = dto.types?.length ? dto.types : [...SEARCH_KINDS];

    const sources = this.buildUnifiedSources(dto, types, userId);
    if (sources.length === 0) {
      return buildPaginatedResponse<UnifiedSearchHit>([], 0, page, limit);
    }

    const idSelectParts = sources.map(
      s => Prisma.sql`SELECT ${s.tag}::text AS source, "id", "name" FROM ${s.table} ${s.whereSql}`
    );
    const idQuery = Prisma.sql`SELECT source, id FROM (${Prisma.join(
      idSelectParts,
      ' UNION ALL '
    )}) AS u ORDER BY name ASC, source ASC, id ASC LIMIT ${limit} OFFSET ${offset}`;

    const countSelectParts = sources.map(
      s => Prisma.sql`SELECT COUNT(*)::int AS n FROM ${s.table} ${s.whereSql}`
    );
    const countQuery = Prisma.sql`SELECT COALESCE(SUM(n), 0)::int AS total FROM (${Prisma.join(
      countSelectParts,
      ' UNION ALL '
    )}) AS c`;

    const [idRows, countRows] = await Promise.all([
      this.prisma.$queryRaw<UnifiedIdRow[]>(idQuery),
      this.prisma.$queryRaw<{ total: number | null }[]>(countQuery),
    ]);
    const total = Number(countRows[0]?.total ?? 0);

    const data = await this.hydrateUnifiedHits(idRows);

    return buildPaginatedResponse<UnifiedSearchHit>(data, total, page, limit);
  }

  private buildUnifiedSources(
    dto: QuerySearchDto,
    types: SearchKind[],
    userId?: string
  ): UnifiedSource[] {
    const sources: UnifiedSource[] = [];
    if (types.includes('spell')) {
      sources.push({
        tag: 'spell',
        table: Prisma.sql`"spells"`,
        whereSql: this.buildSpellWhereSql(dto, userId),
      });
    }
    if (types.includes('feat')) {
      sources.push({
        tag: 'feat',
        table: Prisma.sql`"feats"`,
        whereSql: this.buildFeatWhereSql(dto, userId),
      });
    }
    if (types.includes('item')) {
      sources.push({
        tag: 'item',
        table: Prisma.sql`"items"`,
        whereSql: this.buildItemWhereSql(dto, userId),
      });
    }
    if (types.includes('class')) {
      sources.push({
        tag: 'class',
        table: Prisma.sql`"srd_classes"`,
        whereSql: this.buildClassWhereSql(dto, userId),
      });
    }
    if (types.includes('feature')) {
      const parents = dto.parentType ? [dto.parentType] : ALL_FEATURE_PARENTS;
      for (const parent of parents) {
        sources.push({
          tag: FEATURE_TAG[parent],
          table: FEATURE_TABLE[parent],
          whereSql: this.buildFeatureWhereSql(dto, parent, userId),
        });
      }
    }
    return sources;
  }

  private buildTextMatchSql(query: string): Prisma.Sql {
    return Prisma.sql`(${ilikeContains(NAME_COLUMN, query)} OR ${ilikeContains(DESCRIPTION_COLUMN, query)})`;
  }

  private buildSpellWhereSql(dto: QuerySearchDto, userId?: string): Prisma.Sql {
    const conds: Prisma.Sql[] = [visibleSourceSql(userId)];
    if (dto.q) conds.push(this.buildTextMatchSql(dto.q));
    if (dto.class) conds.push(Prisma.sql`${dto.class} = ANY("classes")`);
    if (dto.level !== undefined) conds.push(Prisma.sql`"level" = ${dto.level}`);
    if (dto.school) conds.push(Prisma.sql`"school" = ${dto.school}`);
    return joinWhere(conds);
  }

  private buildFeatWhereSql(dto: QuerySearchDto, userId?: string): Prisma.Sql {
    const conds: Prisma.Sql[] = [visibleSourceSql(userId)];
    if (dto.q) conds.push(this.buildTextMatchSql(dto.q));
    if (dto.hasPrerequisite === 'true') conds.push(Prisma.sql`"prerequisite" IS NOT NULL`);
    else if (dto.hasPrerequisite === 'false') conds.push(Prisma.sql`"prerequisite" IS NULL`);
    if (dto.category) conds.push(Prisma.sql`"category" = ${dto.category}`);
    if (dto.repeatable === 'true') conds.push(Prisma.sql`"repeatable" = TRUE`);
    else if (dto.repeatable === 'false') conds.push(Prisma.sql`"repeatable" = FALSE`);
    return joinWhere(conds);
  }

  // `category` is shared between the feat and item sources (the client only
  // sends sub-filters when a single kind is selected); feat and item category
  // vocabularies don't overlap, so a stray cross-kind filter just matches
  // nothing rather than the wrong rows.
  private buildItemWhereSql(dto: QuerySearchDto, userId?: string): Prisma.Sql {
    const conds: Prisma.Sql[] = [visibleSourceSql(userId)];
    if (dto.q) conds.push(this.buildTextMatchSql(dto.q));
    if (dto.category) conds.push(Prisma.sql`"category" = ${dto.category}`);
    if (dto.rarity) conds.push(Prisma.sql`"rarity" = ${dto.rarity}`);
    if (dto.isMagic === 'true') conds.push(Prisma.sql`"isMagic" = TRUE`);
    else if (dto.isMagic === 'false') conds.push(Prisma.sql`"isMagic" = FALSE`);
    return joinWhere(conds);
  }

  // A class carries no sub-filters: the search page offers none for this kind,
  // and free text plus visibility is the whole predicate. The visibility gate
  // leads for the same reason it does in every sibling builder, so a later edit
  // to `conds` cannot quietly drop it.
  private buildClassWhereSql(dto: QuerySearchDto, userId?: string): Prisma.Sql {
    const conds: Prisma.Sql[] = [visibleSourceSql(userId)];
    if (dto.q) conds.push(this.buildTextMatchSql(dto.q));
    return joinWhere(conds);
  }

  private buildFeatureWhereSql(
    dto: QuerySearchDto,
    parent: FeatureParentType,
    userId?: string
  ): Prisma.Sql {
    const conds: Prisma.Sql[] = [];
    // First, so the visibility gate cannot be dropped by a later `conds` edit
    // that forgets it — the same reason every sibling builder leads with
    // visibleSourceSql.
    const parentVisible = featureParentVisibilitySql(parent, userId);
    if (parentVisible) conds.push(parentVisible);
    if (dto.q) conds.push(this.buildTextMatchSql(dto.q));
    if (dto.parentId) {
      conds.push(Prisma.sql`${FEATURE_PARENT_COLUMN[parent]} = ${dto.parentId}`);
    }
    return joinWhere(conds);
  }

  // Ids that fail to hydrate (a row deleted between the id query and this
  // hydrate query) are silently dropped; `total` is computed independently,
  // so a page can briefly show one card fewer than the count. Accepted —
  // the race self-heals on the next query.
  //
  // Deliberately unscoped, features included (VEG-507). Every id here came from
  // the id query above, which is already filtered to what the caller may read —
  // by contentSource for spells, feats, items and classes, and by the parent
  // EXISTS gate for features. Re-filtering would re-derive the same answer at the cost of
  // four more joins per page, and the eight branches would then have to agree
  // with `buildUnifiedSources` about the rule rather than simply inheriting it.
  // `findFeaturesByIds` is the opposite case and IS scoped: its ids come from
  // the client, not from a query this service ran.
  private async hydrateUnifiedHits(idRows: UnifiedIdRow[]): Promise<UnifiedSearchHit[]> {
    const idsBySource: Record<UnifiedSourceTag, string[]> = {
      spell: [],
      feat: [],
      item: [],
      class: [],
      'feature:class': [],
      'feature:subclass': [],
      'feature:race': [],
      'feature:background': [],
    };
    for (const row of idRows) idsBySource[row.source].push(row.id);

    const [
      spells,
      feats,
      items,
      classes,
      classFeatures,
      subclassFeatures,
      raceTraits,
      backgroundFeatures,
    ] = await Promise.all([
      idsBySource.spell.length
        ? this.prisma.spell.findMany({ where: { id: { in: idsBySource.spell } } })
        : Promise.resolve([] as Spell[]),
      idsBySource.feat.length
        ? this.prisma.feat.findMany({ where: { id: { in: idsBySource.feat } } })
        : Promise.resolve([] as Feat[]),
      idsBySource.item.length
        ? this.prisma.item.findMany({ where: { id: { in: idsBySource.item } } })
        : Promise.resolve([] as Item[]),
      idsBySource.class.length
        ? this.prisma.srdClass.findMany({
            where: { id: { in: idsBySource.class } },
            select: UNIFIED_CLASS_SELECT,
          })
        : Promise.resolve([] as UnifiedClassHitData[]),
      idsBySource['feature:class'].length
        ? this.prisma.classFeature.findMany({
            where: { id: { in: idsBySource['feature:class'] } },
            include: { class: { select: { id: true, name: true } } },
          })
        : Promise.resolve([]),
      idsBySource['feature:subclass'].length
        ? this.prisma.subclassFeature.findMany({
            where: { id: { in: idsBySource['feature:subclass'] } },
            include: { subclass: { select: { id: true, name: true, classId: true } } },
          })
        : Promise.resolve([]),
      idsBySource['feature:race'].length
        ? this.prisma.raceTrait.findMany({
            where: { id: { in: idsBySource['feature:race'] } },
            include: { race: { select: { id: true, name: true } } },
          })
        : Promise.resolve([]),
      idsBySource['feature:background'].length
        ? this.prisma.backgroundFeature.findMany({
            where: { id: { in: idsBySource['feature:background'] } },
            include: { background: { select: { id: true, name: true } } },
          })
        : Promise.resolve([]),
    ]);

    const spellMap = new Map(spells.map(s => [s.id, s]));
    const featMap = new Map(feats.map(f => [f.id, f]));
    const itemMap = new Map(items.map(i => [i.id, i]));
    const classMap = new Map(classes.map(c => [c.id, c]));
    const classFeatureMap = new Map(classFeatures.map(f => [f.id, f]));
    const subclassFeatureMap = new Map(subclassFeatures.map(f => [f.id, f]));
    const raceTraitMap = new Map(raceTraits.map(t => [t.id, t]));
    const backgroundFeatureMap = new Map(backgroundFeatures.map(f => [f.id, f]));

    const result: UnifiedSearchHit[] = [];
    for (const row of idRows) {
      switch (row.source) {
        case 'spell': {
          const data = spellMap.get(row.id);
          if (data) result.push({ kind: 'spell', data });
          break;
        }
        case 'feat': {
          const data = featMap.get(row.id);
          if (data) result.push({ kind: 'feat', data });
          break;
        }
        case 'item': {
          const data = itemMap.get(row.id);
          if (data) result.push({ kind: 'item', data });
          break;
        }
        // Only the columns the search card renders, listed in
        // SEARCH_CLASS_HIT_FIELDS. A hit is a pointer to the class page, and
        // neither the features nor the rule JSON show up on the way there.
        case 'class': {
          const data = classMap.get(row.id);
          if (data) result.push({ kind: 'class', data });
          break;
        }
        case 'feature:class': {
          const r = classFeatureMap.get(row.id);
          if (r) {
            result.push({
              kind: 'feature',
              data: {
                id: r.id,
                name: r.name,
                level: r.level,
                description: r.description,
                parent: { kind: 'class', id: r.class.id, name: r.class.name },
              },
            });
          }
          break;
        }
        case 'feature:subclass': {
          const r = subclassFeatureMap.get(row.id);
          if (r) {
            result.push({
              kind: 'feature',
              data: {
                id: r.id,
                name: r.name,
                level: r.level,
                description: r.description,
                parent: {
                  kind: 'subclass',
                  id: r.subclass.id,
                  name: r.subclass.name,
                  classId: r.subclass.classId,
                },
              },
            });
          }
          break;
        }
        case 'feature:race': {
          const r = raceTraitMap.get(row.id);
          if (r) {
            result.push({
              kind: 'feature',
              data: {
                id: r.id,
                name: r.name,
                description: r.description,
                parent: { kind: 'race', id: r.race.id, name: r.race.name },
              },
            });
          }
          break;
        }
        case 'feature:background': {
          const r = backgroundFeatureMap.get(row.id);
          if (r) {
            result.push({
              kind: 'feature',
              data: {
                id: r.id,
                name: r.name,
                description: r.description,
                parent: { kind: 'background', id: r.background.id, name: r.background.name },
              },
            });
          }
          break;
        }
        // Compile-time only: the never binding turns a tag added to
        // UnifiedSourceTag with no case here into a build error. An unknown
        // source at runtime never gets this far, since the idsBySource lookup
        // above throws on it first, so the message is a defensive fallback.
        default: {
          const unhandled: never = row.source;
          throw new Error(`Unhandled search source ${String(unhandled)}`);
        }
      }
    }
    return result;
  }
}
