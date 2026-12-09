import { describe, it, expect } from 'vitest';
import type { ClassSpellcasting, SpellEntry, SrdSpell } from '@/lib/types';
import {
  abilityModForName,
  cantripCount,
  leveledSpellAllowance,
  spellPreparationSummary,
  toSpellEntry,
} from '../spell-rules';

const WIZARD_SC: ClassSpellcasting = {
  ability: 'Intelligence',
  cantripsKnown: { 1: 3, 4: 4 },
  preparedFormula: 'level + intelligence modifier',
};

const SORCERER_SC: ClassSpellcasting = {
  ability: 'Charisma',
  cantripsKnown: { 1: 4 },
  spellsKnown: { 1: 2, 2: 3 },
};

// Half-caster: no slots at level 1, slots from level 2 (mirrors HALF_CASTER_SLOTS).
const PALADIN_SC: ClassSpellcasting = {
  ability: 'Charisma',
  preparedFormula: 'level / 2 + charisma modifier',
  spellSlotProgression: { 1: {}, 2: { 1: 2 } },
};

const baseScores = {
  strength: 10,
  dexterity: 10,
  constitution: 10,
  intelligence: 16, // +3
  wisdom: 8, // -1
  charisma: 10, // +0
};

describe('abilityModForName', () => {
  it('maps a spellcasting ability name to its modifier', () => {
    expect(abilityModForName(baseScores, 'Intelligence')).toBe(3);
    expect(abilityModForName(baseScores, 'Wisdom')).toBe(-1);
  });

  it('returns 0 for an unknown ability name', () => {
    expect(abilityModForName(baseScores, '')).toBe(0);
  });
});

describe('cantripCount', () => {
  it('reads the cantrips-known table at the given level', () => {
    expect(cantripCount(WIZARD_SC, 1)).toBe(3);
    expect(cantripCount(SORCERER_SC, 1)).toBe(4);
  });

  it('is 0 when the class has no cantrips at that level', () => {
    expect(cantripCount(PALADIN_SC, 1)).toBe(0);
    expect(cantripCount({ ability: 'Wisdom' }, 1)).toBe(0);
  });
});

describe('leveledSpellAllowance', () => {
  it('uses the spells-known table for known casters', () => {
    expect(leveledSpellAllowance(SORCERER_SC, 1, 0)).toEqual({ count: 2, mode: 'known' });
  });

  it('evaluates "level + ability modifier" for prepared casters', () => {
    // L1 wizard, INT +3 → 1 + 3 = 4 prepared.
    expect(leveledSpellAllowance(WIZARD_SC, 1, 3)).toEqual({ count: 4, mode: 'prepared' });
  });

  it('gives a half-caster no prepared spells until it gains slots', () => {
    // L1 paladin: no slots yet → 0, despite the min-1 clamp.
    expect(leveledSpellAllowance(PALADIN_SC, 1, 2)).toEqual({ count: 0, mode: 'prepared' });
    // L2 paladin, CHA +2 → floor(2/2)=1 + 2 = 3 prepared.
    expect(leveledSpellAllowance(PALADIN_SC, 2, 2)).toEqual({ count: 3, mode: 'prepared' });
  });

  it('clamps a casting prepared caster to a minimum of 1', () => {
    // Full caster with slots but a negative mod → 1 + (-1) = 0 → clamped to 1.
    const lowMod: ClassSpellcasting = {
      ability: 'Wisdom',
      preparedFormula: 'level + wisdom modifier',
      spellSlotProgression: { 1: { 1: 2 } },
    };
    expect(leveledSpellAllowance(lowMod, 1, -1)).toEqual({ count: 1, mode: 'prepared' });
  });

  it('assumes a prepared caster with no slot data casts (min 1)', () => {
    // No spellSlotProgression → don't zero out; fall back to the formula (min 1).
    expect(
      leveledSpellAllowance(
        { ability: 'Intelligence', preparedFormula: 'level + intelligence modifier' },
        1,
        0
      )
    ).toEqual({ count: 1, mode: 'prepared' });
  });

  it('known count is taken verbatim (can be 0, e.g. L1 ranger)', () => {
    expect(leveledSpellAllowance({ ability: 'Wisdom', spellsKnown: { 1: 0 } }, 1, 3)).toEqual({
      count: 0,
      mode: 'known',
    });
  });

  describe('Prepared Spells column (VEG-626)', () => {
    const column = (values: number[]) =>
      Object.fromEntries(values.map((count, i) => [i + 1, count]));
    // Slots at every level, so castsAtLevel never zeroes these out.
    const everyLevelSlots = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [i + 1, { 1: 2 }])
    );

    const CLERIC_COLUMN = column([
      4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22,
    ]);
    const PALADIN_COLUMN = column([
      2, 3, 4, 5, 6, 6, 7, 7, 9, 9, 10, 10, 11, 11, 12, 12, 14, 14, 15, 15,
    ]);
    const WIZARD_COLUMN = column([
      4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 18, 19, 21, 22, 23, 24, 25,
    ]);

    const CLERIC_COL_SC: ClassSpellcasting = {
      ability: 'Wisdom',
      spellSlotProgression: everyLevelSlots,
      preparedSpells: CLERIC_COLUMN,
    };
    const PALADIN_COL_SC: ClassSpellcasting = {
      ability: 'Charisma',
      spellSlotProgression: everyLevelSlots,
      preparedSpells: PALADIN_COLUMN,
    };
    const WIZARD_COL_SC: ClassSpellcasting = {
      ability: 'Intelligence',
      spellSlotProgression: everyLevelSlots,
      preparedSpells: WIZARD_COLUMN,
    };

    const BY_NAME = { Paladin: PALADIN_COL_SC, Cleric: CLERIC_COL_SC, Wizard: WIZARD_COL_SC };

    it.each([
      ['Paladin', 1, 3, 2],
      ['Paladin', 1, 0, 2],
      ['Paladin', 5, 3, 6],
      ['Cleric', 5, 3, 9],
      ['Wizard', 1, 3, 4],
      ['Wizard', 3, 3, 6],
    ] as const)(
      'reads the column: %s level %i with modifier %i prepares %i',
      (name, level, mod, count) => {
        expect(leveledSpellAllowance(BY_NAME[name], level, mod)).toEqual({
          count,
          mode: 'prepared',
        });
      }
    );

    it('ignores a negative ability modifier', () => {
      expect(leveledSpellAllowance(CLERIC_COL_SC, 1, -3)).toEqual({ count: 4, mode: 'prepared' });
    });

    it('returns a column value of 0 as 0, with no minimum of 1', () => {
      const sc: ClassSpellcasting = {
        ability: 'Wisdom',
        spellSlotProgression: { 1: { 1: 2 } },
        preparedSpells: { 1: 0 },
      };
      expect(leveledSpellAllowance(sc, 1, 3)).toEqual({ count: 0, mode: 'prepared' });
    });

    it('prepares 0 at a level with no slots yet', () => {
      const sc: ClassSpellcasting = {
        ability: 'Charisma',
        spellSlotProgression: { 1: {} },
        preparedSpells: { 1: 2 },
      };
      expect(leveledSpellAllowance(sc, 1, 3)).toEqual({ count: 0, mode: 'prepared' });
    });

    it('prepares 0 at a level missing from the column', () => {
      const sc: ClassSpellcasting = {
        ability: 'Wisdom',
        spellSlotProgression: { 1: { 1: 2 }, 2: { 1: 3 } },
        preparedSpells: { 1: 4 },
      };
      expect(leveledSpellAllowance(sc, 2, 3)).toEqual({ count: 0, mode: 'prepared' });
    });

    it('uses the column over the formula when a class has both', () => {
      // The formula would give 5 + 3 = 8; the column says 9.
      const both: ClassSpellcasting = {
        ...CLERIC_COL_SC,
        preparedFormula: 'level + wisdom modifier',
      };
      expect(leveledSpellAllowance(both, 5, 3)).toEqual({ count: 9, mode: 'prepared' });
    });

    describe('a partial column with a formula', () => {
      const partial: ClassSpellcasting = {
        ability: 'Wisdom',
        spellSlotProgression: { 1: { 1: 2 }, 2: { 1: 3 }, 3: {} },
        preparedSpells: { 1: 7 },
        preparedFormula: 'level + wisdom modifier',
      };

      it('uses the column at a level the column covers', () => {
        // The formula would give 1 + 3 = 4; the column says 7.
        expect(leveledSpellAllowance(partial, 1, 3)).toEqual({ count: 7, mode: 'prepared' });
      });

      it('uses the formula at a level the column leaves out', () => {
        // 2 + 3 = 5.
        expect(leveledSpellAllowance(partial, 2, 3)).toEqual({ count: 5, mode: 'prepared' });
      });

      it('uses the formula when the column is empty', () => {
        const empty: ClassSpellcasting = { ...partial, preparedSpells: {} };
        expect(leveledSpellAllowance(empty, 2, 3)).toEqual({ count: 5, mode: 'prepared' });
      });

      it('prepares 0 at a level with no slots', () => {
        expect(leveledSpellAllowance(partial, 3, 3)).toEqual({ count: 0, mode: 'prepared' });
      });
    });

    it('reports the column value as the leveled allowance in spellPreparationSummary', () => {
      const spells: SpellEntry[] = [
        { level: 1, name: 'Bless', prepared: true },
        { level: 1, name: 'Command', prepared: false },
      ];
      // Formula would give 5 + 3 = 8 if it ran; the column gives 9.
      expect(spellPreparationSummary(CLERIC_COL_SC, 5, 3, spells).leveled).toEqual({
        count: 1,
        allowed: 9,
        mode: 'prepared',
        over: false,
      });
    });
  });
});

describe('spellPreparationSummary', () => {
  const wizardSpells: SpellEntry[] = [
    { level: 0, name: 'Fire Bolt' },
    { level: 0, name: 'Mage Hand' },
    { level: 1, name: 'Magic Missile', prepared: true },
    { level: 1, name: 'Shield', prepared: false },
    { level: 3, name: 'Fireball', prepared: true },
  ];

  it('counts cantrips by level-0 entries and leveled by *prepared* count for prepared casters', () => {
    // Wizard L1, INT +3 → leveled allowance 4 (prepared); cantrips allowed 3.
    // prepared leveled = Magic Missile + Fireball = 2; cantrips present = 2.
    expect(spellPreparationSummary(WIZARD_SC, 1, 3, wizardSpells)).toEqual({
      cantrips: { count: 2, allowed: 3, over: false },
      leveled: { count: 2, allowed: 4, mode: 'prepared', over: false },
    });
  });

  it('flags leveled over-limit (non-blocking) when prepared exceeds the allowance', () => {
    const sc: ClassSpellcasting = {
      ability: 'Intelligence',
      preparedFormula: 'level + intelligence modifier',
      spellSlotProgression: { 1: { 1: 2 } },
    };
    // L1 + (-2) = -1 → clamped to 1 allowed; 2 prepared → over.
    expect(spellPreparationSummary(sc, 1, -2, wizardSpells).leveled).toEqual({
      count: 2,
      allowed: 1,
      mode: 'prepared',
      over: true,
    });
  });

  it('counts every leveled spell (not just prepared) for known casters', () => {
    const knownSpells: SpellEntry[] = [
      { level: 0, name: 'Fire Bolt' },
      { level: 1, name: 'Mage Armor', prepared: false },
      { level: 1, name: 'Magic Missile', prepared: true },
      { level: 1, name: 'Shield', prepared: false },
    ];
    // Sorcerer L1 known = 2; 3 leveled spells listed → over (known is the list size).
    expect(spellPreparationSummary(SORCERER_SC, 1, 0, knownSpells)).toEqual({
      cantrips: { count: 1, allowed: 4, over: false },
      leveled: { count: 3, allowed: 2, mode: 'known', over: true },
    });
  });

  it('flags cantrips over the allowance independently of leveled spells', () => {
    const cantrips: SpellEntry[] = [
      { level: 0, name: 'A' },
      { level: 0, name: 'B' },
      { level: 0, name: 'C' },
      { level: 0, name: 'D' },
    ];
    // Wizard cantrips allowed at L1 = 3; 4 present → over.
    expect(spellPreparationSummary(WIZARD_SC, 1, 3, cantrips).cantrips).toEqual({
      count: 4,
      allowed: 3,
      over: true,
    });
  });
});

describe('toSpellEntry', () => {
  const fireBolt: SrdSpell = {
    id: '11111111-1111-1111-1111-111111111111',
    name: 'Fire Bolt',
    level: 0,
    school: 'Evocation',
    castingTime: '1 action',
    range: '120 feet',
    components: 'V, S',
    duration: 'Instantaneous',
    description: '…',
    classes: ['Sorcerer', 'Wizard'],
    ritual: false,
    concentration: false,
    source: 'SRD',
    contentSource: 'srd',
  };
  const web: SrdSpell = {
    id: '22222222-2222-2222-2222-222222222222',
    name: 'Web',
    level: 2,
    school: 'Conjuration',
    castingTime: '1 action',
    range: '60 feet',
    components: 'V, S, M (spiderweb)',
    duration: 'Concentration, up to 1 hour',
    description: '…',
    classes: ['Sorcerer', 'Wizard'],
    ritual: false,
    concentration: true,
    material: 'a bit of spiderweb',
    source: 'SRD',
    contentSource: 'srd',
  };

  it('maps catalog metadata and links the spell id; cantrips are prepared:false', () => {
    expect(toSpellEntry(fireBolt)).toEqual({
      level: 0,
      name: 'Fire Bolt',
      prepared: false,
      castingTime: '1 action',
      range: '120 feet',
      concentration: false,
      ritual: false,
      material: false,
      spellId: '11111111-1111-1111-1111-111111111111',
    });
  });

  it('leveled spells are prepared:true and derive the material flag from components', () => {
    const entry = toSpellEntry(web);
    expect(entry.prepared).toBe(true);
    expect(entry.concentration).toBe(true);
    expect(entry.material).toBe(true);
    expect(entry.level).toBe(2);
    expect(entry.spellId).toBe('22222222-2222-2222-2222-222222222222');
  });
});
