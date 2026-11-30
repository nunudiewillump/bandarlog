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

  let outcome: 'completed' | 'failed' = 'failed';
  try {
    // The reservation query has committed before any external IO.
    const suggestions = await extractCommitments(
      extractionProvider,
      document,
      AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]),
      Number(reservation.output_tokens),
    );
    outcome = 'completed';
    return suggestions;
  } catch {
    options.signal.throwIfAborted();
    throw new IntegrationAnalysisError(502, 'El proveedor de análisis no está disponible.');
  } finally {
    try {
      await db.execute(sql`
        select bandarlog_api.integration_finish_analysis(
          ${provider}, ${reservation.reservation_id}::uuid, ${outcome}
        )
      `);
    } catch {
      // If finalization is unavailable, the lease expires and the quota remains charged.
      console.error('No se pudo cerrar la reserva de análisis.');
    }
  }
}
