import { readdirSync } from 'node:fs';

export type TestPlan = { node: string[]; browser: string[]; full: boolean; reasons: string[] };
const cases = (names: string, browser = false) =>
  names
    .split(' ')
    .filter(Boolean)
    .map((name) => (browser ? 'tests/browser/' + name + '.spec.ts' : 'tests/' + name + '.test.ts'));
const rules: { matches: RegExp; node: string; browser: string }[] = [
  {
    matches:
      /^(server\/(mail[^/]*|resend[^/]*)\.ts|scripts\/(setup-resend\.ts|build-mail-artwork\.mjs)|public\/monkey-(key|wave)-2d\.png)$/,
    node: 'mail mail-template resend resend-api config api forest-auth groups-api',
    browser: 'mail-team access-recovery flows entity-settings publication',
  },
  {
    matches: /^(src\/(AuthScreen|Onboarding|pending-access)\.tsx?|server\/remembered-entry\.ts)$/,
    node: 'client-access auth-security forest-auth remembered-entry',
    browser: 'access-recovery forest flows remembered-entry publication',
  },
  {
    matches:
      /^(src\/(Profile[^/]*|PhotoEditor|DeviceNotifications)\.tsx?|src\/profile-panel\.css|server\/(preferences|photos|push)\.ts)$/,
    node: 'preferences push api',
    browser: 'desktop-implementation forest mobile-v2',
  },
  {
    matches:
      /^(src\/(Task[^/]*|task-people|deadline|Workload|workload|AnimatedCounter)\.tsx?|src\/task-details\.css|server\/task-checklist\.ts)$/,
    node: 'task-checklist task-people deadline workload api',
    browser: 'task-details workflow-fixes mobile-v2 entity-settings role-actions',
  },
  {
    matches:
      /^(shared\/project-types\.ts|server\/project-(input|summaries)\.ts|src\/(EntitySettings|CommissionSettings)\.tsx|src\/(project-experience|entity-settings)\.css)$/,
    node: 'unified-projects project-migration api',
    browser: 'project-experience entity-settings task-details role-actions mobile-v2',
  },
  {
    matches:
      /^(src\/Tutorial[^/]*\.tsx|src\/tutorial\.css|shared\/tutorial\.ts|server\/tutorial\.ts)$/,
    node: 'tutorial tutorial-storage api',
    browser: 'tutorial mobile-v2',
  },
  {
    matches:
      /^(server\/artwork\.ts$|shared\/scout-catalog\.ts$|src\/Artwork\.tsx$|scripts\/(build-artwork-icons\.ts|import-artwork-sheet\.mjs)$|public\/artwork\/)/,
    node: 'artwork scout-catalog',
    browser: 'entity-settings workflow-fixes mobile-v2',
  },
  {
    matches:
      /^(src\/(BotanicalCanopy|ForestHeader|BananaLoader)\.tsx|src\/botanical-canopy\.css|shared\/forest-art\.ts)$/,
    node: '',
    browser: 'desktop-implementation forest mobile-v2 typography forest-landing',
  },
  {
    matches:
      /^(server\/public-site\.ts$|public\/(public-site\.css$|landing-motion\.js$|landing\/)|docs\/forest-landing\/rig\/|scripts\/render-keyboard-animation\.mjs$)/,
    node: 'landing-animation groups-api',
    browser: 'forest-landing publication remembered-entry typography',
  },
  {
    matches: /^(public\/(typography\.css$|public-fonts\/)|src\/desktop-forest\.css$)/,
    node: '',
    browser: 'typography desktop-implementation mobile-v2 forest-landing publication',
  },
  {
    matches:
      /^(public\/(sw\.js|offline[^/]*\.(js|html)|manifest\.webmanifest)|src\/(offline|pwa|SyncStatus|group-location)\.tsx?)$/,
    node: 'offline-scripts client-access groups-api',
    browser: 'remembered-entry publication workflow-fixes project-experience mobile-v2',
  },
  {
    matches: /^src\/(focus|MobileUX|scroll-lock|Select|api)\.tsx?$/,
    node: 'focus client-access task-people',
    browser: 'mobile-v2 workflow-fixes desktop-implementation role-actions task-details',
  },
];

export function inventory(root = '.') {
  return {
    node: readdirSync(root + '/tests')
      .filter((f) => f.endsWith('.test.ts'))
      .map((f) => 'tests/' + f)
      .sort(),
    browser: readdirSync(root + '/tests/browser')
      .filter((f) => f.endsWith('.spec.ts'))
      .map((f) => 'tests/browser/' + f)
      .sort(),
  };
}

const adoptionTag = '0062_adoption_exclude_audit_groups';
export const adoptionMigrationPath = 'migrations/' + adoptionTag + '.sql';
export const adoptionMigrationHash = '8866d43471362623aa88b1c77fab37b5a092571ada028e5578bdecfcd6ed3b84';

type JournalEntry = { idx: number; version: string; when: number; tag: string; breakpoints: boolean };
type Journal = { entries?: JournalEntry[] };

export function isVerifiedAdoptionAppend(before: Journal, after: Journal, hash: string): boolean {
  if (!Array.isArray(before.entries) || !Array.isArray(after.entries) || hash !== adoptionMigrationHash)
    return false;
  const { entries: previous, ...oldMeta } = before;
  const { entries: next, ...newMeta } = after;
  const last = previous.at(-1);
  const added = next.at(-1);
  return Boolean(
    last && added &&
    next.length === previous.length + 1 &&
    JSON.stringify(oldMeta) === JSON.stringify(newMeta) &&
    JSON.stringify(next.slice(0, -1)) === JSON.stringify(previous) &&
    added.tag === adoptionTag && added.idx === last.idx + 1 &&
    added.version === last.version && added.breakpoints === true &&
    Number.isSafeInteger(added.when) && added.when > last.when,
  );
}

const calendarProviderTags = ['0063_calendar_provider_state', '0064_calendar_provider_jobs'];
export const calendarProviderMigrationPaths = calendarProviderTags.map(tag => 'migrations/' + tag + '.sql');
const calendarProviderMigrationHashes = ['e9fa16186639c17b69924fa818ac337d05a46296c71cabff7ad1a4da669fa8e8','cb5647648c616fbc3a3b8d3189b941a6b9604654e53c5daeac35a29ffed28eb6'];

export function isVerifiedCalendarProviderAppend(before: Journal, after: Journal, hashes: string[]) {
  if (!Array.isArray(before.entries) || !Array.isArray(after.entries) ||
      JSON.stringify(hashes) !== JSON.stringify(calendarProviderMigrationHashes)) return false;
  const { entries: previous, ...oldMeta } = before;
  const { entries: next, ...newMeta } = after;
  const last = previous.at(-1), added = next.slice(previous.length);
  return Boolean(last && last.tag === '0062_adoption_exclude_audit_groups' &&
    added.length === calendarProviderTags.length &&
    JSON.stringify(oldMeta) === JSON.stringify(newMeta) &&
    JSON.stringify(next.slice(0, previous.length)) === JSON.stringify(previous) &&
    added.every((entry, i) => entry.tag === calendarProviderTags[i] &&
      entry.idx === last.idx + i + 1 && entry.version === last.version && entry.breakpoints === true &&
      Number.isSafeInteger(entry.when) && entry.when > (i ? added[i - 1].when : last.when)));
}

export function selectTests(
  paths: string[],
  available = inventory(),
  forceFull = false,
  adoptionAppendVerified = false,
  calendarProviderAppendVerified = false,
): TestPlan {
  const calendarOnly = /^(?:server\/(?:calendar-[a-z-]+|index|db|global-operations|http-security)\.ts|src\/CalendarSettings\.tsx|tests\/(?:calendar-[a-z-]+|project-migration|ci-plan)\.test\.ts|tests\/browser\/calendar-[a-z-]+\.spec\.ts|scripts\/ci-(plan|scope)\.ts|docs\/calendar-sync\/[a-z-]+\.md)$/;
  const homeVineOnly = /^(?:src\/(?:MobileCompletionVine\.tsx|mobile-completion-vine\.css)|tests\/browser\/home-quick-actions\.spec\.ts)$/;
  const journal = 'migrations/meta/_journal.json';
  if (!forceFull && calendarProviderAppendVerified && paths.includes(journal) &&
      calendarProviderMigrationPaths.every(path => paths.includes(path)) &&
      paths.every(path => path === journal || calendarProviderMigrationPaths.includes(path) || calendarOnly.test(path) || homeVineOnly.test(path))) {
    const node = cases('calendar-authorization calendar-credentials calendar-provider-config calendar-provider-http calendar-provider-jobs calendar-provider-state calendar-provider-sync calendar-providers calendar-reconciliation calendar-sync auth-security identity-proxy project-migration groups-postgres ci-plan').sort();
    const browser = cases(paths.some(path => homeVineOnly.test(path))
      ? 'calendar-providers-ui calendar-sync home-quick-actions'
      : 'calendar-providers-ui calendar-sync', true).sort();
    if (node.every(file => available.node.includes(file)) && browser.every(file => available.browser.includes(file)))
      return { node, browser, full: false, reasons: ['Proveedor de calendario: migraciones verificadas, OAuth, permisos, trabajos, interfaz y regresión Apple.'] };
  }
  // A verified, isolated replacement of the analytics function does not change UI routes or schema contracts.
  const allowedAdoptionPaths = new Set([
    adoptionMigrationPath, 'migrations/meta/_journal.json', 'tests/groups-postgres.test.ts',
    'scripts/ci-plan.ts', 'scripts/ci-scope.ts', 'tests/ci-plan.test.ts',
  ]);
  if (!forceFull && adoptionAppendVerified && paths.includes(adoptionMigrationPath) &&
      paths.includes('migrations/meta/_journal.json') && paths.every((path) => allowedAdoptionPaths.has(path))) {
    const node = cases('adoption groups-postgres ci-plan').sort();
    const browser = cases('adoption-insights', true);
    if (node.every((file) => available.node.includes(file)) &&
        browser.every((file) => available.browser.includes(file)))
      return { node, browser, full: false, reasons: ['Migración aislada de adopción: agregados, permisos y comprobaciones del selector.'] };
  }
  const node = new Set<string>();
  const browser = new Set<string>();
  const reasons: string[] = [];
  let full = forceFull;
  for (const path of paths) {
    if (homeVineOnly.test(path) && available.browser.includes('tests/browser/home-quick-actions.spec.ts')) {
      browser.add('tests/browser/home-quick-actions.spec.ts');
      continue;
    }
    // This regression file is introduced separately; either merge order works.
    if (
      available.browser.includes('tests/browser/mobile-canopy.spec.ts') &&
      ([
        'src/BotanicalCanopy.tsx',
        'src/ForestHeader.tsx',
        'src/botanical-canopy.css',
        'src/ProfileForm.tsx',
        'src/ProfilePanel.tsx',
        'src/MobileUX.tsx',
        'src/pwa.ts',
        'server/preferences.ts',
        'server/public-site.ts',
        'public/public-site.css',
        'public/landing-motion.js',
        'public/typography.css',
        'src/desktop-forest.css',
      ].includes(path) ||
        path.startsWith('public/public-fonts/'))
    )
      browser.add('tests/browser/mobile-canopy.spec.ts');
    if (
      /^(artifacts\/|docs\/(?!forest-landing\/rig\/).*\.(md|json|png|webp)$)/.test(path) ||
      /^(README|PRODUCT|DESIGN|AGENTS)\.md$/.test(path)
    )
      continue;
    if (available.node.includes(path)) {
      node.add(path);
      continue;
    }
    if (available.browser.includes(path)) {
      browser.add(path);
      continue;
    }
    if (
      /^(src\/(main\.tsx|types\.ts|styles\.css|forest\.css|workflow-fixes\.css)|index\.html)$/.test(
        path,
      )
    ) {
      available.browser.forEach((file) => browser.add(file));
      reasons.push('Cobertura de todo el navegador: estructura o estilo global (' + path + ').');
      continue;
    }
    const matched = rules.filter((rule) => rule.matches.test(path));
    if (!matched.length) {
      // Schema/migrations, permissions, dependencies,
      // test infrastructure, deleted tests and unknown files expand coverage.
      full = true;
      reasons.push('Cobertura completa: cambio transversal o sin mapa (' + path + ').');
      continue;
    }
    for (const rule of matched) {
      cases(rule.node).forEach((test) => node.add(test));
      cases(rule.browser, true).forEach((test) => browser.add(test));
    }
  }
  if (
    [...node].some((file) => !available.node.includes(file)) ||
    [...browser].some((file) => !available.browser.includes(file))
  ) {
    full = true;
    reasons.push('El mapa referencia una prueba ausente; se amplía la cobertura.');
  }
  if (forceFull) reasons.push('Validación completa solicitada o main sin evidencia reutilizable.');
  return {
    node: full ? available.node : [...node].filter((f) => available.node.includes(f)).sort(),
    browser: full
      ? available.browser
      : [...browser].filter((f) => available.browser.includes(f)).sort(),
    full,
    reasons: reasons.length
      ? reasons
      : ['Pruebas de las áreas afectadas; compilación y tipos siempre obligatorios.'],
  };
}

export const validTree = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export function reusableRun(run: any, proof: any, tree: string, repository: string) {
  return Boolean(
    validTree(tree) &&
    run?.event === 'pull_request' &&
    run.status === 'completed' &&
    run.conclusion === 'success' &&
    run.path === '.github/workflows/checks.yml' &&
    run.head_repository?.full_name === repository &&
    proof?.version === 1 &&
    proof.runId === run.id &&
    proof.event === 'pull_request' &&
    proof.coverageComplete === true &&
    proof.tree === tree,
  );
}
