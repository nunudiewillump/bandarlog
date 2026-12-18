import { groupHome, apiPath } from '../fixtures/group-route';
import { expect, test, type Page } from '@playwright/test';
import { mobileFixture } from '../fixtures/mobile';
import type { User } from '../../src/types';

async function openPeople(page: Page, count: number, role: User['role'] = 'admin') {
  const fixture = mobileFixture(1);
  fixture.user.role = role;
  fixture.user.onboardingCompletedAt = '2026-11-01T00:00:00Z';
  fixture.data.users = [
    fixture.user,
    ...Array.from({ length: count - 1 }, (_, index) => ({
      id: index === 0 ? 'other' : `person-${index}`,
      name: `Persona ${index + 1}`,
      email: `persona-${index + 1}@example.test`,
      role: 'member',
    })),
  ];
  await page.route('**/api/**', (route) => {
    const path = apiPath(route.request().url());
    if (path === '/api/me')
      return route.fulfill({ json: { user: fixture.user, csrf: 'synthetic-csrf' } });
    if (path === '/api/data') return route.fulfill({ json: fixture.summary() });
    if (path === '/api/health') return route.fulfill({ json: { ok: true } });
    if (path === '/api/tutorial')
      return route.fulfill({ json: { events: { tutorial_skipped: '2026-11-01T00:00:00Z' } } });
    return route.fulfill({ json: [] });
  });
  await page.goto(groupHome + '?view=people');
  const grid = page.locator('.people-grid');
  await expect(grid.locator('.people-card')).toHaveCount(count);
  const dismiss = page.getByRole('button', { name: 'Ahora no', exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
  return grid;
}

test('People uses 3, 4 and 8 columns at the exact count thresholds', async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 900 });
  for (const [count, columns] of [[50, 3], [51, 4], [100, 4], [101, 8]]) {
    await page.unrouteAll({ behavior: 'wait' });
    const grid = await openPeople(page, count);
    await expect(grid).toHaveAttribute('data-columns', String(columns));
    await expect.poll(() =>
      grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length),
    ).toBe(columns);
  }
});

test('Mouse and keyboard reveal the details and admin actions without shifting the list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const grid = await openPeople(page, 8);
  const card = grid.locator('.people-card').nth(1);
  const summary = card.locator(':scope > .people-card-summary');
  const detail = card.locator('.people-card-detail');
  await expect(summary.locator('strong')).toHaveText('Persona 1');
  await expect(summary.locator('small')).toHaveText('Miembro');
  await expect(summary.locator('.avatar')).toBeVisible();
  await expect(detail).toBeHidden();
  // Playwright scrolls the summary into view before hovering.
  const nextRow = grid.locator('.people-card').nth(4);
  const positionInGrid = () =>
    nextRow.evaluate((element) => {
      const row = element.getBoundingClientRect();
      const bounds = element.parentElement!.getBoundingClientRect();
      return { x: row.left - bounds.left, y: row.top - bounds.top, width: row.width, height: row.height };
    });
  const before = await positionInGrid();
  await summary.hover();
  await expect(detail.getByText('persona-1@example.test')).toBeVisible();
  await expect(detail.getByRole('combobox', { name: 'Rol global de Persona 1' })).toBeVisible();
  await expect(detail.getByText(/pendientes/)).toBeVisible();
  expect(await positionInGrid()).toEqual(before);
  await page.mouse.move(0, 0);
  await expect(detail).toBeHidden();
  await summary.focus();
  await summary.press('Enter');
  await expect(detail).toBeVisible();
  await summary.press('Tab');
  await expect(detail.getByRole('button', { name: /pendientes/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(summary).toBeFocused();
});

test.describe('táctil', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 800 } });
  test('Touch opens and closes a readable card without admin controls', async ({ page }) => {
    const grid = await openPeople(page, 8, 'coordination');
    const card = grid.locator('.people-card').nth(1);
    const summary = card.locator(':scope > .people-card-summary');
    const detail = card.locator('.people-card-detail');
    await expect(detail).toBeHidden();
    await summary.tap();
    await expect(detail.getByText('persona-1@example.test')).toBeVisible();
    await expect(detail.getByRole('combobox')).toHaveCount(0);
    expect(await grid.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await summary.tap();
    await expect(detail).toBeHidden();
  });
});
