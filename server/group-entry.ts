import { createHash, randomBytes, randomInt } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { CODE_LIFETIME, codeVerifier, googleEmailAuthoritative, type GoogleClaims } from './auth-security.js';
import { requestCookie } from './remembered-entry.js';

type Candidate = { id: string; name: string };
type Selection = { privateId: string; userId: string; linked: boolean; subject: string | null; email: string };
const token = () => randomBytes(32).toString('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const groupId = z.string().regex(/^[a-f0-9]{32}$/);

export function groupEntryRoutes(options: {
  origin: string;
  production: boolean;
  googleEnabled: boolean;
  challengeSecret: string;
  allowedOrigin: (request: Request) => boolean;
  run: (action: string, values: Record<string, unknown>) => Promise<any>;
  mail: (subject: string, body: string) => unknown;
  wake: () => unknown;
  googleClaims: (code: string, verifier: string, nonce: string) => Promise<GoogleClaims>;
  openGroup: (request: Request, response: Response, selection: Selection) => Promise<void>;
}) {
  const router = express.Router();
  const grantCookie = options.production ? '__Host-bandarlog-entry-grant' : 'bandarlog-entry-grant';
  const browserCookie = (state: string) =>
    (options.production ? '__Host-' : '') + 'bandarlog-entry-google-' + state;
  const cookies = { httpOnly: true, secure: options.production, sameSite: 'lax' as const, path: '/' };
  const run = options.run;
  const grantFrom = (q: Request) => requestCookie(q.headers.cookie, grantCookie) || '';
  const setGrant = (r: Response, grant: string) => r.cookie(grantCookie, grant, { ...cookies, maxAge: 5 * 60000 });

  async function enter(q: Request, r: Response, grant: string, choice: string) {
    const selection: Selection | null = await run('choose', { grant: hash(grant), group: choice });
    if (!selection) return null;
    r.clearCookie(grantCookie, cookies);
    await options.openGroup(q, r, selection);
    return '/g/' + selection.privateId + '/';
  }

  router.use('/api/entry', express.json({ limit: '4kb' }), rateLimit({
    windowMs: 15 * 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false,
    skip: (q) => ['GET', 'HEAD'].includes(q.method) && q.path === '/config',
    message: { error: 'Demasiados intentos. Vuelve a intentarlo más tarde.' },
  }), (q, r, next) => {
    r.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!['GET', 'HEAD'].includes(q.method) && !options.allowedOrigin(q))
      return r.status(403).json({ error: 'Origen no permitido.' });
    next();
  });

  router.get('/api/entry/config', (_q, r) => r.json({ googleEnabled: options.googleEnabled }));
  router.post('/api/entry/code/request', async (q, r) => {
    const input = z.strictObject({ email: z.email().max(254).transform((value) => value.toLowerCase()) }).safeParse(q.body);
    if (!input.success) return r.status(400).json({ error: 'Introduce un correo válido.' });
    const { email } = input.data;
    const challenge = token();
    const code = String(randomInt(1000000)).padStart(6, '0');
    const result = await run('code.request', {
      email, id: hash(challenge),
      verifier: await codeVerifier(options.challengeSecret, challenge, 'group-entry', code),
      mail: options.mail('Tu código de acceso a Bandarlog',
        'Tu código de acceso es: ' + code + '\nCaduca en 10 minutos y solo se puede usar una vez.'),
    });
    if (result.retryAfter)
      return r.status(429).json({ error: 'Espera antes de solicitar otro código.', retryAfter: result.retryAfter });
    void options.wake();
    r.json({ challenge, expiresIn: 600 });
  });
  router.post('/api/entry/code/verify', async (q, r) => {
    const input = z.strictObject({ challenge: hex, code: z.string().regex(/^\d{6}$/) }).safeParse(q.body);
    if (!input.success) return r.status(400).json({ error: 'Introduce el código de seis cifras.' });
    const grant = token();
    const { challenge, code } = input.data;
    const groups: Candidate[] | null = await run('code.verify', {
      id: hash(challenge), grant: hash(grant),
      verifier: await codeVerifier(options.challengeSecret, challenge, 'group-entry', code),
    });
    if (!groups?.length)
      return r.status(400).json({ error: 'El código no es válido o ha caducado. Comprueba el código o solicita otro.' });
    if (groups.length === 1) {
      const destination = await enter(q, r, grant, groups[0].id);
      if (!destination) return r.status(403).json({ error: 'No hay grupos disponibles para esta cuenta.' });
      return r.json({ destination });
    }
    setGrant(r, grant);
    r.json({ destination: '/tus-grupos' });
  });
  router.get('/api/entry/groups', async (q, r) => {
    const grant = grantFrom(q);
    const groups: Candidate[] | null = hex.safeParse(grant).success
      ? await run('groups', { grant: hash(grant) }) : null;
    if (!groups?.length) return r.status(401).json({ error: 'Vuelve a iniciar sesión para elegir un grupo.' });
    r.json({ groups });
  });
  router.post('/api/entry/choose', async (q, r) => {
    const input = z.strictObject({ group: groupId }).safeParse(q.body);
    const grant = grantFrom(q);
    if (!input.success || !hex.safeParse(grant).success)
      return r.status(403).json({ error: 'Vuelve a iniciar sesión para elegir un grupo.' });
    const destination = await enter(q, r, grant, input.data.group);
    if (!destination) return r.status(403).json({ error: 'Este grupo ya no está disponible. Vuelve a iniciar sesión.' });
    r.json({ destination });
  });
  router.get('/api/entry/google/start', async (_q, r) => {
    if (!options.googleEnabled) return r.redirect(303, '/entrar?error=google');
    const state = token(), browser = token(), nonce = token(), verifier = token();
    await run('google.start', { id: hash(state), browser: hash(browser), nonce, verifier });
    r.cookie(browserCookie(state), browser, { ...cookies, maxAge: CODE_LIFETIME });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: process.env.GOOGLE_LOGIN_CLIENT_ID!,
      redirect_uri: options.origin + '/api/auth/google/callback',
      response_type: 'code', scope: 'openid email profile', state, nonce, prompt: 'select_account',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    r.redirect(url.toString());
  });
  router.get('/api/auth/google/callback', async (q, r, next) => {
    const state = hex.safeParse(q.query.state);
    const browser = state.success && requestCookie(q.headers.cookie, browserCookie(state.data));
    if (!state.success || !browser) return next();
    r.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    r.clearCookie(browserCookie(state.data), cookies);
    try {
      const flow = await run('google.consume', { id: hash(state.data), browser: hash(browser) });
      const code = z.string().min(1).max(4096).safeParse(q.query.code);
      if (!flow || !code.success || q.query.error) return r.redirect(303, '/entrar?error=google');
      const claims = await options.googleClaims(code.data, flow.verifier, flow.nonce);
      const grant = token();
      const groups: Candidate[] = await run('google.verify', {
        email: claims.email, subject: claims.sub, authoritative: googleEmailAuthoritative(claims), grant: hash(grant),
      });
      if (!groups.length) return r.redirect(303, '/entrar?error=google-access');
      if (groups.length === 1) {
        const destination = await enter(q, r, grant, groups[0].id);
        return r.redirect(303, destination || '/entrar?error=google-access');
      }
      setGrant(r, grant);
      r.redirect(303, '/tus-grupos');
    } catch {
      r.redirect(303, '/entrar?error=google');
    }
  });
  return router;
}
