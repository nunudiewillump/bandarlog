import { expect, test } from '@playwright/test';
import { mobileFixture } from '../fixtures/mobile';

test('task activity opens at the latest entries and older pages are reachable by scrolling', async ({ page }) => {
  const fixture = mobileFixture(1);
  fixture.user.onboardingCompletedAt = '2026-11-01T00:00:00Z';
  const taskId = fixture.allTasks[0].id;
  const event = (id: number) => ({
    id: 'event-' + id,
    taskId,
    userId: fixture.user.id,
    kind: 'comment',
    body: `Comentario ${id}`,
    createdAt: new Date(Date.UTC(2026, 10, id)).toISOString(),
  });
  let olderRequests = 0;
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/api/me')) return route.fulfill({ json: { user: fixture.user, csrf: 'fixture' } });
    if (url.pathname.endsWith('/api/data')) return route.fulfill({ json: fixture.summary() });
    if (url.pathname.endsWith('/api/tutorial')) return route.fulfill({ json: { events: { tutorial_skipped: '2026-11-01T00:00:00Z' } } });
    if (url.pathname.endsWith('/api/activity')) {
      if (url.searchParams.get('cursor') === 'older') {
        olderRequests++;
        return route.fulfill({ json: { items: [event(1)], nextCursor: null } });
      }
      return route.fulfill({ json: { items: [7, 6, 5, 4, 3, 2].map(event), nextCursor: 'older' } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/?task=' + taskId);
  const area = page.getByRole('region', { name: /Actividad de la tarea/ });
  await expect(area.locator('[data-entry]')).toHaveCount(6);
  const initial = await area.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const rect = (id: number) => el.querySelector(`[data-entry="event-${id}"]`)!.getBoundingClientRect();
    return { previousTop: rect(4).top - top, previousBottom: rect(4).bottom - top, lastThreeTop: rect(5).top - top, distanceBottom: el.scrollHeight - el.scrollTop - el.clientHeight };
  });
  expect(initial.previousTop).toBeLessThan(0);
  expect(initial.previousBottom).toBeGreaterThan(0);
  expect(initial.lastThreeTop).toBeGreaterThanOrEqual(0);
  expect(initial.distanceBottom).toBeLessThan(2);
  await area.focus();
  await page.keyboard.press('Home');
  await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBe(0);
  await area.getByRole('button', { name: 'Cargar actividad anterior' }).click();
  await expect(area.getByText('Comentario 1', { exact: true })).toBeVisible();
  expect(olderRequests).toBe(1);
});
