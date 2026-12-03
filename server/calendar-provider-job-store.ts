import { randomUUID } from 'node:crypto';
import type { CalendarProvider } from './calendar-providers.js';
import type { CalendarSyncLease, CalendarSyncSnapshot, CalendarSyncStore } from './calendar-provider-sync.js';

type Port = {
  calendarProviderJobClaim(providers: readonly CalendarProvider[], lease: string): Promise<unknown>;
  calendarProviderJobSnapshot(binding: string, lease: string): Promise<unknown>;
  calendarProviderJobFence(binding: string, lease: string, revision: string | null): Promise<boolean>;
  calendarProviderJobWrite(binding: string, lease: string, revision: string | null, change: object): Promise<boolean>;
};

export function calendarProviderJobStore(port: Port, providers: readonly CalendarProvider[]): CalendarSyncStore {
  return {
    async claim() {
      const leaseId = randomUUID();
      const result = await port.calendarProviderJobClaim(providers, leaseId);
      if (result === null || result === undefined) return null;
      const row = result as CalendarSyncLease;
      if (!row || row.leaseId !== leaseId || !providers.includes(row.provider) ||
          !['queued','creating','connected'].includes(row.phase) || !/^[a-f0-9]{64}$/.test(row.binding) ||
          typeof row.groupId !== 'string' || typeof row.userId !== 'string' ||
          typeof row.sealedRefreshToken !== 'string' || !Number.isInteger(row.failures) || row.failures < 0 ||
          !(row.calendarId === null || typeof row.calendarId === 'string'))
        throw Error('Calendar worker received an invalid lease');
      return row;
    },
    async snapshot(lease) {
      const row = await port.calendarProviderJobSnapshot(lease.binding, lease.leaseId) as CalendarSyncSnapshot | null;
      if (row?.kind === 'revoked') return { kind: 'revoked' };
      if (row?.kind !== 'ready' || !Array.isArray(row.desired) || !Array.isArray(row.mappings) ||
          !/^\d+$/.test(row.revision)) return { kind: 'unavailable' };
      return row;
    },
    fence: (lease, revision) => port.calendarProviderJobFence(lease.binding, lease.leaseId, revision ?? null),
    write: (lease, change, revision) => port.calendarProviderJobWrite(lease.binding, lease.leaseId, revision ?? null, change),
  };
}
