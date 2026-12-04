import { sql } from 'drizzle-orm';
import type { CalendarStateStore } from './calendar-authorization.js';
import type { CalendarProvider } from './calendar-providers.js';

type Query = ReturnType<typeof sql>;
export type CalendarSql = (query: Query) => Promise<{ rows: Array<Record<string, unknown>> }>;

export function calendarConnectionStore(execute: CalendarSql) {
  async function one(query: Query) {
    try {
      return (await execute(query)).rows[0]?.value;
    } catch {
      // The Drizzle cause can include a bound, encrypted credential or session ID.
      throw Error('Calendar database operation failed');
    }
  }

  const stateStore = {
    async begin(input) {
      return (await one(sql`SELECT bandarlog_api.calendar_provider_start(
        ${input.provider},${input.sessionId},${input.stateHash},${input.sealedVerifier}) AS value`)) === true;
    },
    async consume(input) {
      const verifier = await one(sql`SELECT bandarlog_api.calendar_provider_consume(
        ${input.provider},${input.sessionId},${input.stateHash}) AS value`);
      return typeof verifier === 'string' ? verifier : null;
    },
  } satisfies CalendarStateStore;

  return {
    stateStore,
    async connect(provider: CalendarProvider, session: string, binding: string, sealedRefreshToken: string) {
      return (await one(sql`SELECT bandarlog_api.calendar_provider_connect(
        ${provider},${session},${binding},${sealedRefreshToken}) AS value`)) === true;
    },
    status: (session: string) => one(sql`SELECT bandarlog_api.calendar_provider_connections_for_actor(${session}) AS value`),
    async disconnect(provider: CalendarProvider, session: string) {
      return (await one(sql`SELECT bandarlog_api.calendar_provider_disconnect(${provider},${session}) AS value`)) === true;
    },
  };
}

export type CalendarConnectionStore = ReturnType<typeof calendarConnectionStore>;
