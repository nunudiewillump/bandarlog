import { z } from 'zod';
import type { ExtractionProvider } from './extraction.js';

const responsesUrl = 'https://api.openai.com/v1/responses';
const maxResponseBytes = 128 * 1024;
const envelope = z.object({
  status: z.literal('completed'),
  output: z.array(
    z.object({
      type: z.string(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
    }),
  ),
});

async function readResponse(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Respuesta sin cuerpo.');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let json = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(json + decoder.decode()) as unknown;
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) throw new Error('Respuesta demasiado grande.');
      json += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export function openAIExtractionProvider(
  config: { apiKey: string; model: string },
  request: typeof fetch = fetch,
): ExtractionProvider {
  return {
    async extract({ instructions, input, schema, maxOutputTokens, signal }) {
      try {
        const { $schema: _dialect, ...formatSchema } = schema;
        const response = await request(responsesUrl, {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: 'Bearer ' + config.apiKey,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          body: JSON.stringify({
            model: config.model,
            instructions,
            input,
            max_output_tokens: maxOutputTokens,
            store: false,
            tools: [],
            text: {
              format: {
                type: 'json_schema',
                name: 'meeting_actions',
                strict: true,
                schema: formatSchema,
              },
            },
          }),
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw new Error('Respuesta HTTP fallida.');
        }
        const { output } = envelope.parse(await readResponse(response));
        const messages = output.filter(({ type }) => type === 'message');
        const parts = messages[0]?.content;
        if (
          messages.length !== 1 ||
          parts?.length !== 1 ||
          parts[0].type !== 'output_text' ||
          !parts[0].text
        )
          throw new Error('Respuesta estructurada incompleta.');
        return JSON.parse(parts[0].text) as unknown;
      } catch {
        throw new Error('El proveedor de extracción no está disponible.');
      }
    },
  };
}
