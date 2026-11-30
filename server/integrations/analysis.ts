import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database } from '../db.js';
import { analysisInput } from './contracts.js';
import {
  defaultMaxOutputTokens,
  estimateExtractionInputBytes,
  extractCommitments,
  type ExtractionProvider,
} from './extraction.js';

export class IntegrationAnalysisError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function analyzeIntegrationDocument(
  db: Pick<Database, 'execute'>,
  extractionProvider: ExtractionProvider,
  credentials: { provider: string; bearer: string },
  input: unknown,
  options: { signal: AbortSignal; maxOutputTokens?: number },
) {
  const document = analysisInput.parse(input);
  const { provider, bearer } = credentials;
  const maxOutputTokens = options.maxOutputTokens ?? defaultMaxOutputTokens;
  const inputBytes = estimateExtractionInputBytes(document);
  options.signal.throwIfAborted();
  const { rows } = await db.execute(sql`
    select * from bandarlog_api.integration_reserve_analysis(
      ${provider}, ${bearer}, ${inputBytes}, ${maxOutputTokens}
    )
  `);
  const reservation = rows[0];
  switch (reservation?.status) {
    case 'unauthorized':
      throw new IntegrationAnalysisError(401, 'La conexión no tiene acceso al análisis.');
    case 'limited':
      throw new IntegrationAnalysisError(429, 'Se ha alcanzado el límite de análisis.');
    case 'too_large':
      throw new IntegrationAnalysisError(413, 'El análisis supera el tamaño permitido.');
    case 'reserved':
      break;
    default:
      throw new IntegrationAnalysisError(503, 'El análisis no está disponible.');
  }

  const analysisId = String(reservation.reservation_id);
  let published = false;
  try {
    // The reservation query has committed before any external IO.
    const extracted = await extractCommitments(
      extractionProvider,
      document,
      AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]),
      Number(reservation.output_tokens),
    ).catch(() => {
      options.signal.throwIfAborted();
      throw new IntegrationAnalysisError(502, 'El proveedor de análisis no está disponible.');
    });
    options.signal.throwIfAborted();
    const suggestions = extracted.map((suggestion) => ({ ...suggestion, id: randomUUID() }));
    const ids = sql.join(
      suggestions.map(({ id }) => sql`${id}::uuid`),
      sql`, `,
    );
    const result = await db.execute(sql`
      select bandarlog_api.integration_publish_proposals(
        ${provider}, ${bearer}, ${analysisId}::uuid, array[${ids}]::uuid[]
      ) as published
    `);
    published = result.rows[0]?.published === true;
    if (!published)
      throw new IntegrationAnalysisError(
        409,
        'La reserva o el permiso de análisis ya no están vigentes.',
      );
    return { analysisId, suggestions };
  } finally {
    if (!published) {
      try {
        await db.execute(sql`
          select bandarlog_api.integration_finish_analysis(
            ${provider}, ${analysisId}::uuid, 'failed'
          )
        `);
      } catch {
        // If finalization is unavailable, the lease expires and the quota remains charged.
        console.error('No se pudo cerrar la reserva de análisis.');
      }
    }
  }
}
