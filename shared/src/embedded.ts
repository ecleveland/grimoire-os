export interface AbilityScores {
  strength: number;
  dexterity: number;
  constitution: number;
  intelligence: number;
  wisdom: number;
  charisma: number;
}

export interface HitPoints {
  max: number;
  current: number;
  temporary: number;
}

export interface DeathSaves {
  successes: number;
  failures: number;
}

export interface SpellSlot {
  level: number;
  total: number;
  used: number;
}

/**
 * A structured spell on a character's sheet (VEG-347), replacing the old bare
 * `knownSpells`/`preparedSpells` string arrays. Carries the per-spell metadata
 * the 2024 "Cantrips & Prepared Spells" table shows: Concentration / Ritual /
 * Material (C·R·M) flags, casting time, range, notes, and level. `prepared`
 * distinguishes a prepared spell from one merely in the repertoire (cantrips
 * are always available). `spellId` optionally links to the Spell catalog for
 * later catalog-driven features (workstream C) without requiring it now.
 */
export interface SpellEntry {
  /** Spell level; 0 = cantrip. */
  level: number;
  name: string;
  /** Whether the spell is currently prepared. */
  prepared?: boolean;
  castingTime?: string;
  range?: string;
  /** Requires concentration. */
  concentration?: boolean;
  /** Can be cast as a ritual. */
  ritual?: boolean;
  /** Requires a material component. */
  material?: boolean;
  notes?: string;
  /** Optional link to the Spell catalog row (srd/shared/homebrew). */
  spellId?: string;
  /**
   * Always prepared, from a feature or subclass. Such an entry also carries
   * `prepared: true` and never counts against the cantrip or prepared limits.
   */
  alwaysPrepared?: boolean;
  /** How the spell entered a spellbook. */
  bookSource?: BookSource;
  /** The character's level in the class when the spell was gained. */
  gainedAtLevel?: number;
}

/**
 * How a spell entered a spellbook: one of the free spells a level grants, or
 * copied in from a scroll or another book.
 */
export const BOOK_SOURCES = ['level-up', 'scribed'] as const;
export type BookSource = (typeof BOOK_SOURCES)[number];

/**
 * A magic item the character is attuned to (VEG-347). The 2024 sheet allows up
 * to three; the cap is enforced at the DTO boundary, not the type. `itemId`
 * optionally links to the Item catalog.
 */
export interface AttunedItem {
  name: string;
  /** Optional link to the Item catalog row. */
  itemId?: string;
}

/**
 * Body-armor categories the AC Dex-cap distinguishes (VEG-410). 'shield' is
 * intentionally absent: a shield is a separate gear kind (see {@link ShieldGear},
 * VEG-461) whose flat bonus carries no Dex semantics, so it can never be a
 * breakdown `armorType` either.
 */
export const ARMOR_TYPES = Object.freeze(['light', 'medium', 'heavy'] as const);
export type ArmorType = (typeof ARMOR_TYPES)[number];

/**
 * Creature sizes, smallest to largest (VEG-497). Promoted here from the
 * frontend's `lib/types` so one list serves all three consumers: the editor's
 * size picker, `CreateCharacterDto`'s `@IsIn` whitelist, and the capacity
 * multipliers in {@link CARRYING_CAPACITY_RULE}, whose keys a drift guard pins
 * to this tuple.
 *
 * Not to be confused with a *species'* size, which the SRD writes as prose and
 * can read "Medium or Small" — `OriginStep` refuses to propagate such a value
 * into a character's `size` for exactly that reason.
 */
export const SIZES = Object.freeze([
  'Tiny',
  'Small',
  'Medium',
  'Large',
  'Huge',
  'Gargantuan',
] as const);
export type Size = (typeof SIZES)[number];

/**
 * Body-armor stats snapshotted onto an inventory item at catalog-add time
 * (VEG-410). `baseArmorClass` is the flat armor base; the Dex rule (full /
 * capped at 2 / none) follows from `armorType`, so no cap is stored.
 * `stealthDisadvantage` / `strengthRequirement` are captured for future
 * derivations even though the AC math doesn't read them yet.
 */
export interface BodyArmorGear {
  type: 'armor';
  armorType: ArmorType;
  baseArmorClass: number;
  stealthDisadvantage?: boolean;
  strengthRequirement?: number;
}

/**
 * Shield stats snapshotted onto an inventory item (VEG-410, split out of the
 * old overloaded `ArmorGear` in VEG-461). A shield's AC contribution is an
 * additive `armorClassBonus` (typically +2), NOT a base — modelling it as its
 * own union member makes the former base-vs-bonus overload of
 * `baseArmorClass` unrepresentable: a shield carries no `baseArmorClass`, and
 * body armor can never be `armorType: 'shield'`. Rows persisted before VEG-461
 * instead carry `baseArmorClass`; the derivation reads that as the bonus for
 * back-compat (`deriveArmorClass`), but new snapshots never write it. The
 * on-disk `type: 'armor'` discriminant is kept (the split is on the nested
 * `armorType`) so legacy rows and the equipped-armor query still match.
 */
export interface ShieldGear {
  type: 'armor';
  armorType: 'shield';
  armorClassBonus: number;
}

/** Armor gear: worn body armor or a shield (VEG-461). */
export type ArmorGear = BodyArmorGear | ShieldGear;

/** Weapon proficiency tiers the attack derivation distinguishes (VEG-463). */
export const WEAPON_CATEGORIES = Object.freeze(['simple', 'martial'] as const);
export type WeaponCategory = (typeof WEAPON_CATEGORIES)[number];

/**
 * Weapon stats snapshotted onto an inventory item at catalog-add time
 * (VEG-410). The attack bonus is deliberately NOT stored — it derives from
 * ability modifiers + proficiency at read time (storing it would recreate the
 * stale-column drift VEG-346 removed). `ranged` is resolved from the catalog
 * category ("… Ranged Weapon") since properties don't carry it.
 */
export interface WeaponGear {
  type: 'weapon';
  damage: string;
  damageType: string;
  properties: string[];
  ranged: boolean;
  /** Proficiency tier from the catalog category ("Simple/Martial … Weapon"),
   * VEG-463. Absent on pre-VEG-463 snapshots and on homebrew weapons with a
   * non-standard category — such rows are assumed proficient (see
   * `deriveWeapons`), since without a tier non-proficiency can't be proven. */
  weaponCategory?: WeaponCategory;
}

/**
 * Combat-relevant metadata a catalog item contributes to derived stats
 * (VEG-410), snapshotted onto the `InventoryItem` when it's added from the
 * picker — the same link-time denormalization as `Combatant.cr`/`xp`. A
 * discriminated union so one item can never carry both armor and weapon
 * stats. Absent on free-typed items and rows added before this existed; such
 * items simply contribute nothing to the derivation.
 */
export type GearMeta = ArmorGear | WeaponGear;

export interface InventoryItem {
  name: string;
  quantity: number;
  description?: string;
  weight?: number;
  equipped: boolean;
  /** Optional link to the Item catalog row (srd/shared/homebrew); set when the
   * item was added from the catalog picker, absent for free-typed items. */
  itemId?: string;
  /** Armor/weapon stats snapshotted from the catalog at add time (VEG-410). */
  gear?: GearMeta;
}

export interface Currency {
  cp: number;
  sp: number;
  ep: number;
  gp: number;
  pp: number;
}

/**
 * A feature or trait stored on a character sheet. `source` tags where the grant
 * came from — the class name, the species name, or something else, which is how
 * the sheet groups them into Class Features / Species Traits / Feats.
 *
 * `level` records the class level the grant arrived at, the level in the class
 * named by `source`, not the character level (VEG-671). For every single-class
 * character stored before multiclassing the two were equal, so nothing stored
 * changed. The level is what tells one occurrence of a recurring name from the
 * next: since VEG-507 a class may carry "Ability Score Improvement" at 4, 8, 12,
 * 16 and 19, and without the level those five are indistinguishable. Absent on
 * species traits and on anything typed by hand in the editor, neither of which
 * has a granting level, so it narrows an identity rather than defining one
 * (VEG-454).
 */
export interface Feature {
  name: string;
  source?: string;
  level?: number;
  description?: string;
}

/**
 * A feat granted to a character (VEG-430). `featId` references the SRD/homebrew
 * `Feat` row when the grant came from the catalog (absent for a free-typed
 * entry). `option` carries the chosen parameter for a parameterized feat — e.g.
 * Magic Initiate's spell list ("Cleric"). `source` tags where the grant came
 * from (e.g. the background name for an origin feat) so it can be reconciled and
 * grouped, mirroring the `Feature.source` convention.
 */
export interface CharacterFeat {
  featId?: string | null;
  name: string;
  option?: string | null;
  source?: string;
}

/**
 * A single stocked line in a campaign shop (VEG-353). `itemId` links the global
 * Item catalog when the line was added from the picker (null/absent for a
 * free-typed entry); `name`/`category` are denormalized so a renamed or deleted
 * catalog item still renders. `price` is a structured coin amount (see the coin
 * utilities). `stock` is the remaining quantity, or `null` for unlimited stock.
 */
export interface ShopLineItem {
  itemId?: string | null;
  name: string;
  category?: string;
  price: Currency;
  stock: number | null;
  notes?: string;
}

/**
 * Where a rolled loot item came from. `profession`/`monster` tag items rolled
 * off an NPC- or monster-category template respectively; `trinket` and
 * `magic-item` come from the engine's bonus rolls (VEG-297/VEG-300).
 */
export type LootItemSource = 'profession' | 'trinket' | 'magic-item' | 'monster';

export interface CombatantLootItem {
  /**
   * Resolved catalog item id, or null for flavor entries with no catalog
   * match. A new write may link SRD or shared items only; a homebrew id
   * survives here only on an encounter saved before that rule.
   */
  itemId: string | null;
  name: string;
  quantity: number;
  source: LootItemSource;
  notes?: string;
}

export interface CombatantLootCoinage {
  gp: number;
  sp: number;
  cp: number;
}

/**
 * Loot rolled for a combatant from its source monster (VEG-300). Re-rolling
 * replaces the whole object.
 */
export interface CombatantLoot {
  coinage: CombatantLootCoinage;
  items: CombatantLootItem[];
  rolledAt?: string;
}

/**
 * The SRD on/off conditions a combatant can carry (VEG-287). Names match the
 * seeded `Condition` table so the tracker chips and the (future) rules-text
 * lookup share one vocabulary. Exhaustion is intentionally excluded: it's a
 * 1–6 level track (`Combatant.exhaustion`), not an on/off tag — modelling it as
 * a chip here would let a combatant hold contradictory levels.
 *
 * Frozen for the same reason as SKILL_NAMES/ABILITY_NAMES (VEG-493): the
 * backend hands this array to `@IsIn`, which retains it by reference in
 * class-validator's process-lifetime metadata and re-reads it on every request,
 * so one `push` anywhere would permanently widen the write boundary. `as const`
 * is erased at compile time and guards nothing at runtime. The sibling catalogs
 * below are frozen on the same grounds.
 */
export const CONDITIONS = Object.freeze([
  'Blinded',
  'Charmed',
  'Deafened',
  'Frightened',
  'Grappled',
  'Incapacitated',
  'Invisible',
  'Paralyzed',
  'Petrified',
  'Poisoned',
  'Prone',
  'Restrained',
  'Stunned',
  'Unconscious',
] as const);

export type Condition = (typeof CONDITIONS)[number];

/**
 * Concentration tracking (VEG-287). The object's presence means the combatant
 * is concentrating; `spell` optionally names what, so the DM knows which spell
 * a failed concentration save would drop. Absent means not concentrating.
 */
export interface CombatantConcentration {
  spell?: string;
}

export interface Combatant {
  name: string;
  initiative: number;
  hp: number;
  maxHp: number;
  /**
   * Temporary hit points (VEG-286). Damage spends these before real HP; new
   * grants don't stack — the higher value wins, per 5e. Absent means 0.
   */
  tempHp?: number;
  ac: number;
  isNpc: boolean;
  notes?: string;
  /**
   * Optional reference to the SRD monster this combatant was created from
   * (VEG-258). Lets the tracker re-open the source stat block. Manual
   * combatants omit it.
   */
  monsterId?: string;
  /**
   * Optional link to the character this PC combatant represents (VEG-256), set
   * when added from the party roster. Gives a stable key (names are mutable and
   * non-unique) so a departing player's combatants can be cleaned out of every
   * encounter on removal. Absent on monsters, hand-typed combatants, and legacy
   * rows added before this field existed — those are never auto-cleaned.
   */
  characterId?: string;
  /** Loot rolled from the source monster (VEG-300); absent until rolled. */
  loot?: CombatantLoot;
  /** Active SRD conditions (VEG-287); absent or empty means none. */
  conditions?: Condition[];
  /** Concentration tracking (VEG-287); absent means not concentrating. */
  concentration?: CombatantConcentration;
  /**
   * Exhaustion level 1–6 (VEG-287); absent (or 0) means none. A level track
   * rather than an on/off condition, so it lives outside `conditions`.
   */
  exhaustion?: number;
  /**
   * Death-saving throws for a downed PC (VEG-288); absent until tracked and
   * cleared on revival above 0 HP. Only meaningful for `isNpc: false`.
   */
  deathSaves?: DeathSaves;
  /**
   * Challenge rating of the source monster (VEG-362), snapshotted at add/link
   * time so the encounter-difficulty readout can sum CR without re-fetching the
   * stat block. Set on monster combatants; absent on PCs, hand-typed NPCs, and
   * DM-controlled allies. Presence of `cr`/`xp` is what marks a combatant as a
   * threat for the difficulty totals (not the broader `isNpc` flag).
   */
  cr?: number;
  /**
   * Experience-point value of the source monster (VEG-362), snapshotted at
   * add/link time (the monster's own `experiencePoints` when present, else the
   * canonical CR→XP value). Lets a homebrew monster keep its custom XP. Set
   * alongside `cr`.
   */
  xp?: number;
  /**
   * Character level snapshotted from the PC's sheet at add time (VEG-362), so
   * the difficulty budget can be computed from the encounter's own PCs. Set on
   * party combatants; absent on monsters and hand-typed PCs.
   */
  level?: number;
  /**
   * Initiative modifier snapshotted from the source monster's DEX at add/link
   * time (VEG-370), so the tracker's "Roll NPC initiative" can roll d20 + mod
   * without re-fetching the stat block. Set on monster combatants; absent on
   * hand-typed NPCs and older rows, which roll a flat d20.
   */
  initiativeMod?: number;
}

/**
 * The dice a class can actually have as a hit die. Narrower than `DIE_TYPES`:
 * d20 and d100 belong to the roll vocabulary, and one of them landing in a hit
 * dice pool writes tens of points into a permanent HP maximum (VEG-528).
 * `DIE_TYPES` derives from this so the relationship stays structural.
 */
export const HIT_DIE_TYPES = ['d4', 'd6', 'd8', 'd10', 'd12'] as const;
export type HitDieType = (typeof HIT_DIE_TYPES)[number];

export const DIE_TYPES = [...HIT_DIE_TYPES, 'd20', 'd100'] as const;
export type DieType = (typeof DIE_TYPES)[number];

/**
 * Whether a free-form die string is usable as a hit die. `SrdClass.hitDie` is a
 * plain `String` column validated with `@IsIn(DIE_TYPES)`, so a homebrew class
 * can legally carry `d100` and a seed or direct write can carry anything at all.
 * Callers that turn that column into a stored pool have to check first
 * (VEG-530).
 */
export function isHitDie(value: string): value is HitDieType {
  return (HIT_DIE_TYPES as readonly string[]).includes(value);
}

export interface HitDice {
  dieType: DieType;
  total: number;
  spent: number;
}

/**
 * The hit-dice pool a character of `level` starts with. One unspent die per
 * level, never fewer than one (VEG-530).
 *
 * Single home for a rule that was otherwise spelled out at every write site with
 * its own level expression, only one of which floored it. That is how the
 * character editor came to record a pool of zero dice when the level field was
 * cleared: `Number('')` is 0, and the input's `min={1}` is only a hint to the
 * browser.
 */
export function hitDicePoolFor(dieType: HitDieType, level: number | undefined): HitDice {
  return { dieType, total: Math.max(1, level ?? 1), spent: 0 };
}

/** The first stored pool, or null when there is none (VEG-671). */
export function firstPool(hitDice: readonly HitDice[] | null | undefined): HitDice | null {
  return hitDice?.[0] ?? null;
}

/** Hit dice held across every pool; 0 when none are recorded. */
export function hitDiceTotal(hitDice: readonly HitDice[] | null | undefined): number {
  return (hitDice ?? []).reduce((sum, pool) => sum + pool.total, 0);
}

/** Hit dice spent across every pool; 0 when none are recorded. */
export function hitDiceSpent(hitDice: readonly HitDice[] | null | undefined): number {
  return (hitDice ?? []).reduce((sum, pool) => sum + pool.spent, 0);
}

/**
 * Rebuilds the hit-dice pools from a character's classes (VEG-671). Each die gets
 * one pool holding the summed levels of the classes that use it, floored at one
 * like {@link hitDicePoolFor}. A class whose die fails {@link isHitDie}
 * contributes nothing.
 *
 * When any class produces a pool, the result is exactly the derived pools. Each
 * takes its spent dice from the carried pool of the same die. A carried pool of
 * a die no class produces is foreign and is never kept: its spent dice go to the
 * first derived pool that has no same-die carried pool, and are dropped when
 * every derived pool has one. Spent dice are clamped to the pool's total.
 *
 * When no class produces a pool, the carried pools are returned as sent, because
 * for a free-typed class they are the only record of its die.
 *
 * Returns an empty array when no pool results. Callers store null for that.
 */
export function hitDicePoolsFor(
  classes: readonly { hitDie: string; level: number }[],
  carried: readonly HitDice[] | null | undefined
): HitDice[] {
  const levelsByDie = new Map<HitDieType, number>();
  for (const entry of classes) {
    if (!isHitDie(entry.hitDie)) continue;
    levelsByDie.set(entry.hitDie, (levelsByDie.get(entry.hitDie) ?? 0) + entry.level);
  }
  const stored = carried ?? [];
  if (levelsByDie.size === 0) return [...stored];

  let foreignSpent = stored
    .filter(pool => !levelsByDie.has(pool.dieType as HitDieType))
    .reduce((sum, pool) => sum + Math.max(0, pool.spent), 0);
  return [...levelsByDie].map(([dieType, levels]) => {
    const total = Math.max(1, levels);
    const match = stored.find(pool => pool.dieType === dieType);
    let spent = match?.spent ?? 0;
    if (!match) {
      spent = foreignSpent;
      foreignSpent = 0;
    }
    return { dieType, total, spent: Math.min(total, Math.max(0, spent)) };
  });
}

/**
 * One class a character holds levels in (VEG-671). The first entry of
 * `Character.classes` is the class taken at level 1. It grants the starting
 * proficiencies and saving throws, and the API projects it onto the deprecated
 * `class`, `classId`, `subclass` and `subclassId` response fields.
 */
export interface CharacterClass {
  /** Soft reference to the class row, same contract as the old Character.classId: null for a free-typed name or an unresolved one. */
  classId: string | null;
  /** Display name, authoritative for free-typed classes. */
  name: string;
  /** Levels held in this class, at least 1. The sum over `classes` equals Character.level. */
  level: number;
  subclass: string | null;
  /** Soft reference to the subclass row. Always null until a later ticket writes it. */
  subclassId: string | null;
}

/** The sum of the class levels, zero for no class. */
export function sumClassLevels(classes: readonly Pick<CharacterClass, 'level'>[]): number {
  return classes.reduce((sum, entry) => sum + entry.level, 0);
}

/**
 * Whether the class levels add up to the character level. An empty list passes,
 * because a character with no class recorded has nothing to check.
 */
export function classesSumToLevel(
  classes: readonly Pick<CharacterClass, 'level'>[],
  level: number
): boolean {
  return classes.length === 0 || sumClassLevels(classes) === level;
}

/**
 * A stored `classes` column as entries. The column is NOT NULL with a `[]`
 * default, so anything but an array is a row written outside the API and reads
 * as no class.
 */
export function classesFrom(value: unknown): CharacterClass[] {
  return Array.isArray(value) ? (value as CharacterClass[]) : [];
}

/**
 * The first entry that repeats an earlier one, by trimmed case-folded name or by
 * equal non-null classId. Returns its name, or its classId when the name is
 * blank, and null when every entry is distinct.
 */
export function duplicateClassEntry(
  classes: readonly Pick<CharacterClass, 'classId' | 'name'>[]
): string | null {
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const entry of classes) {
    const key = entry.name.trim().toLowerCase();
    if (names.has(key) || (entry.classId !== null && ids.has(entry.classId))) {
      return entry.name || entry.classId;
    }
    names.add(key);
    if (entry.classId !== null) ids.add(entry.classId);
  }
  return null;
}

/** The name of the class taken at level 1, or null when no class is recorded. */
export function firstClassName(
  classes: readonly CharacterClass[] | null | undefined
): string | null {
  return classes?.[0]?.name ?? null;
}

/** The deprecated scalar class fields, projected from the first class. */
export function projectClassScalars(classes: readonly CharacterClass[] | null | undefined): {
  class: string | null;
  classId: string | null;
  subclass: string | null;
  subclassId: string | null;
} {
  const first = classes?.[0];
  return {
    class: first?.name ?? null,
    classId: first?.classId ?? null,
    subclass: first?.subclass ?? null,
    subclassId: first?.subclassId ?? null,
  };
}

/**
 * When a limited-use class/race resource recharges (VEG-409): a short rest
 * restores `'short'` resources; a long rest restores both kinds.
 */
export const RECHARGE_KINDS = Object.freeze(['short', 'long'] as const);
export type ResourceRecharge = (typeof RECHARGE_KINDS)[number];

/**
 * A player-defined limited-use resource on the character sheet (VEG-409) — ki
 * points, rage, sorcery points, channel divinity, bardic inspiration, etc.
 * Generic by design: no per-class lists. `used` is a consumed counter
 * (mirroring `SpellSlot.used` / `HitDice.spent`); recovery resets it to 0.
 */
export interface CharacterResource {
  name: string;
  max: number;
  used: number;
  recharge: ResourceRecharge;
}

export interface Weapon {
  name: string;
  attackBonus: string;
  damage: string;
  damageType: string;
  notes?: string;
}
