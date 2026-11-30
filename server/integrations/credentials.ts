import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db.js';
import { analyzeIntegrationDocument, IntegrationAnalysisError } from './analysis.js';
import type { ExtractionProvider } from './extraction.js';
import { sessionContext } from '../session-context.js';

const providerName = z.enum(['google-docs']);
const secret = z.string().regex(/^[a-f0-9]{64}$/);
const approval = z.strictObject({
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
  code_challenge_method: z.literal('S256'),
  allow_analysis: z.boolean().default(false),
});
const exchange = z.strictObject({
  grant_type: z.literal('authorization_code'),
  code: secret,
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
});
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const randomSecret = () => randomBytes(32).toString('hex');

const bearerFrom = (authorization: string | undefined) =>
  /^Bearer ([a-f0-9]{64})$/i.exec(authorization || '')?.[1];

export function integrationCredentialRoutes(
  db: Pick<Database, 'execute'>,
  extraction?: ExtractionProvider,
) {
  const external = Router();
  const account = Router();
  external.use(
    rateLimit({
      windowMs: 60_000,
      limit: 30,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_q, r) => r.status(429).json({ error: 'Demasiadas solicitudes.' }),
    }),
  );
  account.use(
    rateLimit({
      windowMs: 60_000,
      limit: 12,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (_q, r) => r.locals.user.id,
      handler: (_q, r) => r.status(429).json({ error: 'Demasiadas solicitudes.' }),
    }),
  );

  account.post('/:provider/authorize', async (q, r) => {
    const provider = providerName.parse(q.params.provider);
    const input = approval.parse(q.body);
    if (input.allow_analysis && !extraction)
      return r.status(503).json({ error: 'El análisis no está disponible.' });
    const code = randomSecret();
    const challenge = Buffer.from(input.code_challenge, 'base64url').toString('hex');
    const session = sessionContext.getStore();
    const result = await db.execute(sql`
      select bandarlog_api.integration_issue(${provider}, ${session}, ${sha256(code)}, ${challenge}, ${input.allow_analysis}) as allowed
    `);
    if (!result.rows[0]?.allowed)
      return r.status(403).json({ error: 'La integración no está disponible.' });
    r.status(201).json({ code, expires_in: 300 });
  });
  account.delete('/:provider/connection', async (q, r) => {
    const provider = providerName.parse(q.params.provider);
    await db.execute(sql`
      select bandarlog_api.integration_revoke(${provider}, ${sessionContext.getStore()})
    `);
    r.sendStatus(204);
  });
  external.post('/:provider/token', async (q, r) => {
    const provider = providerName.parse(q.params.provider);
    const input = exchange.parse(q.body);
    const token = randomSecret();
    const result = await db.execute(sql`
      select bandarlog_api.integration_exchange(
        ${provider}, ${sha256(input.code)}, ${input.code_verifier}, ${sha256(token)}
      ) as scope
    `);
    const scope = result.rows[0]?.scope;
    if (!scope) return r.status(400).json({ error: 'invalid_grant' });
    r.json({
      access_token: token,
      token_type: 'Bearer',
      expires_in: 28_800,
      scope,
    });
  });
  external.get('/:provider/connection', async (q, r) => {
    const provider = providerName.parse(q.params.provider);
    const bearer = bearerFrom(q.get('Authorization'));
    const result =
      bearer &&
      (await db.execute(sql`
      select bandarlog_api.integration_actor(${provider}, ${bearer}) as actor
    `));
    if (!result || !result.rows[0]?.actor) {
      r.set('WWW-Authenticate', 'Bearer');
      return r.status(401).json({ error: 'invalid_token' });
    }
    r.json({ connected: true });
  });
  external.post('/:provider/analysis', async (q, r) => {
    const provider = providerName.parse(q.params.provider);
    const bearer = bearerFrom(q.get('Authorization'));
    if (!bearer) {
      r.set('WWW-Authenticate', 'Bearer');
      return r.status(401).json({ error: 'invalid_token' });
    }
    if (!extraction) return r.status(503).json({ error: 'El análisis no está disponible.' });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    r.once('close', cancel);
    try {
      const suggestions = await analyzeIntegrationDocument(
        db,
        extraction,
        { provider, bearer },
        q.body,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) r.json({ suggestions });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof IntegrationAnalysisError) {
        if (error.status === 401) r.set('WWW-Authenticate', 'Bearer');
        r.status(error.status).json({ error: error.message });
        return;
      }
      throw error;
    } finally {
      r.off('close', cancel);
    }
  });
  return { external, account };
}
