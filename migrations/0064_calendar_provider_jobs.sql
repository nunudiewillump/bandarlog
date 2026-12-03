ALTER TABLE bandarlog_api.calendar_provider_connections
  ADD COLUMN revision bigint NOT NULL DEFAULT 0,
  ADD COLUMN next_run_at timestamptz DEFAULT now(),
  ADD COLUMN lease_id uuid,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN last_sync_at timestamptz,
  ADD COLUMN failures integer NOT NULL DEFAULT 0 CHECK (failures>=0),
  ADD COLUMN last_reason text;
--> statement-breakpoint
CREATE INDEX calendar_provider_due ON bandarlog_api.calendar_provider_connections(provider,next_run_at)
  WHERE next_run_at IS NOT NULL AND phase IN ('queued','creating','connected');
--> statement-breakpoint
CREATE TABLE bandarlog_api.calendar_provider_events (
  group_id text NOT NULL,
  user_id text NOT NULL,
  provider text NOT NULL,
  task_id text NOT NULL CHECK (length(task_id) BETWEEN 1 AND 256),
  operation_id uuid NOT NULL,
  remote_id text CHECK (length(remote_id) BETWEEN 1 AND 1024 AND lower(remote_id)<>'primary'),
  fingerprint text CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  create_attempted boolean NOT NULL DEFAULT false,
  PRIMARY KEY(group_id,user_id,provider,task_id),
  FOREIGN KEY(group_id,user_id,provider)
    REFERENCES bandarlog_api.calendar_provider_connections(group_id,user_id,provider) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.calendar_provider_connect(
  p_provider text,p_session text,p_hash text,p_refresh text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a jsonb := bandarlog_api.current_calendar_provider_session(p_session);
BEGIN
  IF a IS NULL OR p_provider IS NULL OR p_provider NOT IN ('google','outlook') THEN RETURN false; END IF;
  DELETE FROM bandarlog_api.calendar_provider_states
    WHERE (group_id,user_id,provider,session_id,state_hash)=(a->>'group',a->>'id',p_provider,p_session,p_hash)
      AND expires_at>now() AND claimed_at IS NOT NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO bandarlog_api.calendar_provider_connections AS c
    (group_id,user_id,provider,binding,sealed_refresh_token)
    VALUES (a->>'group',a->>'id',p_provider,p_hash,p_refresh)
    ON CONFLICT(group_id,user_id,provider) DO UPDATE SET
      binding=excluded.binding,sealed_refresh_token=excluded.sealed_refresh_token,
      phase='queued',lease_id=NULL,lease_until=NULL,next_run_at=now(),
      last_reason=NULL,failures=0,revision=c.revision+1
    WHERE c.phase='reauthorize';
  RETURN FOUND;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.calendar_provider_connections_for_actor(p_session text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a jsonb := bandarlog_api.current_calendar_provider_session(p_session);
BEGIN
  RETURN coalesce((
    SELECT jsonb_object_agg(c.provider,jsonb_build_object('phase',c.phase,'lastSyncAt',c.last_sync_at))
    FROM bandarlog_api.calendar_provider_connections c
    WHERE (c.group_id,c.user_id)=(a->>'group',a->>'id')
  ),'{}'::jsonb);
END $$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_eligible(p_group text,p_user text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS(
    SELECT FROM public.users u JOIN public.scout_groups g ON g.id=u.group_id
    WHERE (u.group_id,u.id)=(p_group,p_user) AND u.disabled_at IS NULL AND g.plan<>'audit-archived'
  )
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_next(p_providers jsonb) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT min(greatest(c.next_run_at,coalesce(c.lease_until,'-infinity')))
  FROM bandarlog_api.calendar_provider_connections c
  WHERE c.phase IN ('queued','creating','connected') AND c.next_run_at IS NOT NULL AND p_providers ? c.provider
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_claim(p_providers jsonb,p_lease uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH due AS (
    SELECT c.binding
    FROM bandarlog_api.calendar_provider_connections c
    WHERE c.phase IN ('queued','creating','connected') AND p_providers ? c.provider
      AND c.next_run_at<=statement_timestamp() AND (c.lease_until IS NULL OR c.lease_until<=statement_timestamp())
    ORDER BY c.next_run_at,c.binding LIMIT 1 FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE bandarlog_api.calendar_provider_connections c
    SET lease_id=p_lease,lease_until=statement_timestamp()+interval '2 minutes'
    FROM due WHERE c.binding=due.binding AND p_lease IS NOT NULL RETURNING c.*
  )
  SELECT jsonb_build_object('groupId',c.group_id,'userId',c.user_id,'provider',c.provider,
    'binding',c.binding,'leaseId',c.lease_id,'phase',c.phase,'calendarId',c.calendar_id,
    'sealedRefreshToken',c.sealed_refresh_token,'failures',c.failures) FROM taken c
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_fence(p_binding text,p_lease uuid,p_revision text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT FROM bandarlog_api.calendar_provider_connections c
    WHERE (c.binding,c.lease_id)=(p_binding,p_lease) AND c.lease_until>statement_timestamp()
      AND (p_revision IS NULL OR c.revision::text=p_revision)
      AND bandarlog_api.calendar_provider_eligible(c.group_id,c.user_id))
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_snapshot(p_binding text,p_lease uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH connection AS MATERIALIZED (
    SELECT c.*,u.role,coalesce(s.preferences,
      '{"assigned":true,"commissions":false,"projects":false,"commissionIds":null,"projectIds":null}'::jsonb) AS prefs,
      bandarlog_api.calendar_provider_eligible(c.group_id,c.user_id) AS eligible
    FROM bandarlog_api.calendar_provider_connections c
    JOIN public.users u ON (u.group_id,u.id)=(c.group_id,c.user_id)
    LEFT JOIN bandarlog_api.calendar_subscriptions s ON (s.group_id,s.user_id)=(c.group_id,c.user_id)
    WHERE (c.binding,c.lease_id)=(p_binding,p_lease) AND c.lease_until>statement_timestamp()
  ), desired AS MATERIALIZED (
    SELECT t.id,t.title,to_char(t.due AT TIME ZONE 'Europe/Madrid','YYYY-MM-DD') AS day
    FROM connection a
    CROSS JOIN LATERAL bandarlog_api.calendar_scopes(a.group_id,a.user_id,a.role IN ('admin','coordination')) c
    JOIN public.projects p ON (p.group_id,p.id)=(a.group_id,c.project_id) AND p.archived IS DISTINCT FROM 'true'
    JOIN public.tasks t ON (t.group_id,t.commission_id)=(a.group_id,c.commission_id)
    WHERE a.eligible AND t.deleted_at IS NULL AND t.status<>'done' AND t.due IS NOT NULL AND isfinite(t.due)
      AND (
        (a.prefs->>'assigned')::boolean AND c.own_commission AND EXISTS(
          SELECT FROM public.assignments r WHERE (r.group_id,r.task_id,r.user_id)=(a.group_id,t.id,a.user_id)
        )
        OR (a.prefs->>'commissions')::boolean AND c.own_commission AND
          (a.prefs->'commissionIds'='null'::jsonb OR a.prefs->'commissionIds' ? c.commission_id)
        OR (a.prefs->>'projects')::boolean AND c.own_project AND
          (a.prefs->'projectIds'='null'::jsonb OR a.prefs->'projectIds' ? c.project_id)
      )
    ORDER BY t.id LIMIT 2001
  ), mappings AS MATERIALIZED (
    SELECT m.* FROM connection a JOIN bandarlog_api.calendar_provider_events m
      ON (m.group_id,m.user_id,m.provider)=(a.group_id,a.user_id,a.provider)
    WHERE a.eligible ORDER BY m.task_id LIMIT 2001
  )
  SELECT CASE WHEN NOT c.eligible THEN '{"kind":"revoked"}'::jsonb
    WHEN (SELECT count(*) FROM desired)>2000 OR (SELECT count(*) FROM mappings)>2000
      THEN '{"kind":"unavailable"}'::jsonb
    ELSE jsonb_build_object('kind','ready','revision',c.revision::text,
      'desired',coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'title',d.title,'day',d.day) ORDER BY d.id) FROM desired d),'[]'::jsonb),
      'mappings',coalesce((SELECT jsonb_agg(jsonb_build_object('taskId',m.task_id,'operationId',m.operation_id,
        'remoteId',m.remote_id,'fingerprint',m.fingerprint,'createAttempted',m.create_attempted) ORDER BY m.task_id) FROM mappings m),'[]'::jsonb))
    END FROM connection c
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_write(p_binding text,p_lease uuid,p_revision text,p_change jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  c bandarlog_api.calendar_provider_connections;
  command text := p_change->>'type';
  t text := p_change->>'taskId';
  op uuid;
  phase_name text;
BEGIN
  SELECT * INTO c FROM bandarlog_api.calendar_provider_connections
    WHERE (binding,lease_id)=(p_binding,p_lease) AND lease_until>statement_timestamp()
      AND (p_revision IS NULL OR revision::text=p_revision)
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT bandarlog_api.calendar_provider_eligible(c.group_id,c.user_id)
    AND NOT (command='finish' AND p_change->>'reason'='access_revoked' AND p_change->>'phase'='reauthorize')
    THEN RETURN false;
  END IF;

  IF command='rotateCredential' THEN
    UPDATE bandarlog_api.calendar_provider_connections SET sealed_refresh_token=p_change->>'sealedRefreshToken'
    WHERE binding=c.binding;
  ELSIF command='reserveCalendar' THEN
    UPDATE bandarlog_api.calendar_provider_connections SET phase='creating'
    WHERE binding=c.binding AND phase='queued' AND calendar_id IS NULL;
  ELSIF command='saveCalendar' THEN
    IF nullif(p_change->>'calendarId','') IS NULL OR lower(p_change->>'calendarId')='primary' THEN RETURN false; END IF;
    UPDATE bandarlog_api.calendar_provider_connections SET phase='queued',calendar_id=p_change->>'calendarId'
    WHERE binding=c.binding AND phase='creating' AND calendar_id IS NULL;
  ELSIF command='finish' THEN
    phase_name := p_change->>'phase';
    IF phase_name IS NULL OR phase_name NOT IN ('queued','connected','review','reauthorize') THEN RETURN false; END IF;
    IF phase_name='connected' AND c.calendar_id IS NULL THEN RETURN false; END IF;
    UPDATE bandarlog_api.calendar_provider_connections
      SET phase=phase_name,lease_id=NULL,lease_until=NULL,last_reason=p_change->>'reason',
        next_run_at=CASE WHEN phase_name IN ('review','reauthorize') THEN NULL
          WHEN p_change->>'keepPending'='true' THEN greatest(statement_timestamp(),(p_change->>'nextRunAt')::timestamptz)
          WHEN p_change->>'synchronized'='true' AND p_revision IS NOT NULL THEN NULL
          ELSE coalesce(next_run_at,statement_timestamp()) END,
        last_sync_at=CASE WHEN p_change->>'synchronized'='true' AND p_revision IS NOT NULL THEN statement_timestamp() ELSE last_sync_at END,
        failures=CASE WHEN p_change->>'incrementFailures'='true' THEN least(failures+1,1000)
          WHEN p_change->>'synchronized'='true' THEN 0 ELSE failures END
      WHERE binding=c.binding;
  ELSE
    IF p_revision IS NULL OR t IS NULL OR c.calendar_id IS NULL THEN RETURN false; END IF;
    op := (p_change->>'operationId')::uuid;
    IF op IS NULL THEN RETURN false; END IF;
    IF command='allocateEvent' THEN
      INSERT INTO bandarlog_api.calendar_provider_events(group_id,user_id,provider,task_id,operation_id)
        VALUES(c.group_id,c.user_id,c.provider,t,op) ON CONFLICT DO NOTHING;
    ELSIF command='markEventAttempt' THEN
      UPDATE bandarlog_api.calendar_provider_events SET create_attempted=p_change->>'attempted'='true'
      WHERE (group_id,user_id,provider,task_id,operation_id)=(c.group_id,c.user_id,c.provider,t,op) AND remote_id IS NULL;
    ELSIF command='recordEvent' THEN
      IF nullif(p_change->>'remoteId','') IS NULL OR (p_change->>'fingerprint') IS NULL THEN RETURN false; END IF;
      UPDATE bandarlog_api.calendar_provider_events SET create_attempted=true,remote_id=p_change->>'remoteId',fingerprint=p_change->>'fingerprint'
      WHERE (group_id,user_id,provider,task_id,operation_id)=(c.group_id,c.user_id,c.provider,t,op)
        AND (remote_id IS NULL OR remote_id=p_change->>'remoteId');
    ELSIF command='forgetEvent' THEN
      DELETE FROM bandarlog_api.calendar_provider_events
      WHERE (group_id,user_id,provider,task_id,operation_id)=(c.group_id,c.user_id,c.provider,t,op);
    ELSE RETURN false;
    END IF;
  END IF;
  RETURN FOUND;
END $$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_mark_dirty() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE group_key text;
BEGIN
  IF TG_TABLE_NAME='scout_groups' THEN
    group_key := CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
  ELSE
    group_key := CASE WHEN TG_OP='DELETE' THEN OLD.group_id ELSE NEW.group_id END;
  END IF;
  UPDATE bandarlog_api.calendar_provider_connections
    SET revision=revision+1,next_run_at=coalesce(next_run_at,statement_timestamp())
    WHERE group_id=group_key AND phase IN ('queued','creating','connected');
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_tasks AFTER INSERT OR DELETE OR UPDATE OF title,due,status,deleted_at,commission_id
  ON public.tasks FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_assignments AFTER INSERT OR UPDATE OR DELETE
  ON public.assignments FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_members AFTER INSERT OR UPDATE OR DELETE
  ON public.members FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_project_members AFTER INSERT OR UPDATE OR DELETE
  ON public.project_members FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_projects AFTER INSERT OR DELETE OR UPDATE OF archived
  ON public.projects FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_commissions AFTER INSERT OR DELETE OR UPDATE OF deleted_at,project_id
  ON public.commissions FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_users AFTER UPDATE OF disabled_at,role
  ON public.users FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_groups AFTER UPDATE OF plan
  ON public.scout_groups FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
CREATE TRIGGER calendar_provider_dirty_preferences AFTER INSERT OR DELETE OR UPDATE OF preferences
  ON bandarlog_api.calendar_subscriptions FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_provider_mark_dirty();
--> statement-breakpoint
REVOKE ALL ON bandarlog_api.calendar_provider_events FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.calendar_provider_eligible(text,text),bandarlog_api.calendar_provider_mark_dirty(),
  bandarlog_api.calendar_provider_next(jsonb),bandarlog_api.calendar_provider_claim(jsonb,uuid),
  bandarlog_api.calendar_provider_fence(text,uuid,text),bandarlog_api.calendar_provider_snapshot(text,uuid),
  bandarlog_api.calendar_provider_write(text,uuid,text,jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.calendar_provider_next(jsonb),bandarlog_api.calendar_provider_claim(jsonb,uuid),
  bandarlog_api.calendar_provider_fence(text,uuid,text),bandarlog_api.calendar_provider_snapshot(text,uuid),
  bandarlog_api.calendar_provider_write(text,uuid,text,jsonb) TO bandarlog_delivery,bandarlog_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 64 $$;
