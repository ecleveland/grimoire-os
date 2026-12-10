import { SKILL_ABILITY_MAP } from '@grimoire-os/shared';
import { srdClasses } from './classes';

const ALL_CLASSES = [
  'Barbarian',
  'Bard',
  'Cleric',
  'Druid',
  'Fighter',
  'Monk',
  'Paladin',
  'Ranger',
  'Rogue',
  'Sorcerer',
  'Warlock',
  'Wizard',
];
const FULL_CASTERS = ['Bard', 'Cleric', 'Druid', 'Sorcerer', 'Wizard'];
const HALF_CASTERS = ['Paladin', 'Ranger'];
const PACT_CASTER = 'Warlock';
const NON_CASTERS = ['Barbarian', 'Fighter', 'Monk', 'Rogue'];

// A `Set` rather than `in`/`hasOwnProperty` on the map: `'toString' in obj` is
// true for every object, so a seeded skill named after an Object.prototype
// member would slip past that check.
const CANONICAL_SKILLS = new Set(Object.keys(SKILL_ABILITY_MAP));

const CANTRIP_CASTERS = ['Bard', 'Cleric', 'Druid', 'Sorcerer', 'Warlock', 'Wizard'];
const NO_CANTRIP_CASTERS = ['Paladin', 'Ranger'];
const SPELLS_KNOWN_CLASSES = ['Bard', 'Ranger', 'Sorcerer', 'Warlock'];
const PREPARED_CLASSES = ['Cleric', 'Druid', 'Paladin', 'Wizard'];

function getClass(name: string) {
  const cls = srdClasses.find(c => c.name === name);
  if (!cls) throw new Error(`Class "${name}" not found in seed data`);
  return cls;
}

describe('SRD class seed data — spell slot progression', () => {
  describe('full casters', () => {
    it.each(FULL_CASTERS)('%s should have spellSlotProgression for levels 1–20', name => {
      const cls = getClass(name);
      const prog = cls.spellcasting?.spellSlotProgression;
      expect(prog).toBeDefined();

      for (let level = 1; level <= 20; level++) {
        expect(prog![level]).toBeDefined();
        expect(Object.keys(prog![level]).length).toBeGreaterThan(0);
      }
    });

    it.each(FULL_CASTERS)('%s should have 9th-level slots at character level 17+', name => {
      const prog = getClass(name).spellcasting!.spellSlotProgression!;
      for (let level = 17; level <= 20; level++) {
        expect(prog[level][9]).toBeGreaterThanOrEqual(1);
      }
    });

    it.each(FULL_CASTERS)('%s should start with 2 first-level slots at character level 1', name => {
      const prog = getClass(name).spellcasting!.spellSlotProgression!;
      expect(prog[1][1]).toBe(2);
    });

    it('all full casters should share the same progression table', () => {
      const tables = FULL_CASTERS.map(name => getClass(name).spellcasting!.spellSlotProgression);
      for (let i = 1; i < tables.length; i++) {
        expect(tables[i]).toEqual(tables[0]);
      }
    });
  });

  describe('half casters', () => {
    it.each(HALF_CASTERS)('%s should have spellSlotProgression for levels 1–20', name => {
      const cls = getClass(name);
      const prog = cls.spellcasting?.spellSlotProgression;
      expect(prog).toBeDefined();

      for (let level = 1; level <= 20; level++) {
        expect(prog![level]).toBeDefined();
      }
    });

    it.each(HALF_CASTERS)('%s should start with 2 first-level slots at level 1', name => {
      const prog = getClass(name).spellcasting!.spellSlotProgression!;
      expect(prog[1]).toEqual({ 1: 2 });
    });

    it.each(HALF_CASTERS)('%s should still have 2 first-level slots at level 2', name => {
      const prog = getClass(name).spellcasting!.spellSlotProgression!;
      expect(prog[2]).toEqual({ 1: 2 });
    });

    it.each(HALF_CASTERS)('%s should max at 5th-level slots (no 6th+)', name => {
      const prog = getClass(name).spellcasting!.spellSlotProgression!;
      for (let level = 1; level <= 20; level++) {
        for (const slotLevel of Object.keys(prog[level])) {
          expect(Number(slotLevel)).toBeLessThanOrEqual(5);
        }
      }
    });
  });

  describe('Warlock (Pact Magic)', () => {
    it('should have pactMagic flag set to true', () => {
      const warlock = getClass(PACT_CASTER);
      expect(warlock.spellcasting?.pactMagic).toBe(true);
    });

    it('should have pactSlotProgression for levels 1–20', () => {
      const prog = getClass(PACT_CASTER).spellcasting?.pactSlotProgression;
      expect(prog).toBeDefined();

      for (let level = 1; level <= 20; level++) {
        expect(prog![level]).toBeDefined();
        expect(prog![level].slots).toBeGreaterThanOrEqual(1);
        expect(prog![level].slotLevel).toBeGreaterThanOrEqual(1);
      }
    });

    it('should not have standard spellSlotProgression', () => {
      const warlock = getClass(PACT_CASTER);
      expect(warlock.spellcasting?.spellSlotProgression).toBeUndefined();
    });

    it('should cap at slot level 5', () => {
      const prog = getClass(PACT_CASTER).spellcasting!.pactSlotProgression!;
      for (let level = 1; level <= 20; level++) {
        expect(prog[level].slotLevel).toBeLessThanOrEqual(5);
      }
    });

    it('should have 4 slots at level 17+', () => {
      const prog = getClass(PACT_CASTER).spellcasting!.pactSlotProgression!;
      for (let level = 17; level <= 20; level++) {
        expect(prog[level].slots).toBe(4);
      }
    });
  });

  describe('non-casters', () => {
    it.each(NON_CASTERS)('%s should not have spellcasting', name => {
      const cls = getClass(name);
      expect(cls.spellcasting).toBeUndefined();
    });
  });

  describe('data integrity', () => {
    it('all casting classes should preserve their ability field', () => {
      const expected: Record<string, string> = {
        Bard: 'Charisma',
        Cleric: 'Wisdom',
        Druid: 'Wisdom',
        Paladin: 'Charisma',
        Ranger: 'Wisdom',
        Sorcerer: 'Charisma',
        Warlock: 'Charisma',
        Wizard: 'Intelligence',
      };

      for (const [name, ability] of Object.entries(expected)) {
        expect(getClass(name).spellcasting?.ability).toBe(ability);
      }
    });

    it('spell slot counts should be positive integers', () => {
      const allCasters = [...FULL_CASTERS, ...HALF_CASTERS];
      for (const name of allCasters) {
        const prog = getClass(name).spellcasting!.spellSlotProgression!;
        for (let level = 1; level <= 20; level++) {
          for (const count of Object.values(prog[level])) {
            expect(Number.isInteger(count)).toBe(true);
            expect(count).toBeGreaterThan(0);
          }
        }
      }
    });

    it('slot counts should never decrease as character level increases', () => {
      const allCasters = [...FULL_CASTERS, ...HALF_CASTERS];
      for (const name of allCasters) {
        const prog = getClass(name).spellcasting!.spellSlotProgression!;
        for (let level = 2; level <= 20; level++) {
          for (const [slotLevel, count] of Object.entries(prog[level])) {
            const prevCount = prog[level - 1][Number(slotLevel)] ?? 0;
            expect(count).toBeGreaterThanOrEqual(prevCount);
          }
        }
      }
    });
  });
});

describe('SRD class seed data — cantrips known progression', () => {
  describe('cantrip casters', () => {
    it.each(CANTRIP_CASTERS)('%s should have cantripsKnown for levels 1–20', name => {
      const prog = getClass(name).spellcasting?.cantripsKnown;
      expect(prog).toBeDefined();

      for (let level = 1; level <= 20; level++) {
        expect(prog![level]).toBeDefined();
        expect(prog![level]).toBeGreaterThan(0);
      }
    });

    it.each(CANTRIP_CASTERS)('%s cantrip count should never decrease', name => {
      const prog = getClass(name).spellcasting!.cantripsKnown!;
      for (let level = 2; level <= 20; level++) {
        expect(prog[level]).toBeGreaterThanOrEqual(prog[level - 1]);
      }
    });

    it.each(CANTRIP_CASTERS)('%s cantrip counts should be positive integers', name => {
      const prog = getClass(name).spellcasting!.cantripsKnown!;
      for (let level = 1; level <= 20; level++) {
        expect(Number.isInteger(prog[level])).toBe(true);
        expect(prog[level]).toBeGreaterThan(0);
      }
    });
  });

  describe('no-cantrip casters', () => {
    it.each(NO_CANTRIP_CASTERS)('%s should not have cantripsKnown', name => {
      expect(getClass(name).spellcasting?.cantripsKnown).toBeUndefined();
    });
  });

  describe('non-casters', () => {
    it.each(NON_CASTERS)('%s should not have cantripsKnown', name => {
      expect(getClass(name).spellcasting?.cantripsKnown).toBeUndefined();
    });
  });
});

describe('SRD class seed data — spells known / prepared formula', () => {
  const column = (values: number[]) => Object.fromEntries(values.map((count, i) => [i + 1, count]));

  describe('spells known classes', () => {
    it.each(SPELLS_KNOWN_CLASSES)('%s should have spellsKnown for levels 1–20', name => {
      const prog = getClass(name).spellcasting?.spellsKnown;
      expect(prog).toBeDefined();

      for (let level = 1; level <= 20; level++) {
        expect(prog![level]).toBeDefined();
        expect(Number.isInteger(prog![level])).toBe(true);
      }
    });

    it.each(SPELLS_KNOWN_CLASSES)('%s spells known should never decrease', name => {
      const prog = getClass(name).spellcasting!.spellsKnown!;
      for (let level = 2; level <= 20; level++) {
        expect(prog[level]).toBeGreaterThanOrEqual(prog[level - 1]);
      }
    });

    it.each(SPELLS_KNOWN_CLASSES)('%s should NOT have preparedFormula', name => {
      expect(getClass(name).spellcasting?.preparedFormula).toBeUndefined();
    });

    it('Ranger should know 2 spells at level 1', () => {
      expect(getClass('Ranger').spellcasting!.spellsKnown![1]).toBe(2);
    });

    // The SRD 5.2.1 class tables call this column "Prepared Spells". The key
    // stays spellsKnown because the character sheet reads it under that name.
    it.each([
      ['Bard', [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22]],
      ['Ranger', [2, 3, 4, 5, 6, 6, 7, 7, 9, 9, 10, 10, 11, 11, 12, 12, 14, 14, 15, 15]],
      ['Sorcerer', [2, 4, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22]],
      ['Warlock', [2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15]],
    ])('%s spellsKnown matches the SRD 5.2.1 Prepared Spells column', (name, values) => {
      expect(getClass(name).spellcasting!.spellsKnown).toEqual(column(values));
    });
  });

  describe('prepared casters', () => {
    // VEG-626. SRD 5.2.1 replaced the 2014 "level + modifier" formula with a
    // fixed Prepared Spells column per level.
    it.each([
      ['Cleric', [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22]],
      ['Druid', [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22]],
      ['Paladin', [2, 3, 4, 5, 6, 6, 7, 7, 9, 9, 10, 10, 11, 11, 12, 12, 14, 14, 15, 15]],
      ['Wizard', [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 18, 19, 21, 22, 23, 24, 25]],
    ])('%s preparedSpells matches the SRD 5.2.1 Prepared Spells column', (name, values) => {
      expect(getClass(name).spellcasting?.preparedSpells).toEqual(column(values));
    });

    it.each(PREPARED_CLASSES)('%s should NOT have preparedFormula', name => {
      expect(getClass(name).spellcasting?.preparedFormula).toBeUndefined();
    });

    it.each(PREPARED_CLASSES)('%s should NOT have spellsKnown', name => {
      expect(getClass(name).spellcasting?.spellsKnown).toBeUndefined();
    });
  });

  describe('known casters', () => {
    it.each(SPELLS_KNOWN_CLASSES)('%s should NOT have preparedSpells', name => {
      expect(getClass(name).spellcasting?.preparedSpells).toBeUndefined();
    });
  });

  describe('preparation change and spellbook (VEG-707)', () => {
    it.each([
      ['Cleric', 'long-rest'],
      ['Druid', 'long-rest'],
      ['Wizard', 'long-rest'],
      ['Paladin', 'long-rest-one'],
      ['Ranger', 'long-rest-one'],
      ['Bard', 'level-up'],
      ['Sorcerer', 'level-up'],
      ['Warlock', 'level-up'],
    ])('%s changes prepared spells on %s', (name, preparationChange) => {
      expect(getClass(name).spellcasting?.preparationChange).toBe(preparationChange);
    });

    it('Wizard keeps a spellbook of 6 plus 2 per level with ritual casting', () => {
      expect(getClass('Wizard').spellcasting?.spellbook).toEqual({
        initial: 6,
        perLevel: 2,
        ritualCasting: true,
      });
    });

    it.each(['Bard', 'Cleric', 'Druid', 'Paladin', 'Ranger', 'Sorcerer', 'Warlock'])(
      '%s has no spellbook',
      name => {
        expect(getClass(name).spellcasting).toBeDefined();
        expect(getClass(name).spellcasting?.spellbook).toBeUndefined();
      }
    );

    it.each(NON_CASTERS)('%s has neither preparationChange nor spellbook', name => {
      expect(getClass(name).spellcasting?.preparationChange).toBeUndefined();
      expect(getClass(name).spellcasting?.spellbook).toBeUndefined();
    });
  });

  describe('non-casters', () => {
    it.each(NON_CASTERS)('%s should not have spellsKnown or preparedFormula', name => {
      const cls = getClass(name);
      expect(cls.spellcasting?.spellsKnown).toBeUndefined();
      expect(cls.spellcasting?.preparedFormula).toBeUndefined();
    });

    it.each(NON_CASTERS)('%s should not have preparedSpells', name => {
      expect(getClass(name).spellcasting?.preparedSpells).toBeUndefined();
    });
  });
});

describe('SRD class seed data — starting equipment', () => {
  describe('all classes have equipment defined', () => {
    it.each(ALL_CLASSES)('%s should have equipmentChoices defined', name => {
      const cls = getClass(name);
      expect(cls.equipmentChoices).toBeDefined();
    });

    it.each(ALL_CLASSES)('%s should have at least one choice', name => {
      const eq = getClass(name).equipmentChoices;
      expect(eq.choices.length).toBeGreaterThanOrEqual(1);
    });

    it.each(ALL_CLASSES)('%s should have startingGold as a non-empty string', name => {
      const eq = getClass(name).equipmentChoices;
      expect(typeof eq.startingGold).toBe('string');
      expect(eq.startingGold.length).toBeGreaterThan(0);
    });
  });

  describe('choice structure validity', () => {
    it.each(ALL_CLASSES)('%s choices should have valid structure', name => {
      const eq = getClass(name).equipmentChoices;
      for (const choice of eq.choices) {
        expect(choice.choose).toBeGreaterThanOrEqual(1);
        expect(choice.from.length).toBeGreaterThan(0);
        for (const option of choice.from) {
          expect(option.items.length).toBeGreaterThan(0);
        }
      }
    });

    it.each(ALL_CLASSES)('%s items should have valid name and quantity', name => {
      const eq = getClass(name).equipmentChoices;
      const allItems = [
        ...eq.choices.flatMap(c => c.from.flatMap(o => o.items)),
        ...(eq.guaranteed ?? []),
      ];
      for (const item of allItems) {
        expect(typeof item.name).toBe('string');
        expect(item.name.length).toBeGreaterThan(0);
        expect(Number.isInteger(item.quantity)).toBe(true);
        expect(item.quantity).toBeGreaterThan(0);
      }
    });
  });

  describe('spot checks', () => {
    it('Fighter should have startingGold of "5d4 x 10 gp"', () => {
      expect(getClass('Fighter').equipmentChoices.startingGold).toBe('5d4 x 10 gp');
    });

    it('Wizard guaranteed items should include Spellbook', () => {
      const guaranteed = getClass('Wizard').equipmentChoices.guaranteed!;
      expect(guaranteed.some(i => i.name === 'Spellbook')).toBe(true);
    });

    it('Barbarian first choice should offer Greataxe', () => {
      const firstChoice = getClass('Barbarian').equipmentChoices.choices[0];
      const allItemNames = firstChoice.from.flatMap(o => o.items.map(i => i.name));
      expect(allItemNames).toContain('Greataxe');
    });

    it('Monk should have startingGold of "5d4 gp"', () => {
      expect(getClass('Monk').equipmentChoices.startingGold).toBe('5d4 gp');
    });

    it("Rogue guaranteed items should include Thieves' tools", () => {
      const guaranteed = getClass('Rogue').equipmentChoices.guaranteed!;
      expect(guaranteed.some(i => i.name === "Thieves' tools")).toBe(true);
    });
  });
});

describe('SRD class seed data — multiclassing', () => {
  const VALID_ABILITIES = [
    'Strength',
    'Dexterity',
    'Constitution',
    'Intelligence',
    'Wisdom',
    'Charisma',
  ];

  describe('all classes have multiclassing defined', () => {
    it.each(ALL_CLASSES)('%s should have multiclassing defined', name => {
      const cls = getClass(name);
      expect(cls.multiclassing).toBeDefined();
    });

    it.each(ALL_CLASSES)('%s should have at least one prerequisite', name => {
      const mc = getClass(name).multiclassing;
      expect(mc.prerequisites.length).toBeGreaterThanOrEqual(1);
    });

    it.each(ALL_CLASSES)(
      '%s prerequisites should require valid abilities with minimum 13',
      name => {
        const mc = getClass(name).multiclassing;
        for (const prereq of mc.prerequisites) {
          expect(VALID_ABILITIES).toContain(prereq.ability);
          expect(prereq.minimum).toBe(13);
        }
      }
    );

    it.each(ALL_CLASSES)('%s should have proficienciesGained as an array', name => {
      const mc = getClass(name).multiclassing;
      expect(Array.isArray(mc.proficienciesGained)).toBe(true);
    });

    it.each(ALL_CLASSES)('%s proficienciesGained items should be non-empty strings', name => {
      const mc = getClass(name).multiclassing;
      for (const prof of mc.proficienciesGained) {
        expect(typeof prof).toBe('string');
        expect(prof.length).toBeGreaterThan(0);
      }
    });
  });

  describe('caster type classification', () => {
    it.each(FULL_CASTERS)('%s should have casterType "full"', name => {
      expect(getClass(name).multiclassing.casterType).toBe('full');
    });

    it.each(HALF_CASTERS)('%s should have casterType "half"', name => {
      expect(getClass(name).multiclassing.casterType).toBe('half');
    });

    it('Warlock should have casterType "pact"', () => {
      expect(getClass('Warlock').multiclassing.casterType).toBe('pact');
    });

    it.each(NON_CASTERS)('%s should have casterType null', name => {
      expect(getClass(name).multiclassing.casterType).toBeNull();
    });
  });

  describe('prerequisite logic', () => {
    it('Fighter should have prerequisiteLogic "OR" (STR or DEX)', () => {
      const mc = getClass('Fighter').multiclassing;
      expect(mc.prerequisiteLogic).toBe('OR');
      const abilities = mc.prerequisites.map(p => p.ability);
      expect(abilities).toContain('Strength');
      expect(abilities).toContain('Dexterity');
    });

    it('classes without prerequisiteLogic default to AND', () => {
      const classesWithMultiplePrereqs = ALL_CLASSES.filter(name => {
        const mc = getClass(name).multiclassing;
        return mc.prerequisites.length > 1 && name !== 'Fighter';
      });
      for (const name of classesWithMultiplePrereqs) {
        const mc = getClass(name).multiclassing;
        expect(mc.prerequisiteLogic).toBeUndefined();
      }
    });
  });

  describe('spot checks', () => {
    it('Paladin should require STR 13 and CHA 13', () => {
      const prereqs = getClass('Paladin').multiclassing.prerequisites;
      expect(prereqs).toEqual(
        expect.arrayContaining([
          { ability: 'Strength', minimum: 13 },
          { ability: 'Charisma', minimum: 13 },
        ])
      );
    });

    it('Monk should require DEX 13 and WIS 13', () => {
      const prereqs = getClass('Monk').multiclassing.prerequisites;
      expect(prereqs).toEqual(
        expect.arrayContaining([
          { ability: 'Dexterity', minimum: 13 },
          { ability: 'Wisdom', minimum: 13 },
        ])
      );
    });

    it('Sorcerer should gain no proficiencies', () => {
      expect(getClass('Sorcerer').multiclassing.proficienciesGained).toEqual([]);
    });

    it('Wizard should gain no proficiencies', () => {
      expect(getClass('Wizard').multiclassing.proficienciesGained).toEqual([]);
    });

    it("Rogue should gain Thieves' tools proficiency", () => {
      expect(getClass('Rogue').multiclassing.proficienciesGained).toContain("Thieves' tools");
    });

    it('Barbarian should require only STR 13', () => {
      const prereqs = getClass('Barbarian').multiclassing.prerequisites;
      expect(prereqs).toEqual([{ ability: 'Strength', minimum: 13 }]);
    });
  });
});

describe('SRD class seed data, subclasses and features', () => {
  it.each(ALL_CLASSES)('%s has subclassLevel 3', name => {
    expect(getClass(name).subclassLevel).toBe(3);
  });

  it.each(ALL_CLASSES)('%s carries no features array, since classes.json owns them', name => {
    expect(getClass(name)).not.toHaveProperty('features');
  });
});

describe('SRD class seed data — skill grants', () => {
  it.each(ALL_CLASSES)('%s offers only skills the canonical catalog knows', name => {
    // ClassStep feeds these straight into the skill picker, and the picked names
    // land on `Character.skills` verbatim. The sheet renders `computed.skills`,
    // keyed off the catalog — so a typo here is invisible: the intended skill
    // just renders unproficient, with no error anywhere (VEG-492).
    const unknown = getClass(name).skillChoices.filter(s => !CANONICAL_SKILLS.has(s));
    expect(unknown).toEqual([]);
  });
});
