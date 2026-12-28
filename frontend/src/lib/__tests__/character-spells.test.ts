import { describe, it, expect } from 'vitest';
import type { ClassSpellcasting, SpellEntry, SrdSpell } from '@/lib/types';
import {
  addSpellEntry,
  buildSpellDrawerGroups,
  findSpellEntryIndex,
  isPrepared,
  prepareSpell,
  removeSpellEntryAt,
  setAlwaysPreparedAt,
  spellPreparationSummary,
  togglePreparedAt,
  toSpellEntry,
  unprepareSpellAt,
} from '../character-spells';

const spells: SpellEntry[] = [
  { level: 0, name: 'Fire Bolt' },
  { level: 1, name: 'Shield', prepared: true },
  { level: 3, name: 'Fireball', prepared: false, concentration: false, material: true },
];

const srdFireball: SrdSpell = {
  id: 'spell-1',
  name: 'Fireball',
  level: 3,
  school: 'Evocation',
  castingTime: '1 action',
  range: '150 feet',
  components: 'V, S, M',
  duration: 'Instantaneous',
  description: 'A bright streak…',
  classes: ['Wizard', 'Sorcerer'],
  ritual: false,
  concentration: false,
  material: 'a tiny ball of bat guano and sulfur',
  source: 'SRD',
  contentSource: 'srd',
};

describe('toSpellEntry (shared mapper, re-exported by guided spell-rules)', () => {
  it('maps catalog metadata, sets material from the components/material, links spellId', () => {
    expect(toSpellEntry(srdFireball)).toEqual({
      level: 3,
      name: 'Fireball',
      prepared: true, // leveled spells default prepared
      castingTime: '1 action',
      range: '150 feet',
      concentration: false,
      ritual: false,
      material: true,
      spellId: 'spell-1',
    });
  });

  it('marks a cantrip as not prepared (level 0)', () => {
    const cantrip = { ...srdFireball, id: 's2', name: 'Fire Bolt', level: 0, material: undefined };
    expect(toSpellEntry(cantrip).prepared).toBe(false);
  });
});

describe('addSpellEntry', () => {
  it('appends without mutating the original', () => {
    const next = addSpellEntry(spells, { level: 2, name: 'Misty Step' });
    expect(next).toHaveLength(4);
    expect(next[3].name).toBe('Misty Step');
    expect(spells).toHaveLength(3);
  });
});

describe('removeSpellEntryAt', () => {
  it('removes the entry at the index', () => {
    const next = removeSpellEntryAt(spells, 1);
    expect(next.map(s => s.name)).toEqual(['Fire Bolt', 'Fireball']);
  });

  it('is a no-op for an out-of-range index', () => {
    expect(removeSpellEntryAt(spells, 9)).toHaveLength(3);
  });
});

describe('togglePreparedAt', () => {
  it('flips the prepared flag at the index', () => {
    expect(togglePreparedAt(spells, 1)[1].prepared).toBe(false);
    expect(togglePreparedAt(spells, 2)[2].prepared).toBe(true);
  });

  it('treats an absent prepared flag as false → true', () => {
    expect(togglePreparedAt(spells, 0)[0].prepared).toBe(true);
  });

  it('does not mutate the original', () => {
    togglePreparedAt(spells, 1);
    expect(spells[1].prepared).toBe(true);
  });

  it('leaves an always-prepared entry alone (VEG-711)', () => {
    const list: SpellEntry[] = [{ level: 1, name: 'Bane', prepared: true, alwaysPrepared: true }];
    expect(togglePreparedAt(list, 0)).toEqual(list);
  });
});

describe('spellPreparationSummary with always-prepared entries (VEG-707)', () => {
  // Each list holds exactly the allowance of counted spells plus one
  // always-prepared cantrip and one always-prepared leveled spell. Counting
  // either would push its category over the limit. The leveled one also has
  // `prepared: true`, as every always-prepared entry does, so the prepared-mode
  // filter alone does not drop it.
  const alwaysCantrip: SpellEntry = {
    level: 0,
    name: 'Thaumaturgy',
    prepared: true,
    alwaysPrepared: true,
  };
  const alwaysLeveled: SpellEntry = {
    level: 1,
    name: 'Bane',
    prepared: true,
    alwaysPrepared: true,
  };

  it('leaves always-prepared entries out of both counts for a prepared-column class', () => {
    const cleric: ClassSpellcasting = {
      ability: 'Wisdom',
      cantripsKnown: { 1: 2 },
      preparedSpells: { 1: 2 },
    };
    const list: SpellEntry[] = [
      { level: 0, name: 'Guidance' },
      { level: 0, name: 'Light' },
      alwaysCantrip,
      { level: 1, name: 'Bless', prepared: true },
      { level: 1, name: 'Cure Wounds', prepared: true },
      { level: 1, name: 'Healing Word', prepared: false },
      alwaysLeveled,
    ];

    expect(spellPreparationSummary(cleric, 1, 3, list)).toEqual({
      cantrips: { count: 2, allowed: 2, over: false },
      leveled: { count: 2, allowed: 2, mode: 'prepared', over: false },
    });
  });

  it('leaves always-prepared entries out of both counts for a spellsKnown class', () => {
    const sorcerer: ClassSpellcasting = {
      ability: 'Charisma',
      cantripsKnown: { 1: 2 },
      spellsKnown: { 1: 2 },
    };
    const list: SpellEntry[] = [
      { level: 0, name: 'Fire Bolt' },
      { level: 0, name: 'Mage Hand' },
      alwaysCantrip,
      { level: 1, name: 'Burning Hands', prepared: true },
      { level: 1, name: 'Shield', prepared: false },
      alwaysLeveled,
    ];

    expect(spellPreparationSummary(sorcerer, 1, 0, list)).toEqual({
      cantrips: { count: 2, allowed: 2, over: false },
      leveled: { count: 2, allowed: 2, mode: 'known', over: false },
    });
  });
});

/** A catalog spell with the Fireball metadata and its own identity. */
function catalogSpell(over: Partial<SrdSpell> = {}): SrdSpell {
  return { ...srdFireball, ...over };
}

describe('isPrepared (VEG-711)', () => {
  it('is true for a prepared entry', () => {
    expect(isPrepared({ level: 1, name: 'Bless', prepared: true })).toBe(true);
  });

  it('is true for an always-prepared entry whose prepared flag is off or absent', () => {
    expect(isPrepared({ level: 1, name: 'Bless', prepared: false, alwaysPrepared: true })).toBe(
      true
    );
    expect(isPrepared({ level: 1, name: 'Bless', alwaysPrepared: true })).toBe(true);
  });

  it('is false when neither flag is set', () => {
    expect(isPrepared({ level: 1, name: 'Bless' })).toBe(false);
    expect(isPrepared({ level: 1, name: 'Bless', prepared: false, alwaysPrepared: false })).toBe(
      false
    );
  });
});

describe('findSpellEntryIndex (VEG-711)', () => {
  const bless = { id: 'bless-id', name: 'Bless', level: 1 };

  it('matches by spellId, whatever the stored name', () => {
    const list: SpellEntry[] = [
      { level: 1, name: 'Bane', spellId: 'bane-id' },
      { level: 1, name: 'My blessing', spellId: 'bless-id' },
    ];
    expect(findSpellEntryIndex(list, bless)).toBe(1);
  });

  it('prefers a later id match over an earlier name match', () => {
    const list: SpellEntry[] = [
      { level: 1, name: 'Bless' },
      { level: 1, name: 'Bless', spellId: 'bless-id' },
    ];
    expect(findSpellEntryIndex(list, bless)).toBe(1);
  });

  it('matches an unlinked entry by name and level', () => {
    const list: SpellEntry[] = [
      { level: 2, name: 'Bless' },
      { level: 1, name: 'Bless' },
    ];
    expect(findSpellEntryIndex(list, bless)).toBe(1);
  });

  it('ignores case and surrounding whitespace in the name', () => {
    expect(findSpellEntryIndex([{ level: 1, name: '  bLESS ' }], bless)).toBe(0);
    expect(findSpellEntryIndex([{ level: 1, name: 'Bless' }], { ...bless, name: ' BLESS ' })).toBe(
      0
    );
  });

  it('does not match a name whose entry links a different spell', () => {
    expect(
      findSpellEntryIndex([{ level: 1, name: 'Bless', spellId: 'homebrew-bless' }], bless)
    ).toBe(-1);
  });

  it('returns -1 when nothing matches', () => {
    expect(findSpellEntryIndex(spells, bless)).toBe(-1);
    expect(findSpellEntryIndex([], bless)).toBe(-1);
  });
});

describe('prepareSpell (VEG-711)', () => {
  const bless = catalogSpell({ id: 'bless-id', name: 'Bless', level: 1 });
  const light = catalogSpell({ id: 'light-id', name: 'Light', level: 0 });

  it('appends a leveled spell as a prepared, linked entry', () => {
    const before = structuredClone(spells);
    const next = prepareSpell(spells, bless);
    expect(next).toEqual([...before, toSpellEntry(bless)]);
    expect(next[3].prepared).toBe(true);
    expect(spells).toEqual(before);
  });

  it('appends a cantrip unprepared', () => {
    const next = prepareSpell([], light);
    expect(next).toEqual([toSpellEntry(light)]);
    expect(next[0].prepared).toBe(false);
  });

  it('prepares an existing unprepared entry without duplicating it or changing its other fields', () => {
    const list: SpellEntry[] = [
      {
        level: 1,
        name: 'Bless',
        prepared: false,
        notes: 'Use on the rogue',
        range: 'Sight',
        spellId: 'bless-id',
      },
    ];
    const before = structuredClone(list);
    expect(prepareSpell(list, bless)).toEqual([{ ...before[0], prepared: true }]);
    expect(list).toEqual(before);
  });

  it('links a leveled entry typed by hand, fills in the catalog fields and keeps its own', () => {
    const list: SpellEntry[] = [
      { level: 1, name: 'bless', prepared: false, notes: 'Use on the rogue', alwaysPrepared: true },
    ];
    const before = structuredClone(list);
    expect(prepareSpell(list, bless)).toEqual([
      {
        ...toSpellEntry(bless),
        prepared: true,
        notes: 'Use on the rogue',
        alwaysPrepared: true,
      },
    ]);
    expect(list).toEqual(before);
  });

  it.each([true, false])(
    'links a cantrip typed by hand and keeps its prepared value %s',
    prepared => {
      const list: SpellEntry[] = [{ level: 0, name: 'Light', prepared, notes: 'On my shield' }];
      expect(prepareSpell(list, light)).toEqual([
        { ...toSpellEntry(light), prepared, notes: 'On my shield' },
      ]);
    }
  );

  it('moves an unlinked entry to the second of two class spells that share its name', () => {
    const homebrew = catalogSpell({ id: 'bless-hb', name: 'Bless', level: 1 });
    const list: SpellEntry[] = [{ level: 1, name: 'Bless', prepared: true }];
    const held = (entries: SpellEntry[]) =>
      buildSpellDrawerGroups([bless, homebrew], entries)[0].rows.map(r => [r.key, !!r.entry]);
    expect(held(list)).toEqual([
      ['bless-id', true],
      ['bless-hb', false],
    ]);

    const second = prepareSpell(list, homebrew);
    expect(held(second)).toEqual([
      ['bless-id', false],
      ['bless-hb', true],
    ]);
    // Linked now, so the first spell gets an entry of its own.
    expect(held(prepareSpell(second, bless))).toEqual([
      ['bless-id', true],
      ['bless-hb', true],
    ]);
  });

  it('leaves a cantrip the character already has as it is', () => {
    const list: SpellEntry[] = [{ level: 0, name: 'Light', prepared: false, spellId: 'light-id' }];
    const next = prepareSpell(list, light);
    expect(next).toEqual(list);
    expect(next).not.toBe(list);
  });
});

describe('unprepareSpellAt (VEG-711)', () => {
  it('removes a leveled entry without notes', () => {
    const before = structuredClone(spells);
    expect(unprepareSpellAt(spells, 1)).toEqual([before[0], before[2]]);
    expect(spells).toEqual(before);
  });

  it('keeps a leveled entry with notes, unprepared', () => {
    const list: SpellEntry[] = [{ level: 1, name: 'Bless', prepared: true, notes: 'Rogue first' }];
    const before = structuredClone(list);
    expect(unprepareSpellAt(list, 0)).toEqual([
      { level: 1, name: 'Bless', prepared: false, notes: 'Rogue first' },
    ]);
    expect(list).toEqual(before);
  });

  describe('with keepEntry', () => {
    it.each([undefined, 'Rogue first'])('keeps a leveled entry whose notes are %j', notes => {
      const list: SpellEntry[] = [{ level: 1, name: 'Bless', prepared: true, notes }];
      const before = structuredClone(list);
      expect(unprepareSpellAt(list, 0, { keepEntry: true })).toEqual([
        { ...before[0], prepared: false },
      ]);
      expect(list).toEqual(before);
    });

    it('still removes a cantrip', () => {
      expect(unprepareSpellAt([{ level: 0, name: 'Light' }], 0, { keepEntry: true })).toEqual([]);
    });

    it('still leaves an always-prepared entry alone', () => {
      const list: SpellEntry[] = [{ level: 1, name: 'Bane', prepared: true, alwaysPrepared: true }];
      expect(unprepareSpellAt(list, 0, { keepEntry: true })).toEqual(list);
    });
  });

  it('treats whitespace-only notes as blank', () => {
    expect(
      unprepareSpellAt([{ level: 1, name: 'Bless', prepared: true, notes: '  \n' }], 0)
    ).toEqual([]);
  });

  it('removes a cantrip even when it has notes', () => {
    expect(unprepareSpellAt([{ level: 0, name: 'Light', notes: 'On my shield' }], 0)).toEqual([]);
  });

  it('is a no-op for an always-prepared entry', () => {
    const list: SpellEntry[] = [{ level: 1, name: 'Bane', prepared: true, alwaysPrepared: true }];
    const next = unprepareSpellAt(list, 0);
    expect(next).toEqual(list);
    expect(next).not.toBe(list);
  });

  it.each([-1, 3])('is a no-op for the out-of-range index %i', index => {
    const next = unprepareSpellAt(spells, index);
    expect(next).toEqual(spells);
    expect(next).not.toBe(spells);
  });
});

describe('setAlwaysPreparedAt (VEG-711)', () => {
  it('sets both flags when turned on, for that entry only', () => {
    const before = structuredClone(spells);
    expect(setAlwaysPreparedAt(spells, 2, true)).toEqual([
      before[0],
      before[1],
      { ...before[2], prepared: true, alwaysPrepared: true },
    ]);
    expect(spells).toEqual(before);
  });

  it.each([true, false])('drops the key and keeps prepared: %s when turned off', prepared => {
    const list: SpellEntry[] = [{ level: 1, name: 'Bane', prepared, alwaysPrepared: true }];
    const before = structuredClone(list);
    const [entry] = setAlwaysPreparedAt(list, 0, false);
    expect(entry).not.toHaveProperty('alwaysPrepared');
    expect(entry).toEqual({ level: 1, name: 'Bane', prepared });
    expect(list).toEqual(before);
  });

  it('is a no-op for an out-of-range index', () => {
    expect(setAlwaysPreparedAt(spells, 9, true)).toEqual(spells);
  });
});

describe('buildSpellDrawerGroups (VEG-711)', () => {
  const light = catalogSpell({ id: 'light-id', name: 'Light', level: 0 });
  const bless = catalogSpell({ id: 'bless-id', name: 'Bless', level: 1 });
  const bane = catalogSpell({ id: 'bane-id', name: 'Bane', level: 1 });
  const aid = catalogSpell({ id: 'aid-id', name: 'Aid', level: 2 });

  /** Group ids with their row names, for order and membership assertions. */
  function outline(groups: ReturnType<typeof buildSpellDrawerGroups>) {
    return groups.map(g => [g.id, g.rows.map(r => r.name)]);
  }

  it('orders always prepared, cantrips, then levels ascending, with rows sorted by name', () => {
    const entries: SpellEntry[] = [
      { level: 2, name: 'Zone of Truth', prepared: true, alwaysPrepared: true },
      { level: 1, name: 'Command', prepared: true, alwaysPrepared: true },
    ];
    const groups = buildSpellDrawerGroups([aid, bless, light, bane], entries);
    expect(outline(groups)).toEqual([
      ['always', ['Command', 'Zone of Truth']],
      ['cantrips', ['Light']],
      ['level-1', ['Bane', 'Bless']],
      ['level-2', ['Aid']],
    ]);
    expect(groups.map(g => g.label)).toEqual(['Always prepared', 'Cantrips', 'Level 1', 'Level 2']);
  });

  it('joins a class spell to its entry and stored index', () => {
    const entries: SpellEntry[] = [
      { level: 2, name: 'Aid', spellId: 'aid-id', prepared: true },
      { level: 1, name: 'bless', prepared: false, notes: 'typed by hand' },
    ];
    expect(buildSpellDrawerGroups([bless, bane], entries)[0].rows).toEqual([
      { key: 'bane-id', name: 'Bane', level: 1, spell: bane },
      { key: 'bless-id', name: 'Bless', level: 1, spell: bless, entry: entries[1], entryIndex: 1 },
    ]);
  });

  it('lists an always-prepared class spell only in the always group', () => {
    const entries: SpellEntry[] = [
      { level: 1, name: 'Bless', spellId: 'bless-id', prepared: true, alwaysPrepared: true },
    ];
    expect(outline(buildSpellDrawerGroups([bless, bane], entries))).toEqual([
      ['always', ['Bless']],
      ['level-1', ['Bane']],
    ]);
  });

  it('puts an entry missing from the class list in its level group, without a catalog spell', () => {
    const entries: SpellEntry[] = [
      { level: 0, name: 'Fire Bolt' },
      { level: 1, name: 'Shield', spellId: 'shield-id', prepared: true },
    ];
    const groups = buildSpellDrawerGroups([bless], entries);
    expect(groups.map(g => g.id)).toEqual(['cantrips', 'level-1']);
    const shield = groups[1].rows[1];
    expect(shield).toEqual({
      key: 'entry-1',
      name: 'Shield',
      level: 1,
      entry: entries[1],
      entryIndex: 1,
    });
    expect(shield).not.toHaveProperty('spell');
  });

  it("still lists the character's entries when the class list is empty", () => {
    expect(outline(buildSpellDrawerGroups([], spells))).toEqual([
      ['cantrips', ['Fire Bolt']],
      ['level-1', ['Shield']],
      ['level-3', ['Fireball']],
    ]);
  });

  it('returns no groups when both lists are empty', () => {
    expect(buildSpellDrawerGroups([], [])).toEqual([]);
  });

  it('gives an unlinked entry to one row when two class spells share its name and level', () => {
    const homebrew = catalogSpell({ id: 'homebrew-bless', name: 'Bless', level: 1 });
    const entries: SpellEntry[] = [{ level: 1, name: 'Bless', prepared: true }];
    const [group] = buildSpellDrawerGroups([bless, homebrew], entries);
    expect(group.rows.map(r => [r.key, r.entryIndex])).toEqual([
      ['bless-id', 0],
      ['homebrew-bless', undefined],
    ]);
  });

  it('gives duplicate entries of one spell their own rows with distinct keys', () => {
    const entries: SpellEntry[] = [
      { level: 1, name: 'Shield', spellId: 'shield-id' },
      { level: 1, name: 'Shield', spellId: 'shield-id' },
    ];
    const [group] = buildSpellDrawerGroups([], entries);
    expect(group.rows.map(r => [r.key, r.entryIndex])).toEqual([
      ['entry-0', 0],
      ['entry-1', 1],
    ]);
  });

  it('does not mutate or reorder either input', () => {
    const classSpells = [bless, aid, bane];
    const entries: SpellEntry[] = [
      { level: 1, name: 'Shield' },
      { level: 1, name: 'Bless', alwaysPrepared: true, prepared: true },
    ];
    const before = structuredClone({ classSpells, entries });
    buildSpellDrawerGroups(classSpells, entries);
    expect({ classSpells, entries }).toEqual(before);
  });
});
