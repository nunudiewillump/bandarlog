import type { CalendarFeed } from './calendar-ics.js';
import { component } from './components.js';
import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { groupContext, signGroupAuthority, type Group } from './group-context.js';

function camel(value: any): any {
  if (Array.isArray(value)) return value.map(camel);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
        camel(v),
      ]),
    );
  return value;
}
/** Each method corresponds to a database capability, never arbitrary global SQL. */
export function globalOperations(connection: any, scoped: any) {
  async function execute(query: any) {
    try {
      return await connection.execute(query);
    } catch (cause: any) {
      // Drizzle errors carry SQL parameters, including bearer tokens and VAPID keys.
      const error = new Error('No se pudo completar la operación global.');
      Object.assign(error, {
        code: cause?.code || cause?.cause?.code || 'GLOBAL_OPERATION_FAILED',
      });
      throw error;
    }
  }
  async function one(query: any) {
    const result = await execute(query);
    return camel(result.rows[0]?.value ?? null);
  }
  async function many(query: any) {
    const result = await execute(query);
    return result.rows.map((r: any) => camel(r.value));
  }
  return {
    registerDispatchKey: (id: string, fingerprint: string) =>
      one(sql`select bandarlog_api.register_dispatch_key(${id},${fingerprint}) as value`),
    dispatchKeyFingerprint: (id: string): Promise<string | null> =>
      one(sql`select bandarlog_api.dispatch_key_fingerprint(${id}) as value`),
    calendarProviderGroup: (provider: 'google' | 'outlook', state: string): Promise<Group | null> =>
      one(sql`select bandarlog_api.calendar_provider_group(${provider},${state}) as value`),
    calendarProviderJobNext: (providers: readonly string[]): Promise<string | null> =>
      one(sql`select bandarlog_api.calendar_provider_next(${JSON.stringify(providers)}::jsonb) as value`),
    calendarProviderJobClaim: (providers: readonly string[], lease: string) =>
      one(sql`select bandarlog_api.calendar_provider_claim(${JSON.stringify(providers)}::jsonb,${lease}::uuid) as value`),
    calendarProviderJobSnapshot: (binding: string, lease: string) =>
      one(sql`select bandarlog_api.calendar_provider_snapshot(${binding},${lease}::uuid) as value`),
    calendarProviderJobFence: (binding: string, lease: string, revision: string | null): Promise<boolean> =>
      one(sql`select bandarlog_api.calendar_provider_fence(${binding},${lease}::uuid,${revision}) as value`),
    calendarProviderJobWrite: (binding: string, lease: string, revision: string | null, change: object): Promise<boolean> =>
      one(sql`select bandarlog_api.calendar_provider_write(${binding},${lease}::uuid,${revision},${JSON.stringify(change)}::jsonb) as value`),
    calendarFeed: (hash: string, observe: boolean): Promise<CalendarFeed | null> =>
      one(sql`select bandarlog_api.calendar_feed(${hash},${observe}) as value`),
    recordCalendar: (data: { requests: number; errors: number; notModified: number; generated: number; ms: number; bytes: number }) =>
      execute(sql`select bandarlog_api.calendar_record(${data.requests},${data.errors},
        ${data.notModified},${data.generated},${data.ms},${data.bytes})`),
    calendarMetrics: (token: string) =>
      one(sql`select bandarlog_api.calendar_metrics(${token}) as value`),
    resolveGroup: (key: string): Promise<Group | null> =>
      one(sql`select bandarlog_api.resolve_group(${key}) as value`),
    oauthGroup: (hash: string): Promise<Group | null> =>
      one(sql`select bandarlog_api.oauth_group(${hash}) as value`),
    entryGroup: (hash: string, privateId: string, legacy: boolean): Promise<string | null> =>
      one(sql`select bandarlog_api.entry_group(${hash},${privateId},${legacy}) as value`),
    jobGroups: (pending: boolean, mail: boolean): Promise<Group[]> =>
      many(sql`select bandarlog_api.job_groups(${pending},${mail}) as value`),
    async updateGroup(
      actor: string,
      input: { name: string; colorPrimary: string; colorSecondary: string },
    ) {
      if (!groupContext.getStore()) throw Error('Falta el contexto privado del grupo.');
      await scoped.execute(
        sql`select bandarlog_api.update_group(${actor},${input.name},${input.colorPrimary},${input.colorSecondary})`,
      );
    },
    publicPushKey: (): Promise<string | null> =>
      one(sql`select bandarlog_api.public_push_key() as value`),
    pushKeys: (publicKey: string, privateKey: string) =>
      one(sql`select bandarlog_api.push_keys(${publicKey},${privateKey}) as value`),
    requestGroup: (hash: string, input: unknown, mail: unknown) => {
      const inputJson = JSON.stringify(input),
        mailJson = JSON.stringify(mail);
      if (component() !== 'identity')
        return one(
          sql`select bandarlog_api.request_group(${hash},${inputJson}::jsonb,${mailJson}::jsonb) as value`,
        );
      const deadline = Date.now() + 30000;
      const proof = createHmac('sha256', Buffer.from(process.env.GROUP_CONTEXT_SECRET!, 'hex'))
        .update(['registration-v2', hash, String(deadline), inputJson, mailJson].join('\n'))
        .digest('hex');
      return one(
        sql`select bandarlog_api.request_group_proof_v2(${hash},${inputJson},${mailJson},${deadline},${proof}) as value`,
      );
    },
    registration: (hash: string) =>
      one(
        component() === 'identity'
          ? sql`select bandarlog_api.registration_proof(${hash}) as value`
          : sql`select bandarlog_api.registration(${hash}) as value`,
      ),
    reviewGroup: (
      hash: string,
      decision: string,
      activation: string,
      mail: unknown,
    ): Promise<boolean> =>
      one(
        component() === 'identity'
          ? sql`select bandarlog_api.review_group_proof(${hash},${decision},${activation},${JSON.stringify(mail)}::jsonb) as value`
          : sql`select bandarlog_api.review_group(${hash},${decision},${activation},${JSON.stringify(mail)}::jsonb) as value`,
      ),
    activateGroup: (hash: string, session: string, csrf: string): Promise<Group | null> =>
      one(
        component() === 'identity'
          ? sql`select bandarlog_api.activate_group_proof(${hash},${session},${csrf}) as value`
          : sql`select bandarlog_api.activate_group(${hash},${session},${csrf}) as value`,
      ),
    refreshPlatformLease: (id: string, lease: string): Promise<boolean> =>
      one(sql`select bandarlog_api.refresh_platform_lease(${id},${lease}) as value`),
    claimPlatformMail: () =>
      many(
        component() === 'delivery'
          ? sql`select bandarlog_api.claim_platform_mail_v2() as value`
          : sql`select bandarlog_api.claim_platform_mail() as value`,
      ),
    finishPlatformMail: (id: string, result: unknown, lease?: string) =>
      one(
        component() === 'delivery'
          ? sql`select bandarlog_api.finish_platform_mail_v2(${id},${lease},${JSON.stringify(result)}::jsonb) as value`
          : sql`select bandarlog_api.finish_platform_mail(${id},${JSON.stringify(result)}::jsonb) as value`,
      ),
    platformNext: (): Promise<string | null> =>
      one(
        component() === 'delivery'
          ? sql`select bandarlog_api.platform_next_v2() as value`
          : sql`select bandarlog_api.platform_next() as value`,
      ),
    groupEntry: (action: string, values: Record<string, unknown>) => {
      const body = JSON.stringify(values);
      const deadline = Date.now() + 30000;
      const proof = signGroupAuthority(['group-entry-v1', action, String(deadline), body].join('\n'));
      return one(sql`select bandarlog_api.group_entry(${action},${body},${deadline},${proof}) as value`);
    },
    adminAuth: (action: string, body: string, deadline: number, proof: string) =>
      one(
        sql`select bandarlog_api.platform_admin_auth(${action},${body},${deadline},${proof}) as value`,
      ),
    adminDenial: (method: string, count: number) =>
      one(sql`select bandarlog_api.platform_admin_denial(${method},${count}) as value`),
    adminPrune: () => one(sql`select bandarlog_api.platform_admin_prune() as value`),
    adminMe: (token: string) => one(sql`select bandarlog_api.platform_admin_me(${token}) as value`),
    adminClose: (token: string, csrf: string) =>
      one(sql`select bandarlog_api.platform_admin_close(${token},${csrf}) as value`),
    adminRead: (
      token: string,
      view: string,
      days: number,
      cursor: string,
      limit: number,
      filter: string,
    ) =>
      one(
        sql`select bandarlog_api.platform_admin_read(${token},${view},${days},${cursor},${limit},${filter}) as value`,
      ),
    productFeedbackList: (token: string, after: string | null, limit: number, status: string) =>
      one(sql`select bandarlog_api.product_feedback_list(${token},${after}::uuid,${limit},${status}) as value`),
    queueProductSurveyFollowups: () =>
      one(sql`select bandarlog_api.queue_product_survey_followups() as value`),
    productCampaignLibrary: (token: string) =>
      one(sql`select bandarlog_api.product_campaign_library(${token}) as value`),
    productCampaignVersion: (token: string, campaign: string, version: number) =>
      one(sql`select bandarlog_api.product_campaign_version(${token},${campaign},${version}) as value`),
    saveProductCampaign: (token: string, csrf: string, campaign: string, version: number, config: unknown) =>
      one(sql`select bandarlog_api.product_campaign_save(${token},${csrf},${campaign},${version},${JSON.stringify(config)}::jsonb) as value`),
    adoptionInsights: (token: string, days: number, role: string, version: number) =>
      one(sql`select bandarlog_api.adoption_insights(${token},${days},${role},${version}) as value`),
    productInsightsSegments: (token: string, dimension: string) =>
      one(sql`select bandarlog_api.product_insights_segments(${token},${dimension}) as value`),
    productCampaignResults: (token: string, campaign: string, version: number) =>
      one(sql`select bandarlog_api.product_campaign_results(${token},${campaign},${version}) as value`),
    productCampaignStatus: (token: string) =>
      one(sql`select bandarlog_api.product_campaign_status(${token}) as value`),
    setProductCampaignPaused: (token: string, csrf: string, campaign: string, paused: boolean) =>
      one(sql`select bandarlog_api.product_campaign_set_paused(${token},${csrf},${campaign},${paused}) as value`),
    productSurveyInsights: (token: string, period: number) =>
      one(sql`select bandarlog_api.product_survey_insights(${token},${period}) as value`),
    productFeedbackInsights: (token: string, period: number) =>
      one(sql`select bandarlog_api.product_feedback_insights(${token},${period}) as value`),
    productFeedbackReview: (token: string, csrf: string, id: string, status: string, revision: number) =>
      one(sql`select bandarlog_api.product_feedback_review(${token},${csrf},${id}::uuid,${status},${revision}) as value`),
    adminRequest: (token: string, id: string) =>
      one(sql`select bandarlog_api.platform_admin_request(${token},${id}) as value`),
    adminReview: (token: string, csrf: string, body: string, deadline: number, proof: string) =>
      one(
        sql`select bandarlog_api.platform_admin_review(${token},${csrf},${body},${deadline},${proof}) as value`,
      ),
    adminTestMail: (token: string, csrf: string, body: string, deadline: number, proof: string) =>
      one(
        sql`select bandarlog_api.platform_admin_test_mail(${token},${csrf},${body},${deadline},${proof}) as value`,
      ),
    health: () => connection.execute(sql`select 1`),
  };
}
export type GlobalOperations = ReturnType<typeof globalOperations>;
