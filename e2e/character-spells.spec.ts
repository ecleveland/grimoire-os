import { expect, test, type Locator, type Page } from '@playwright/test';
import { registerAndLogin, csrfHeaders, BACKEND } from './helpers';

// VEG-404, VEG-711: spell management on the character sheet. The owner browses
// the class list, prepares spells and adds ones from outside the list in the
// "Manage spells" drawer, and removes them from the sheet's table.

const CASTERS = {
  Wizard: { ability: 'Intelligence', scores: { intelligence: 18, wisdom: 12 } },
  Cleric: { ability: 'Wisdom', scores: { intelligence: 10, wisdom: 16 } },
};

/** Creates a level 5 caster with no spells and opens its Spells & Details tab. */
async function openCaster(page: Page, name: string, className: keyof typeof CASTERS) {
  const { ability, scores } = CASTERS[className];
  const res = await page.request.post(`${BACKEND}/api/characters`, {
    data: {
      name,
      classes: [{ name: className, level: 5 }],
      level: 5,
      abilityScores: { strength: 8, dexterity: 14, constitution: 12, charisma: 10, ...scores },
      hitPoints: { max: 30, current: 30, temporary: 0 },
      // A spellcasting ability is what makes SpellcastingSection render.
      spellcastingAbility: ability,
      spells: [],
      spellSlots: [{ level: 1, total: 4, used: 0 }],
      currency: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 },
    },
    headers: await csrfHeaders(page),
  });
  expect(res.ok(), `character create failed: ${res.status()}`).toBeTruthy();
  const characterId = (await res.json()).id as string;

  await page.goto(`/characters/${characterId}`);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await openSpellsTab(page);
}

async function openSpellsTab(page: Page) {
  await page.getByRole('tab', { name: 'Spells & Details' }).click();
  await expect(page.getByText('Cantrips & Prepared Spells')).toBeVisible();
}

async function openDrawer(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Manage spells' }).click();
  const drawer = page.getByTestId('spell-drawer');
  await expect(drawer).toBeVisible();
  return drawer;
}

/** The drawer closes only once its writes have landed, so hidden means saved. */
async function closeDrawer(drawer: Locator) {
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(drawer).toBeHidden();
}

const toggle = (drawer: Locator, spell: string) =>
  drawer.getByRole('button', { name: `Toggle ${spell}`, exact: true });

test.describe('character sheet: spell management', () => {
  test('a Wizard adds, prepares and unprepares spells in the drawer and removes one from the table', async ({
    page,
  }) => {
    await registerAndLogin(page, 'spell-mgmt', 'Player One');
    await openCaster(page, 'Mirella Spellweave', 'Wizard');
    const drawer = await openDrawer(page);

    // A spell typed by hand.
    await drawer.getByLabel('New spell name').fill('Moonlit Ward');
    await drawer.getByLabel('New spell level').fill('1');
    await drawer.getByRole('button', { name: 'Add spell', exact: true }).click();
    await expect(
      drawer.getByTestId('spell-group-level-1').getByTestId('drawer-spell-Moonlit Ward')
    ).toBeVisible();

    // Guiding Bolt is on the Cleric list only, so it comes from the catalog search.
    await expect(drawer.getByTestId('drawer-spell-Magic Missile')).toBeVisible();
    await expect(drawer.getByTestId('drawer-spell-Guiding Bolt')).toBeHidden();
    await drawer.getByPlaceholder('Search the catalog to add a spell…').fill('Guiding Bolt');
    await drawer.getByRole('button', { name: 'Add Guiding Bolt', exact: true }).click();
    await expect(toggle(drawer, 'Guiding Bolt')).toHaveAttribute('aria-pressed', 'true');

    // Magic Missile is on the Wizard list.
    await toggle(drawer, 'Magic Missile').click();
    await expect(toggle(drawer, 'Magic Missile')).toHaveAttribute('aria-pressed', 'true');
    await expect(drawer.getByTestId('drawer-save-state')).toHaveText('Saved');
    await closeDrawer(drawer);

    for (const spell of ['Moonlit Ward', 'Guiding Bolt', 'Magic Missile']) {
      await expect(page.getByTestId(`spell-${spell}`).getByTestId('prepared-yes')).toBeVisible();
    }

    // A Wizard's entries are the spellbook, so toggling one off only unprepares it.
    await openDrawer(page);
    await toggle(drawer, 'Moonlit Ward').click();
    await expect(toggle(drawer, 'Moonlit Ward')).toHaveAttribute('aria-pressed', 'false');
    await closeDrawer(drawer);
    await expect(page.getByTestId('spell-Moonlit Ward').getByTestId('prepared-no')).toBeVisible();

    // The table's Remove button takes it off the sheet.
    await page.getByRole('button', { name: 'Remove Moonlit Ward' }).click();
    await expect(page.getByTestId('spell-Moonlit Ward')).toBeHidden();

    await page.reload();
    await openSpellsTab(page);
    await expect(page.getByTestId('spell-Guiding Bolt')).toBeVisible();
    await expect(page.getByTestId('spell-Magic Missile')).toBeVisible();
    await expect(page.getByTestId('spell-Moonlit Ward')).toBeHidden();
  });

  test('a Cleric prepares spells in quick succession and marks one always prepared', async ({
    page,
  }) => {
    const picks = ['Bless', 'Command', 'Guiding Bolt', 'Healing Word'];
    await registerAndLogin(page, 'spell-quick', 'Player One');
    await openCaster(page, 'Brother Aldous', 'Cleric');

    const drawer = await openDrawer(page);
    await expect(drawer.getByTestId('preparation-change-rule')).toHaveText(
      'Change your prepared spells when you finish a long rest'
    );
    // No waiting between the clicks: no toggle is disabled while a write is out.
    for (const spell of picks) await toggle(drawer, spell).click();
    await expect(drawer.getByTestId('drawer-prepared-count')).toHaveText(/^Prepared 4 \/ \d+$/);
    await closeDrawer(drawer);

    await page.reload();
    await openSpellsTab(page);
    for (const spell of picks) {
      await expect(page.getByTestId(`spell-${spell}`).getByTestId('prepared-yes')).toBeVisible();
    }
    await expect(page.getByTestId('leveled-summary')).toHaveText(/^Prepared 4 \/ \d+$/);

    // An always-prepared spell moves to its own group and leaves the count.
    await openDrawer(page);
    await drawer.getByRole('button', { name: 'Options for Bless', exact: true }).click();
    await drawer.getByRole('menuitem', { name: 'Mark always prepared' }).click();
    const alwaysBless = drawer.getByTestId('spell-group-always').getByTestId('drawer-spell-Bless');
    await expect(alwaysBless).toBeVisible();
    await expect(drawer.getByTestId('drawer-prepared-count')).toHaveText(/^Prepared 3 \/ \d+$/);
    await closeDrawer(drawer);

    await page.reload();
    await openSpellsTab(page);
    await expect(page.getByTestId('spell-Bless').getByTestId('prepared-locked')).toBeVisible();
    await expect(page.getByTestId('leveled-summary')).toHaveText(/^Prepared 3 \/ \d+$/);
    await openDrawer(page);
    await expect(alwaysBless).toBeVisible();
    await expect(drawer.getByTestId('drawer-prepared-count')).toHaveText(/^Prepared 3 \/ \d+$/);
  });
});
