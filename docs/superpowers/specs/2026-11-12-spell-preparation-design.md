# Spell preparation panel design

Date: 2026-11-12
Milestone: M28: Spell preparation
Status: awaiting review

## Why

A player still opens the rulebook to see which spells their class can cast. The sheet lets them toggle a spell as prepared and shows a count against the class limit (VEG-404, VEG-405), but a spell reaches the sheet only by typing its name into a search box. Nothing lists what the class offers.

The goal is a panel on the character sheet that lists every spell the class can cast at the character's level, lets the player toggle which ones are prepared, and keeps the selected and allowed counts in view. It must be quick to open, quick to use and quick to close, and it must work for every class that casts spells.

A second feature, a view of everything the character can do as an action, bonus action or reaction, reads the prepared set this panel maintains. It gets its own spec.

## Decisions made in the brainstorm

| Question | Decision |
| --- | --- |
| Which rules set the counts | SRD 5.2.1 Prepared Spells column per class, delivered by VEG-626 |
| How strict the panel is | Free toggling at any time. The count warns when over, nothing is blocked, and one line states the class's rule for changing spells |
| Wizard | A Spellbook view with two modes, rituals castable from the book, and a record of how each spell entered the book |
| Spells that do not count | An "always prepared" mark set by hand now, set by VEG-633 from the subclass later |
| Shape | A drawer that slides in from the right, closed by default |
| Saving | A local working copy with a write queue, no Save button |

## Scope

In scope:

- A "Manage spells" drawer on the character sheet for any class with spellcasting data, homebrew included
- The always-prepared mark
- The Wizard spellbook, with ritual casting from the book and level-up pick tracking
- A `maxLevel` filter on the spell list endpoint
- One label, "Prepared", for every class

Out of scope:

- Enforcing when a class may change spells. The panel states the rule and trusts the player
- Rules for swapping cantrips. The reminder line covers leveled spells only
- Picking spells during level-up, which VEG-662 owns
- One drawer per class for multiclass characters, which VEG-676 owns
- Setting always-prepared spells from a subclass, which VEG-633 owns
- The actions view, which has its own spec
- Scribing cost and gold, filed as a follow-up ticket in this milestone

## Behaviour

### Opening the panel

The Cantrips & Prepared Spells card in `SpellcastingSection.tsx` gets a "Manage spells" button. It shows only when the viewer can edit the character. A DM's read-only view (VEG-682) and a history snapshot do not get it. The button is absent when the character's class does not resolve to exactly one catalog class, and the amber note the section already shows explains why.

The compact table stays on the sheet with its existing prepared toggles. The add-spell form and the catalog name search move into the drawer.

Until VEG-676 lands, a multiclass character gets the drawer for the class the sheet's budget already resolves.

### What the list holds

The class's spells from cantrips up to the highest spell slot level the character has. A Warlock's ceiling comes from pact slots. Groups appear in this order:

1. Always prepared. Each row has a lock in place of the toggle and is never counted
2. Cantrips, with their own count
3. Level 1 upward, one group per level under a sticky heading

A spell that is on the character but missing from the loaded class list still appears in its level group. If it has a `spellId` that the catalog no longer returns, the row is tagged "Not in catalog".

### Header

The header never scrolls. It shows the class name, "Cantrips 3 / 4", "Prepared 6 / 9", the save state and a close button. A count over its limit turns amber. One line under the header states how the class changes spells, taken from `preparationChange`:

| Value | Line | SRD classes |
| --- | --- | --- |
| `long-rest` | Change your prepared spells when you finish a long rest | Cleric, Druid, Wizard |
| `long-rest-one` | Replace one prepared spell when you finish a long rest | Paladin, Ranger |
| `level-up` | Replace one prepared spell when you gain a level | Bard, Sorcerer, Warlock |

A class with no `preparationChange` shows no line.

Every class reads "Prepared". The existing "Known" label on the sheet's summary goes away, because 5.2.1 uses "prepared" for all casters.

### Rows

Each row shows the toggle, name, casting time, range and the C, R and M flags. Clicking the name unfolds the full spell text under the row, using the same content as `SpellDetail`. A row menu holds "Mark always prepared" and its reverse.

### Filters

A name box, and chips for level, ritual, concentration and "Prepared only". Filtering happens in the browser against the loaded list.

### Toggling

Toggling a spell on adds a `SpellEntry` built by `toSpellEntry` with `prepared: true`. For a cantrip the entry is added as it is today, and the toggle means the character has the cantrip.

Toggling a spell off removes the entry. If the entry has `notes`, it stays with `prepared: false` so the notes survive. An entry that stays this way still shows in the list, unprepared.

Toggling is never disabled by a limit or by a save in flight.

### Spells from outside the class list

A search at the foot of the drawer covers the whole catalog, homebrew included, and accepts a typed name for a spell the catalog does not have. It replaces the add form on the sheet. A spell added this way appears in its level group. This is how a feat spell, a species spell or a DM grant reaches the sheet, usually followed by "Mark always prepared".

### Always prepared

An entry with `alwaysPrepared: true` counts as prepared everywhere the sheet asks, sits in the Always prepared group, and is left out of the prepared and cantrip counts. Marking a spell always prepared sets `prepared: true` as well, so readers that only know the `prepared` flag stay correct.

### Wizard spellbook

When the class's spellcasting data has a `spellbook`, the drawer is titled Spellbook and has two modes.

Prepare mode lists only the spells in the book, which are the character's leveled spell entries. Each has a prepared toggle. Toggling off always keeps the entry with `prepared: false`, because the spell stays in the book. An unprepared spell with the ritual flag carries the tag "Ritual, castable from book" when `spellbook.ritualCasting` is true. Cantrips are not in the book and behave as for other classes.

Add spells mode lists the rest of the class list at castable levels, with "Add to spellbook" per row. Adding asks one question, level-up pick or scribed, and writes the entry unprepared with `bookSource` and, for a level-up pick, `gainedAtLevel` set to the character's level in that class.

The header adds "Spellbook 10 spells" and "Level-up picks 8 / 8". The allowance is `spellbook.initial + spellbook.perLevel * (level - 1)`, which is 6 and 2 for the SRD Wizard. The picks count is the number of entries with `bookSource: 'level-up'`. Entries with no `bookSource`, which is every entry that exists before this ships, count as level-up picks until the allowance is full and as scribed after that, so an existing Wizard does not open the drawer to a wrong number.

"Remove from spellbook" sits in the row menu.

### Closing

Escape or the close button closes the drawer, pending writes are sent, and focus returns to the "Manage spells" button. On a narrow screen the drawer fills the viewport.

## Data

No database migration. `Character.spells` and `Class.spellcasting` are JSON columns.

`SpellEntry` in `shared/src/embedded.ts` gains:

```ts
alwaysPrepared?: boolean;
bookSource?: 'level-up' | 'scribed';
gainedAtLevel?: number;
```

All three are added to the spell entry class in `backend/src/characters/dto/create-character.dto.ts`. The validator strips fields that are not whitelisted, so the DTO spec covers each one under strict validation.

`ClassSpellcasting` in `shared/src/srd.ts` gains, beside the `preparedSpells` column from VEG-626:

```ts
preparationChange?: 'long-rest' | 'long-rest-one' | 'level-up';
spellbook?: { initial: number; perLevel: number; ritualCasting: boolean };
```

Both are seeded in `backend/src/seed/data/classes.ts` for the eight SRD casters and whitelisted in `create-class.dto.ts` so a homebrew class can set them. The drawer reads these fields and never tests the class name.

`GET /srd/spells` gains `maxLevel` in `query-spells.dto.ts`, an inclusive upper bound that combines with `class`. The page cap stays at 100.

## Frontend structure

| Unit | Location | Job | Depends on |
| --- | --- | --- | --- |
| Spell rules | `frontend/src/lib/character-spells.ts` | Pure functions: set a spell prepared or not, mark always prepared, count while skipping always-prepared entries, spellbook size and level-up pick totals | Types only |
| `useWriteQueue` | `frontend/src/lib/use-write-queue.ts` | Holds a working copy of one field, applies changes at once, sends the latest value after a 400 ms pause with one write in flight, flushes on demand, reports `idle`, `saving`, `saved` or `error` | The character patch function and its `expectedVersion` handling |
| `useClassSpellList` | `frontend/src/lib/use-class-spell-list.ts` | Loads `/srd/spells?class=&maxLevel=` page by page until complete | `useApiQuery` |
| `Drawer` | `frontend/src/components/Drawer.tsx` | Slide-in shell from the right, focus trap, Escape, focus return, full screen when narrow | Nothing in the spell domain |
| `SpellDrawer`, `SpellDrawerRow` | `frontend/src/app/characters/[id]/_components/` | Header, reminder line, filters, groups, toggles, row menu, off-list search | The four units above |
| `SpellbookModes` | Same directory | The Prepare and Add spells modes and the spellbook header counts | `SpellDrawer` parts |

`SpellcastingSection.tsx` loses its add form and gains the button. Its summary switches to the shared count that skips always-prepared entries.

### The write queue

Every sheet write carries `expectedVersion`, and the server rejects a stale one. Today the sheet disables its controls until a save returns. The queue removes that wait for the drawer:

1. A toggle updates the working copy and the drawer renders from it
2. A 400 ms timer restarts on each change
3. When the timer fires and no write is in flight, the queue sends the whole `spells` array with the current version
4. When a write returns, the queue takes the new version. If the working copy changed meanwhile, it sends again
5. Closing the drawer sends at once

The sheet behind the drawer keeps rendering from the saved character, so it catches up as each write lands.

## Errors

| Case | Result |
| --- | --- |
| Class list fails to load | The drawer shows the error and a retry. Spells already on the character are still listed and can be toggled off |
| A write fails | The working copy is kept. The header reads "Not saved" with a retry, and closing the drawer asks before discarding |
| Version conflict, HTTP 409 | The drawer reloads the character, drops the unsent change and shows the sheet's existing "changed elsewhere" message |
| A spell's catalog row is gone | The row stays in its level group, tagged "Not in catalog" |
| The class does not resolve | No button. The existing amber note explains |
| Page closed with a write pending | The queue sends on `pagehide` as a best effort |

## Testing

- Vitest, spell rules: prepare and unprepare, notes keep the entry, always prepared is left out of both counts, spellbook totals, entries with no `bookSource`
- Vitest, `useWriteQueue` with fake timers: ten changes become one write, a change during a write causes exactly one more, flush on close, failure keeps the copy, conflict resets it
- Vitest, drawer: groups and order, filters, the reminder line per `preparationChange`, amber over-limit count with toggles still live, the "Not in catalog" row, list failure with retry
- Vitest, spellbook: both modes, the ritual tag, the add question, header counts
- Backend: `maxLevel` in the query DTO and service specs, the three entry fields and two class fields under strict validation, seed spec for the eight classes' new fields
- Playwright: a Cleric prepares several spells in quick succession and they persist across a reload. A Wizard adds a spell to the book, prepares it, and sees the ritual tag on another. An always-prepared spell stays out of the count
- By hand in the running app: an empty class list, a failed save, a narrow screen, keyboard only

## Tickets

| Ticket | Content | Blocked by |
| --- | --- | --- |
| VEG-626, existing | 5.2.1 prepared counts for Cleric, Druid, Paladin and Wizard | nothing open |
| 1. Data foundation | Entry fields and class fields with seed and DTOs, `maxLevel`, the count skips always-prepared entries, "Prepared" label for every class | VEG-626 |
| 2. Drawer shell and write queue | `Drawer`, `useWriteQueue` | nothing |
| 3. Spell drawer | Everything under Behaviour except the Wizard spellbook. Removes the add form from the sheet card | 1, 2 |
| 4. Wizard spellbook | Modes, rituals from the book, level-up picks | 3 |
| 5. Scribing cost | Show 2 hours and 50 gp per spell level when adding a scribed spell, with an option to deduct the gold | 4 |

Changes to existing tickets:

- VEG-662 writes `bookSource: 'level-up'` and `gainedAtLevel` for the Wizard's two spells, uses "prepared" for every class, and becomes blocked by ticket 4
- VEG-676 gives each caster class its own drawer and becomes blocked by ticket 3
- VEG-633 sets `alwaysPrepared` from the chosen subclass's spell list and becomes blocked by ticket 1
