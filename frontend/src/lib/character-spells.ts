import type { ClassSpellcasting, SpellEntry, SrdSpell } from '@/lib/types';

/**
 * Pure helpers for the sheet's spell management (VEG-404), the catalog →
 * sheet-entry mapper, and the class spell-budget rules (VEG-405) — all shared
 * between the live character sheet and the guided builder, which imports them
 * via the back-compat re-exports in `guided/steps/spell-rules.ts`. Mirrors
 * `character-inventory.ts` / `character-attunement.ts`.
 */

/** True when the components string lists a material (M) component. */
function hasMaterial(spell: SrdSpell): boolean {
  if (spell.material) return true;
  return spell.components.split(/[\s,]+/).includes('M');
}

/**
 * Build a sheet `SpellEntry` from a catalog `SrdSpell`, copying the C·R·M /
 * casting-time / range metadata and linking `spellId`. Leveled spells are written
 * `prepared: true` (a known caster's repertoire and a prepared caster's prepared
 * set are both castable); cantrips are `prepared: false` (always available — the
 * sheet renders level 0 as "—" regardless).
 */
export function toSpellEntry(spell: SrdSpell): SpellEntry {
  return {
    level: spell.level,
    name: spell.name,
    prepared: spell.level > 0,
    castingTime: spell.castingTime,
    range: spell.range,
    concentration: spell.concentration,
    ritual: spell.ritual,
    material: hasMaterial(spell),
    spellId: spell.id,
  };
}

/** Append a spell entry, returning a new array (never mutates the input). */
export function addSpellEntry(spells: SpellEntry[], entry: SpellEntry): SpellEntry[] {
  return [...spells, entry];
}

/** Remove the entry at `index`; an out-of-range index is a no-op (new array). */
export function removeSpellEntryAt(spells: SpellEntry[], index: number): SpellEntry[] {
  return spells.filter((_, i) => i !== index);
}

/** True when the entry is prepared, either by choice or always. */
export function isPrepared(entry: SpellEntry): boolean {
  return Boolean(entry.prepared || entry.alwaysPrepared);
}

/**
 * Flip the `prepared` flag of the entry at `index` (absent counts as false). An
 * always-prepared entry stays as it is.
 */
export function togglePreparedAt(spells: SpellEntry[], index: number): SpellEntry[] {
  return spells.map((s, i) =>
    i === index && !s.alwaysPrepared ? { ...s, prepared: !s.prepared } : s
  );
}

/**
 * Index of the character's entry for a catalog spell, or -1. An entry linked to
 * the spell wins wherever it sits. Failing that, an unlinked entry matches on
 * level and on name, ignoring case and surrounding whitespace. An entry linked
 * to a different spell never matches by name, so a homebrew spell and its SRD
 * namesake stay apart.
 */
export function findSpellEntryIndex(
  spells: SpellEntry[],
  spell: Pick<SrdSpell, 'id' | 'name' | 'level'>
): number {
  const linked = spells.findIndex(s => s.spellId === spell.id);
  if (linked !== -1) return linked;
  const name = normalizeName(spell.name);
  return spells.findIndex(
    s => !s.spellId && s.level === spell.level && normalizeName(s.name) === name
  );
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Give the character a catalog spell. An entry it already has becomes prepared,
 * or stays as it is for a cantrip, which needs no preparing. An entry with no
 * catalog link also gets the link and the catalog's fields, and keeps what only
 * the entry holds, such as its notes and the always-prepared mark. Otherwise the
 * spell is appended through `toSpellEntry`.
 */
export function prepareSpell(spells: SpellEntry[], spell: SrdSpell): SpellEntry[] {
  const index = findSpellEntryIndex(spells, spell);
  if (index === -1) return addSpellEntry(spells, toSpellEntry(spell));
  return spells.map((s, i) => {
    if (i !== index) return s;
    const prepared = s.level > 0 || Boolean(s.prepared);
    if (!s.spellId) return { ...s, ...toSpellEntry(spell), prepared };
    return s.level > 0 ? { ...s, prepared } : s;
  });
}

/**
 * Take a spell off the character. A leveled entry with notes stays in the list
 * unprepared, so the player keeps what they wrote. `keepEntry` keeps every
 * leveled entry that way, for a class whose entries are its spellbook. Any other
 * entry is removed, cantrips included. An always-prepared entry stays as it is.
 */
export function unprepareSpellAt(
  spells: SpellEntry[],
  index: number,
  options: { keepEntry?: boolean } = {}
): SpellEntry[] {
  const entry = spells[index];
  if (!entry || entry.alwaysPrepared) return [...spells];
  if (entry.level > 0 && (options.keepEntry || entry.notes?.trim())) {
    return spells.map((s, i) => (i === index ? { ...s, prepared: false } : s));
  }
  return removeSpellEntryAt(spells, index);
}

/**
 * Mark or unmark the entry at `index` as always prepared. Marking also sets
 * `prepared`, because every always-prepared entry carries both flags. Unmarking
 * drops the key and leaves the spell prepared.
 */
export function setAlwaysPreparedAt(
  spells: SpellEntry[],
  index: number,
  on: boolean
): SpellEntry[] {
  return spells.map((s, i) => {
    if (i !== index) return s;
    if (on) return { ...s, prepared: true, alwaysPrepared: true };
    const next = { ...s };
    delete next.alwaysPrepared;
    return next;
  });
}

/** One spell in the drawer: a class spell, a character's entry, or both joined. */
export interface SpellDrawerRow {
  /** Stable React key: the catalog spell's id, else `entry-${entryIndex}`. */
  key: string;
  name: string;
  level: number;
  /** The catalog row, when the class list has it. */
  spell?: SrdSpell;
  /** The character's entry, when there is one. */
  entry?: SpellEntry;
  /** Index into the stored array, set with `entry`. */
  entryIndex?: number;
}

export interface SpellDrawerGroup {
  id: 'always' | 'cantrips' | `level-${number}`;
  label: string;
  rows: SpellDrawerRow[];
}

/**
 * Lay out the drawer: always-prepared spells first, then cantrips, then each
 * spell level ascending, with rows sorted by name and empty groups left out.
 * Every class spell gets one row, joined to the character's entry for it. Every
 * entry the class list does not cover gets a row of its own, so nothing the
 * character has goes missing. An entry joins one row only. When two class spells
 * share its name and level, the first takes it.
 */
export function buildSpellDrawerGroups(
  classSpells: SrdSpell[],
  entries: SpellEntry[]
): SpellDrawerGroup[] {
  const joined = new Set<number>();
  const rows: SpellDrawerRow[] = classSpells.map(spell => {
    const row: SpellDrawerRow = { key: spell.id, name: spell.name, level: spell.level, spell };
    const entryIndex = findSpellEntryIndex(entries, spell);
    if (entryIndex === -1 || joined.has(entryIndex)) return row;
    joined.add(entryIndex);
    return { ...row, entry: entries[entryIndex], entryIndex };
  });
  entries.forEach((entry, entryIndex) => {
    if (joined.has(entryIndex)) return;
    // Two entries can carry the same `spellId`, so the index is the key here.
    rows.push({
      key: `entry-${entryIndex}`,
      name: entry.name,
      level: entry.level,
      entry,
      entryIndex,
    });
  });
  rows.sort((a, b) => a.name.localeCompare(b.name));

  const always = rows.filter(r => r.entry?.alwaysPrepared);
  const rest = rows.filter(r => !r.entry?.alwaysPrepared);
  const levels = [...new Set(rest.map(r => r.level))].sort((a, b) => a - b);

  const groups: SpellDrawerGroup[] = [];
  if (always.length > 0) groups.push({ id: 'always', label: 'Always prepared', rows: always });
  for (const level of levels) {
    groups.push({
      id: level === 0 ? 'cantrips' : `level-${level}`,
      label: level === 0 ? 'Cantrips' : `Level ${level}`,
      rows: rest.filter(r => r.level === level),
    });
  }
  return groups;
}

/** How a class gets its leveled spells: a fixed known list vs a prepared count. */
export type SpellMode = 'known' | 'prepared';

/** Cantrips known at `level` for this class (0 if the class has none). */
export function cantripCount(sc: ClassSpellcasting, level: number): number {
  return sc.cantripsKnown?.[level] ?? 0;
}

/** Does the class have any spell slots at this level per its progression table? */
function castsAtLevel(sc: ClassSpellcasting, level: number): boolean {
  // Absent progression data → assume it casts (don't zero out a caster we lack
  // slot data for); present-but-empty (a homebrew class with no slots at a
  // level, or a third-caster subclass at levels 1 and 2) → it does not.
  if (!sc.spellSlotProgression) return true;
  return Object.keys(sc.spellSlotProgression[level] ?? {}).length > 0;
}

/**
 * Leveled-spell allowance at `level`. Known casters (Bard/Ranger/Sorcerer/
 * Warlock) read the spells-known table verbatim. A class with a `preparedSpells`
 * column or a `preparedFormula` is a prepared caster (Cleric/Druid/Paladin/
 * Wizard, or a homebrew class). The column is read per level, verbatim, with no
 * ability modifier and no minimum. The formula covers a level the column leaves
 * out: it evaluates `level [/ 2] + <ability> modifier` with the
 * spellcasting-ability `abilityMod`, clamped to a minimum of 1. A level that
 * neither covers prepares 0. A prepared caster with no slots yet at this level
 * (a homebrew half-caster that starts casting at level 2) prepares 0, so the
 * min-1 clamp cannot invent spells for a class that can't cast yet.
 */
export function leveledSpellAllowance(
  sc: ClassSpellcasting,
  level: number,
  abilityMod: number
): { count: number; mode: SpellMode } {
  if (sc.spellsKnown) {
    return { count: sc.spellsKnown[level] ?? 0, mode: 'known' };
  }
  if (sc.preparedSpells || sc.preparedFormula) {
    if (!castsAtLevel(sc, level)) return { count: 0, mode: 'prepared' };
    const fromColumn = sc.preparedSpells?.[level];
    if (fromColumn !== undefined) return { count: fromColumn, mode: 'prepared' };
    if (!sc.preparedFormula) return { count: 0, mode: 'prepared' };
    const levelTerm = /level\s*\/\s*2/i.test(sc.preparedFormula) ? Math.floor(level / 2) : level;
    return { count: Math.max(1, levelTerm + abilityMod), mode: 'prepared' };
  }
  return { count: 0, mode: 'known' };
}

/** Current-vs-allowed for one spell category, plus a non-blocking over-limit flag. */
export interface SpellCategorySummary {
  count: number;
  allowed: number;
  over: boolean;
}

/**
 * Surface a character's spell budget on the live sheet: how many cantrips and
 * leveled spells they hold versus what their class allows. Cantrips count by
 * their level-0 entries. Leveled spells count by *prepared* entries for a class
 * with a prepared column or formula (Cleric/Druid/Paladin/Wizard) and by every leveled
 * entry for a class with a `spellsKnown` table (Bard/Ranger/Sorcerer/Warlock).
 * An entry marked `alwaysPrepared` is left out of both counts, whatever the
 * class. `over` compares the counts after that exclusion and is advisory only;
 * nothing here blocks the player.
 */
export function spellPreparationSummary(
  sc: ClassSpellcasting,
  level: number,
  abilityMod: number,
  spells: SpellEntry[]
): {
  cantrips: SpellCategorySummary;
  leveled: SpellCategorySummary & { mode: SpellMode };
} {
  const counted = spells.filter(s => !s.alwaysPrepared);
  const cantripsAllowed = cantripCount(sc, level);
  const cantripsHeld = counted.filter(s => s.level === 0).length;

  const leveled = leveledSpellAllowance(sc, level, abilityMod);
  const leveledHeld = counted.filter(
    s => s.level > 0 && (leveled.mode === 'prepared' ? s.prepared : true)
  ).length;

  return {
    cantrips: {
      count: cantripsHeld,
      allowed: cantripsAllowed,
      over: cantripsHeld > cantripsAllowed,
    },
    leveled: {
      count: leveledHeld,
      allowed: leveled.count,
      mode: leveled.mode,
      over: leveledHeld > leveled.count,
    },
  };
}
