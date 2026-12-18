import type { Page } from '@playwright/test';

export async function sessionHome(page: Page) {
  const response = await page.request.get('/api/me');
  if (!response.ok()) throw new Error('Expected an authenticated test session');
  const { group } = await response.json();
  if (!/^[a-f0-9]{32}$/.test(group?.privateId)) throw new Error('Missing test group ID');
  return '/g/' + group.privateId + '/';
}
