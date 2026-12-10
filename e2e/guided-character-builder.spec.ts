import { expect, test } from '@playwright/test';
import { BACKEND, csrfHeaders, registerAndLogin } from './helpers';

// VEG-378 shell + VEG-379 Class step. Golden path: reach the guided wizard, pick
// an SRD class (Fighter — a non-caster, so the Spells step stays hidden), satisfy
// the skill-count gate, advance through the optional stub steps, name + create,
// and land on the new character's sheet.

test.describe('guided character builder — class selection', () => {
  test('builds a character through the wizard and lands on the sheet', async ({ page }) => {
    await registerAndLogin(page, 'guided-builder');

    await page.goto('/characters/new');
    await page.getByRole('link', { name: /guided builder/i }).click();
    await expect(page.getByRole('heading', { name: /guided character build/i })).toBeVisible();

    // Class step — Next is gated until a class (and its required skills) are chosen.
    const next = page.getByRole('button', { name: /^next$/i });
    await expect(next).toBeDisabled();

    // Progress bar (VEG-446): steps the user hasn't reached are not pre-checked,
    // even though optional steps are valid-by-default.
    const progress = page.getByRole('navigation', { name: /progress/i });
    await expect(progress.getByRole('button', { name: /abilities/i })).not.toContainText('✓');

    const classInput = page.getByRole('combobox', { name: /^class/i });
    await classInput.click();
    await classInput.fill('Fighter');
    await page.getByRole('option', { name: 'Fighter' }).click();

    // The class grants are summarized (hit die filled in from the SRD class).
    await expect(page.getByRole('group', { name: /class grants/i })).toContainText('d10');

    // Still gated until the class skill count is satisfied — pick the first two.
    await expect(next).toBeDisabled();
    const skillChips = page.getByRole('group', { name: /skills/i }).getByRole('button');
    await skillChips.nth(0).click();
    await skillChips.nth(1).click();
    await expect(next).toBeEnabled();

    // Origin step — pick a background and species; their grants are summarized.
    await next.click();
    await expect(page.getByRole('heading', { name: /origin/i })).toBeVisible();
    const background = page.getByRole('combobox', { name: /background/i });
    await background.click();
    // First background alphabetically is Acolyte, whose origin feat is Magic
    // Initiate (Cleric) — the grant card surfaces it (VEG-430).
    await page.getByRole('listbox').getByRole('option').first().click();
    const backgroundGrants = page.getByRole('group', { name: /background grants/i });
    await expect(backgroundGrants).toBeVisible();
    await expect(backgroundGrants).toContainText('Magic Initiate (Cleric)');
    const species = page.getByRole('combobox', { name: /species/i });
    await species.click();
    await page.getByRole('listbox').getByRole('option').first().click();
    await expect(page.getByRole('group', { name: /species grants/i })).toBeVisible();

    // Abilities step — use point-buy and spend a couple points; the live preview
    // reflects the change.
    await next.click();
    await expect(page.getByRole('heading', { name: /abilities/i })).toBeVisible();
    await page.getByRole('radio', { name: /point buy/i }).click();
    await expect(page.getByTestId('points-remaining')).toHaveText('27');
    await page.getByRole('button', { name: /increase strength/i }).click();
    await page.getByRole('button', { name: /increase strength/i }).click();
    await expect(page.getByTestId('score-strength')).toHaveText('10');
    await expect(page.getByTestId('mod-strength')).toHaveText('+0');

    // Equipment step — take the class starting equipment: pick the first bundle in
    // each choice group and confirm the resolution lands in the draft inventory.
    await next.click();
    await expect(page.getByRole('heading', { name: /equipment/i })).toBeVisible();
    const choiceGroups = page.getByRole('group', { name: /equipment choice/i });
    const groupCount = await choiceGroups.count();
    for (let i = 0; i < groupCount; i++) {
      await choiceGroups.nth(i).getByRole('radio').first().check();
    }
    const resolved = page.getByRole('region', { name: /resolved equipment/i });
    await expect(resolved).toContainText(/chain mail/i);

    // Switching to the gold alternative clears the items and fills the purse.
    await page.getByRole('radio', { name: /take starting gold/i }).click();
    await expect(resolved).not.toContainText(/chain mail/i);
    await expect(page.getByTestId('starting-gp')).not.toHaveText('0');

    await next.click();
    await expect(page.getByRole('heading', { name: /review/i })).toBeVisible();

    // Create is gated until the character is named.
    const create = page.getByRole('button', { name: /create character/i });
    await expect(create).toBeDisabled();
    await page.getByRole('textbox', { name: /name/i }).fill('Borin Quickblade');
    await expect(create).toBeEnabled();
    await create.click();

    await expect(page.getByRole('heading', { name: 'Borin Quickblade' })).toBeVisible();
    // The granted origin feat persists onto the sheet's Feats section (VEG-430).
    const feats = page.getByRole('heading', { name: /^Feats$/ }).locator('..');
    await expect(feats).toContainText('Magic Initiate');
    await expect(feats).toContainText('(Cleric)');
  });

  // VEG-447: the Abilities step surfaces the selected class's recommended primary
  // abilities (summary line + per-row tag). The seeded Fighter is multi-primary
  // (Strength + Dexterity), so both rows are tagged.
  test('highlights the class’s recommended abilities on the Abilities step', async ({ page }) => {
    await registerAndLogin(page, 'guided-recommend');

    await page.goto('/characters/new/guided');
    await expect(page.getByRole('heading', { name: /guided character build/i })).toBeVisible();

    const classInput = page.getByRole('combobox', { name: /^class/i });
    await classInput.click();
    await classInput.fill('Fighter');
    await page.getByRole('option', { name: 'Fighter' }).click();
    const skillChips = page.getByRole('group', { name: /skills/i }).getByRole('button');
    await skillChips.nth(0).click();
    await skillChips.nth(1).click();

    const next = page.getByRole('button', { name: /^next$/i });
    await next.click(); // → Origin
    await next.click(); // → Abilities
    await expect(page.getByRole('heading', { name: /abilities/i })).toBeVisible();

    // Summary line names the recommendations (canonical order); both rows tagged.
    await expect(page.getByTestId('recommended-summary')).toContainText(
      'Recommended for Fighter: Strength, Dexterity'
    );
    await expect(page.getByTestId('recommended-tag')).toHaveCount(2);

    // VEG-706: typing into a manual score field keeps the typed text until blur.
    // Appending to the default 10 used to snap the box to 30 on the keystroke.
    const cha = page.getByRole('spinbutton', { name: 'CHA' });
    await cha.click();
    await cha.press('End');
    await cha.press('1');
    await expect(cha).toHaveValue('101');
    await cha.press('Tab');
    await expect(cha).toHaveValue('30');

    await cha.click();
    await cha.press('ControlOrMeta+a');
    await cha.pressSequentially('15');
    await cha.press('Tab');
    await expect(cha).toHaveValue('15');
  });

  // VEG-342 slice 2: the Review step's optional campaign picker pre-attaches the
  // new character to one of the user's campaigns (parity with the classic form).
  test('attaches the new character to a campaign chosen on the Review step', async ({ page }) => {
    await registerAndLogin(page, 'guided-attach', 'E2E Guided DM');
    const headers = await csrfHeaders(page);
    const campaignName = `Guided-Attach ${Date.now()}`;
    const campRes = await page.request.post(`${BACKEND}/api/campaigns`, {
      data: { name: campaignName },
      headers,
    });
    expect(campRes.ok(), `campaign create failed: ${campRes.status()}`).toBeTruthy();

    await page.goto('/characters/new/guided');
    await expect(page.getByRole('heading', { name: /guided character build/i })).toBeVisible();

    // Class — Fighter (non-caster) + satisfy the skill gate.
    const classInput = page.getByRole('combobox', { name: /^class/i });
    await classInput.click();
    await classInput.fill('Fighter');
    await page.getByRole('option', { name: 'Fighter' }).click();
    const skillChips = page.getByRole('group', { name: /skills/i }).getByRole('button');
    await skillChips.nth(0).click();
    await skillChips.nth(1).click();

    // Skip the optional Origin/Abilities/Equipment steps straight to Review
    // (Class → Origin → Abilities → Equipment → Review is four Next clicks).
    const next = page.getByRole('button', { name: /^next$/i });
    await next.click(); // → Origin
    await next.click(); // → Abilities
    await next.click(); // → Equipment
    await next.click(); // → Review
    await expect(page.getByRole('heading', { name: /review/i })).toBeVisible();

    // Pick the campaign, name the character, create.
    await page.getByLabel('Campaign').selectOption({ label: campaignName });
    await page.getByRole('textbox', { name: /name/i }).fill('Borin Companyman');
    await page.getByRole('button', { name: /create character/i }).click();

    // Lands on the sheet, which links to the attached campaign.
    await expect(page.getByRole('heading', { name: 'Borin Companyman' })).toBeVisible();
    await expect(page.getByRole('link', { name: campaignName })).toBeVisible();
  });

  // VEG-383 Spells step: a caster class surfaces the otherwise-hidden Spells step
  // and lets the user pick cantrips + level-1 spells, which land on the sheet.
  test('shows the Spells step for a caster and records the selections', async ({ page }) => {
    await registerAndLogin(page, 'guided-caster');

    await page.goto('/characters/new/guided');
    await expect(page.getByRole('heading', { name: /guided character build/i })).toBeVisible();

    // Class — Wizard (a caster). Satisfy the skill-count gate.
    const classInput = page.getByRole('combobox', { name: /^class/i });
    await classInput.click();
    await classInput.fill('Wizard');
    await page.getByRole('option', { name: 'Wizard' }).click();
    const skillChips = page.getByRole('group', { name: /skills/i }).getByRole('button');
    await skillChips.nth(0).click();
    await skillChips.nth(1).click();

    const next = page.getByRole('button', { name: /^next$/i });
    // Advance through Origin, Abilities, Equipment to the Spells step.
    await next.click(); // Origin
    await next.click(); // Abilities
    await next.click(); // Equipment
    await next.click(); // Spells

    await expect(page.getByRole('heading', { name: /spells/i })).toBeVisible();

    // Wizard at level 1: 3 cantrips, 4 prepared spells.
    const cantrips = page.getByRole('group', { name: /cantrips/i });
    const cantripBoxes = cantrips.getByRole('checkbox');
    await cantripBoxes.nth(0).check();
    await cantripBoxes.nth(1).check();
    await cantripBoxes.nth(2).check();

    const prepared = page.getByRole('group', { name: /prepared spells/i });
    const preparedBoxes = prepared.getByRole('checkbox');
    await preparedBoxes.nth(0).check();
    await preparedBoxes.nth(1).check();
    await preparedBoxes.nth(2).check();
    await preparedBoxes.nth(3).check();

    await next.click();
    await expect(page.getByRole('heading', { name: /review/i })).toBeVisible();
    await page.getByRole('textbox', { name: /name/i }).fill('Mialee Spellweave');
    await page.getByRole('button', { name: /create character/i }).click();

    // Lands on the sheet; the chosen spells reach the spell table (Spells tab).
    await expect(page.getByRole('heading', { name: 'Mialee Spellweave' })).toBeVisible();
    await page.getByRole('tab', { name: /spells & details/i }).click();
    await expect(page.getByText(/cantrips & prepared spells/i)).toBeVisible();
  });
});
