export const groupBase = '/g/' + 'd'.repeat(32);
export const groupHome = groupBase + '/';

// Some suites also exercise unscoped requests. Never strip a different group's prefix.
export function apiPath(url: string) {
  const { pathname } = new URL(url);
  return pathname.startsWith(groupBase + '/api/') ? pathname.slice(groupBase.length) : pathname;
}
