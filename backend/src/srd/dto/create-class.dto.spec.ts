import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { ABILITY_NAMES, SKILL_NAMES } from '@grimoire-os/shared';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../bootstrap-config';
import { CreateClassDto } from './create-class.dto';
import { UpdateClassDto } from './update-class.dto';

// Through the production pipe config (whitelist + forbidNonWhitelisted +
// implicit conversion). The DTO is the input boundary for homebrew class
// writes, so its constraints — not a service backstop — are what reject a
// malformed body or an ownership-injecting one (the VEG-349 lesson).
const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const createMeta = { type: 'body' as const, metatype: CreateClassDto };
const updateMeta = { type: 'body' as const, metatype: UpdateClassDto };

function validBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Warden',
    hitDie: 'd10',
    ...over,
  };
}

const reject = (body: Record<string, unknown>, meta: ArgumentMetadata = createMeta) =>
  expect(pipe.transform(body, meta)).rejects.toThrow();
const accept = (body: Record<string, unknown>, meta: ArgumentMetadata = createMeta) =>
  expect(pipe.transform(body, meta)).resolves.toBeDefined();

describe('CreateClassDto (through the production ValidationPipe)', () => {
  it('accepts a minimal valid body', async () => {
    await expect(pipe.transform(validBody(), createMeta)).resolves.toEqual(
      expect.objectContaining({ name: 'Warden', hitDie: 'd10' })
    );
  });

  it('accepts a fully-populated body', async () => {
    await accept(
      validBody({
        description: 'A sworn protector of wild places.',
        primaryAbilities: ['Strength'],
        savingThrows: ['Strength', 'Constitution'],
        armorProficiencies: ['Light armor', 'Medium armor', 'Shields'],
        weaponProficiencies: ['Simple weapons', 'Martial weapons'],
        skillChoices: ['Athletics', 'Survival'],
        toolProficiencies: ['Herbalism Kit'],
        numSkillChoices: 2,
        subclassLevel: 3,
        spellcasting: {
          ability: 'Wisdom',
          spellSlotProgression: { 1: { 1: 2 } },
          cantripsKnown: { 1: 2 },
          preparedFormula: 'Wisdom modifier + half your level',
        },
        equipmentChoices: {
          choices: [{ choose: 1, from: [{ items: [{ name: 'A greataxe', quantity: 1 }] }] }],
          guaranteed: [{ name: "Explorer's Pack", quantity: 1 }],
          startingGold: '5d4 x 10 gp',
        },
        multiclassing: {
          prerequisites: [{ ability: 'Strength', minimum: 13 }],
          proficienciesGained: ['Light armor', 'Martial weapons'],
          casterType: null,
        },
      })
    );
  });

  // ── Identity and the reserved columns ─────────────────

  it('requires a name', async () => {
    const { name: _dropped, ...rest } = validBody();
    await reject(rest);
  });

  it.each(['contentSource', 'createdById', 'campaignId', 'id', 'source'])(
    'rejects the reserved column %s outright',
    async column => {
      await reject(validBody({ [column]: 'anything' }));
    }
  );

  // ── hitDie is a closed set, not a free string ─────────

  it.each(['d4', 'd6', 'd8', 'd10', 'd12'])('accepts the real die %s', async die => {
    await accept(validBody({ hitDie: die }));
  });

  it.each(['d7', 'd3', '10', 'D10', ''])('rejects the non-die %s', async die => {
    await reject(validBody({ hitDie: die }));
  });

  // ── Bounded integers (VEG-496 rule: every Int-backed field) ──

  it.each([-1, 19, 1.5])('rejects numSkillChoices %s', async value => {
    await reject(validBody({ numSkillChoices: value }));
  });

  it.each([0, 2, 18])('accepts numSkillChoices %s', async value => {
    await accept(validBody({ numSkillChoices: value }));
  });

  it.each([0, 21, 2.5])('rejects subclassLevel %s', async value => {
    await reject(validBody({ subclassLevel: value }));
  });

  // ── Closed catalogs on the ability/skill arrays ───────

  it('rejects an ability name outside the catalog', async () => {
    await reject(validBody({ primaryAbilities: ['Charm'] }));
    await reject(validBody({ savingThrows: ['Charm'] }));
  });

  it('rejects a skill name outside the catalog', async () => {
    await reject(validBody({ skillChoices: ['Basket Weaving'] }));
  });

  it('accepts every catalog member', async () => {
    await accept(validBody({ primaryAbilities: [...ABILITY_NAMES] }));
    await accept(validBody({ skillChoices: [...SKILL_NAMES] }));
  });

  // ── Array caps (VEG-334) ──────────────────────────────

  it.each([
    ['primaryAbilities', 7, 'Strength'],
    ['savingThrows', 7, 'Strength'],
    ['skillChoices', 19, 'Athletics'],
    ['armorProficiencies', 21, 'Light armor'],
    ['weaponProficiencies', 51, 'Club'],
    ['toolProficiencies', 51, 'Thieves’ Tools'],
  ])('caps %s past its limit', async (field, overBy, filler) => {
    await reject(validBody({ [field]: Array<string>(overBy).fill(filler) }));
  });

  // ── spellcasting: a shape, not arbitrary JSON ─────────

  it('requires spellcasting.ability when spellcasting is present', async () => {
    await reject(validBody({ spellcasting: { pactMagic: true } }));
  });

  it('rejects a non-object spellcasting', async () => {
    await reject(validBody({ spellcasting: 'Wisdom' }));
    await reject(validBody({ spellcasting: [] }));
  });

  it('rejects unknown keys inside spellcasting', async () => {
    await reject(validBody({ spellcasting: { ability: 'Wisdom', bogusKey: 1 } }));
  });

  it('rejects a non-numeric slot count in the progression table', async () => {
    await reject(
      validBody({ spellcasting: { ability: 'Wisdom', spellSlotProgression: { 1: { 1: 'two' } } } })
    );
  });

  // pactMagic is a boolean, and the global pipe's enableImplicitConversion turns
  // any truthy value into `true` before a validator sees it. VEG-323 is why
  // IsStrictBoolean exists; the guardrail spec only greps for @IsBoolean(, so a
  // hand-rolled boolean check slips past both.
  it.each(['false', 'no', 1, {}])('rejects the non-boolean pactMagic %s', async value => {
    await reject(validBody({ spellcasting: { ability: 'Wisdom', pactMagic: value } }));
  });

  it.each([true, false])('accepts the real boolean pactMagic %s', async value => {
    await accept(validBody({ spellcasting: { ability: 'Wisdom', pactMagic: value } }));
  });

  it('accepts a preparedSpells column (VEG-626)', async () => {
    await accept(
      validBody({ spellcasting: { ability: 'Wisdom', preparedSpells: { 1: 4, 2: 5 } } })
    );
  });

  it('accepts preparedSpells together with preparedFormula (VEG-626)', async () => {
    await accept(
      validBody({
        spellcasting: {
          ability: 'Wisdom',
          preparedSpells: { 1: 4 },
          preparedFormula: 'level + wisdom modifier',
        },
      })
    );
  });

  it('rejects a preparedSpells level above 20 (VEG-626)', async () => {
    await reject(validBody({ spellcasting: { ability: 'Wisdom', preparedSpells: { 21: 4 } } }));
  });

  it('rejects a non-numeric preparedSpells count (VEG-626)', async () => {
    await reject(validBody({ spellcasting: { ability: 'Wisdom', preparedSpells: { 1: 'four' } } }));
  });

  it('rejects a null preparedSpells (VEG-626)', async () => {
    await reject(validBody({ spellcasting: { ability: 'Wisdom', preparedSpells: null } }));
  });

  // The pipe rejects an undeclared field with "property X should not exist".
  // Each case here asserts a different message, so it fails until the field is
  // declared and passes only when its own rule does the rejecting.
  async function rejectedMessages(body: Record<string, unknown>): Promise<string[]> {
    try {
      await pipe.transform(body, createMeta);
    } catch (error) {
      const response = (error as { getResponse(): { message: string[] } }).getResponse();
      return response.message;
    }
    throw new Error('expected the pipe to reject the body');
  }

  async function rejectsOnOwnRule(spellcasting: Record<string, unknown>) {
    const messages = await rejectedMessages(validBody({ spellcasting }));
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.join('\n')).not.toMatch(/should not exist/);
  }

  const WIZARD_BOOK = { initial: 6, perLevel: 2, ritualCasting: true };

  it.each(['long-rest', 'long-rest-one', 'level-up'])(
    'accepts the preparationChange %s (VEG-707)',
    async preparationChange => {
      await accept(validBody({ spellcasting: { ability: 'Wisdom', preparationChange } }));
    }
  );

  it('accepts a full spellbook (VEG-707)', async () => {
    await expect(
      pipe.transform(
        validBody({ spellcasting: { ability: 'Intelligence', spellbook: WIZARD_BOOK } }),
        createMeta
      )
    ).resolves.toEqual(
      expect.objectContaining({ spellcasting: expect.objectContaining({ spellbook: WIZARD_BOOK }) })
    );
  });

  it('rejects an unknown preparationChange (VEG-707)', async () => {
    await rejectsOnOwnRule({ ability: 'Wisdom', preparationChange: 'short-rest' });
  });

  it.each(['preparationChange', 'spellbook'])('rejects a null %s (VEG-707)', async field => {
    await rejectsOnOwnRule({ ability: 'Wisdom', [field]: null });
  });

  it.each(['initial', 'perLevel', 'ritualCasting'])(
    'rejects a spellbook missing %s (VEG-707)',
    async key => {
      const { [key]: _dropped, ...rest } = WIZARD_BOOK as Record<string, unknown>;
      await rejectsOnOwnRule({ ability: 'Intelligence', spellbook: rest });
    }
  );

  it('rejects a spellbook with an extra key (VEG-707)', async () => {
    const messages = await rejectedMessages(
      validBody({
        spellcasting: { ability: 'Intelligence', spellbook: { ...WIZARD_BOOK, cantrips: 3 } },
      })
    );
    expect(messages.join('\n')).toMatch(/spellbook\.property cantrips should not exist/);
  });

  it("rejects a spellbook ritualCasting of 'true' (VEG-707)", async () => {
    await rejectsOnOwnRule({
      ability: 'Intelligence',
      spellbook: { ...WIZARD_BOOK, ritualCasting: 'true' },
    });
  });

  it.each([-1, 100, 2.5])('rejects a spellbook initial of %s (VEG-707)', async initial => {
    await rejectsOnOwnRule({ ability: 'Intelligence', spellbook: { ...WIZARD_BOOK, initial } });
  });

  it.each([['6 spells'], [[6, 2, true]]])(
    'rejects a non-object spellbook %j (VEG-707)',
    async spellbook => {
      await rejectsOnOwnRule({ ability: 'Intelligence', spellbook });
    }
  );

  // ── equipmentChoices ──────────────────────────────────

  it('rejects an equipment choice missing its `choose` count', async () => {
    await reject(
      validBody({
        equipmentChoices: { choices: [{ from: [{ items: [{ name: 'Axe', quantity: 1 }] }] }] },
      })
    );
  });

  it('rejects an equipment item with a non-numeric quantity', async () => {
    await reject(
      validBody({
        equipmentChoices: {
          choices: [{ choose: 1, from: [{ items: [{ name: 'Axe', quantity: 'one' }] }] }],
        },
      })
    );
  });

  it('rejects an explicit null inside a Json blob, where there is no column to clear', async () => {
    // @IsOptional() means "null clears this column" (VEG-316), which is meaningless
    // inside a Json object and would store a null the shared type forbids.
    await reject(validBody({ spellcasting: { ability: 'Wisdom', spellSlotProgression: null } }));
    await reject(
      validBody({
        multiclassing: {
          prerequisites: [],
          proficienciesGained: [],
          casterType: null,
          prerequisiteLogic: null,
        },
      })
    );
  });

  it('still allows null to clear the Json column itself', async () => {
    await accept(validBody({ spellcasting: null, multiclassing: null }));
  });

  it('requires casterType — nullable is not the same as optional', async () => {
    await reject(validBody({ multiclassing: { prerequisites: [], proficienciesGained: [] } }));
  });

  // ── features (VEG-507) ────────────────────────────────

  it('accepts a features array', async () => {
    await accept(
      validBody({
        features: [
          { name: 'Rage', level: 1, description: 'You can enter a rage.' },
          { name: 'Extra Attack', level: 5 },
        ],
      })
    );
  });

  it('accepts an empty features array — the explicit "no features" state', async () => {
    await accept(validBody({ features: [] }));
  });

  it('requires a name and a level on every feature', async () => {
    await reject(validBody({ features: [{ level: 1 }] }));
    await reject(validBody({ features: [{ name: 'Rage' }] }));
    await reject(validBody({ features: [{ name: '', level: 1 }] }));
  });

  it('bounds the level to a real character level', async () => {
    await reject(validBody({ features: [{ name: 'Rage', level: 0 }] }));
    await reject(validBody({ features: [{ name: 'Rage', level: 21 }] }));
    await reject(validBody({ features: [{ name: 'Rage', level: 1.5 }] }));
    await accept(validBody({ features: [{ name: 'Rage', level: 20 }] }));
  });

  it('caps the array and the per-field lengths', async () => {
    await reject(
      validBody({ features: Array.from({ length: 101 }, (_, i) => ({ name: `F${i}`, level: 1 })) })
    );
    await reject(validBody({ features: [{ name: 'x'.repeat(201), level: 1 }] }));
    await reject(
      validBody({ features: [{ name: 'Rage', level: 1, description: 'x'.repeat(2_001) }] })
    );
    // Comfortably above the longest SRD entry (411 chars), so the bound cannot
    // be tightened into rejecting real content without this failing.
    await accept(
      validBody({ features: [{ name: 'Rage', level: 1, description: 'x'.repeat(2_000) }] })
    );
  });

  it('rejects anything that is not an array of feature objects', async () => {
    await reject(validBody({ features: 'Rage' }));
    await reject(validBody({ features: ['Rage'] }));
    await reject(validBody({ features: [null] }));
    await reject(validBody({ features: [1] }));
    await reject(validBody({ features: [{ name: 'Rage', level: 1, classId: 'c1' }] }));
    await reject(validBody({ features: [{ name: 'Rage', level: 1, id: 'f1' }] }));
  });

  // @ValidateNested({ each: true }) alone lets this through: it reads a nested
  // array as a collection and validates its (zero) members, so every constraint
  // passes vacuously and `{ name: undefined, level: undefined }` reaches the
  // insert as a 500. @IsObject({ each: true }) is what refuses it.
  it('rejects a nested array masquerading as a feature', async () => {
    await reject(validBody({ features: [[]] }));
    await reject(validBody({ features: [[{ name: 'Rage', level: 1 }]] }));
  });

  // The DTO check and the [classId, name, level] unique index must reject the
  // same set. These two cases are the boundary: same name at two levels is the
  // whole point of VEG-507 widening the key, and the same name at the same
  // level is what the index still refuses.
  it('accepts one name recurring at different levels', async () => {
    await accept(
      validBody({
        features: [
          { name: 'Ability Score Improvement', level: 4 },
          { name: 'Ability Score Improvement', level: 8 },
          { name: 'Ability Score Improvement', level: 12 },
        ],
      })
    );
  });

  it('rejects the same name twice at the same level', async () => {
    await reject(
      validBody({
        features: [
          { name: 'Ability Score Improvement', level: 4 },
          { name: 'Ability Score Improvement', level: 4 },
        ],
      })
    );
  });

  // Case-sensitive, matching the btree index rather than being stricter than it.
  it('treats names differing only by case as distinct, as the index does', async () => {
    await accept(
      validBody({
        features: [
          { name: 'Rage', level: 1 },
          { name: 'rage', level: 1 },
        ],
      })
    );
  });

  // ── multiclassing ─────────────────────────────────────

  it.each(['full', 'half', 'pact', null])('accepts casterType %s', async casterType => {
    await accept(
      validBody({
        multiclassing: { prerequisites: [], proficienciesGained: [], casterType },
      })
    );
  });

  it('rejects a casterType outside the union', async () => {
    await reject(
      validBody({
        multiclassing: { prerequisites: [], proficienciesGained: [], casterType: 'third' },
      })
    );
  });

  it('rejects a multiclass prerequisite with a non-numeric minimum', async () => {
    await reject(
      validBody({
        multiclassing: {
          prerequisites: [{ ability: 'Strength', minimum: 'thirteen' }],
          proficienciesGained: [],
          casterType: null,
        },
      })
    );
  });

  it('rejects AND — absent already means every prerequisite must be met', async () => {
    await reject(
      validBody({
        multiclassing: {
          prerequisites: [],
          proficienciesGained: [],
          casterType: null,
          prerequisiteLogic: 'AND',
        },
      })
    );
  });
});

describe('UpdateClassDto', () => {
  it('accepts a partial body', async () => {
    await accept({ description: 'Rewritten.' }, updateMeta);
  });

  it('still enforces the create constraints on the fields it does carry', async () => {
    await reject({ hitDie: 'd7' }, updateMeta);
    await reject({ numSkillChoices: 99 }, updateMeta);
    await reject(
      { multiclassing: { prerequisites: [], proficienciesGained: [], casterType: 'x' } },
      updateMeta
    );
  });

  it('still rejects the reserved columns', async () => {
    await reject({ contentSource: 'srd' }, updateMeta);
    await reject({ createdById: 'someone-else' }, updateMeta);
  });

  // PATCH semantics for the child collection (VEG-507): the array is a full
  // replacement, an empty array clears, and null clears too — the null-clear
  // convention (VEG-316) the six String[] columns already follow.
  it('carries the features array, empty array and null clear', async () => {
    await accept({ features: [{ name: 'Rage', level: 1 }] }, updateMeta);
    await accept({ features: [] }, updateMeta);
    await accept({ features: null }, updateMeta);
  });

  // The whole difference between "leave the class's features alone" and "delete
  // every one of them" is `'features' in data` in the service, and that rests on
  // class-transformer not materializing an unset optional property. If a library
  // upgrade started emitting `features: undefined`, every unrelated PATCH would
  // silently wipe a class's features and no other unit test would notice.
  it('omits the features key entirely when the body does not mention it', async () => {
    const dto = (await pipe.transform({ description: 'Rewritten.' }, updateMeta)) as object;

    expect('features' in dto).toBe(false);
    // ...and survives the spread `toColumnData` makes before the service reads it.
    expect('features' in { ...dto }).toBe(false);
  });

  it('keeps the key when the body sends an explicit null clear', async () => {
    const dto = (await pipe.transform({ features: null }, updateMeta)) as { features?: unknown };

    expect('features' in dto).toBe(true);
    expect(dto.features).toBeNull();
  });

  it('still enforces the feature constraints it inherits', async () => {
    await reject({ features: [{ name: 'Rage', level: 99 }] }, updateMeta);
    await reject(
      {
        features: [
          { name: 'Rage', level: 1 },
          { name: 'Rage', level: 1 },
        ],
      },
      updateMeta
    );
  });
});
