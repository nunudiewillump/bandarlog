CREATE TABLE bandarlog_api.calendar_subscriptions (
  group_id text NOT NULL,
  user_id text NOT NULL,
  version integer NOT NULL,
  link_version integer NOT NULL,
  token_hash text UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  preferences jsonb NOT NULL,
  last_read_at timestamptz,
  PRIMARY KEY (group_id,user_id),
  FOREIGN KEY (group_id,user_id) REFERENCES public.users(group_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE bandarlog_api.calendar_totals (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  requests bigint NOT NULL DEFAULT 0,
  errors bigint NOT NULL DEFAULT 0,
  not_modified bigint NOT NULL DEFAULT 0,
  generated bigint NOT NULL DEFAULT 0,
  generation_ms bigint NOT NULL DEFAULT 0,
  bytes bigint NOT NULL DEFAULT 0,
  revoked bigint NOT NULL DEFAULT 0,
  rotated bigint NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO bandarlog_api.calendar_totals DEFAULT VALUES;
--> statement-breakpoint
CREATE INDEX calendar_open_tasks ON public.tasks(group_id,commission_id,due,id)
  WHERE deleted_at IS NULL AND status <> 'done' AND due IS NOT NULL;
--> statement-breakpoint
-- "Mis proyectos" includes direct project membership and membership in a live commission.
-- Project membership alone never grants access to the tasks of another commission.
CREATE FUNCTION bandarlog_api.calendar_scopes(p_group text,p_user text,p_manager boolean)
RETURNS TABLE(commission_id text, commission_name text, project_id text, project_name text,
  own_commission boolean, own_project boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT c.id,c.name,p.id,p.name,m.id IS NOT NULL,
    pm.id IS NOT NULL OR bool_or(m.id IS NOT NULL) OVER (PARTITION BY p.id)
  FROM public.commissions c
  JOIN public.projects p ON (p.group_id,p.id)=(c.group_id,c.project_id)
  LEFT JOIN public.members m ON (m.group_id,m.commission_id,m.user_id)=(c.group_id,c.id,p_user)
  LEFT JOIN public.project_members pm ON (pm.group_id,pm.project_id,pm.user_id)=(p.group_id,p.id,p_user)
  -- Same read visibility as actor_commission and /api/data.
  WHERE c.group_id=p_group AND c.deleted_at IS NULL AND (p_manager OR m.id IS NOT NULL)
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_settings(
  p_action text,p_version integer,p_hash text,p_preferences jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  a jsonb := bandarlog_api.actor();
  g text := a->>'group';
  u text := a->>'id';
  scopes jsonb;
  s bandarlog_api.calendar_subscriptions;
BEGIN
  IF NOT EXISTS(SELECT FROM public.scout_groups WHERE id=g AND plan<>'audit-archived') THEN
    RETURN NULL;
  END IF;

  IF p_action='read' THEN
    SELECT * INTO s FROM bandarlog_api.calendar_subscriptions WHERE group_id=g AND user_id=u;
  ELSE
    -- Serialize initial activation, preference changes, and revocation. A stale
    -- profile must not replace another device's freshly issued private link.
    PERFORM pg_advisory_xact_lock(hashtextextended('calendar-settings:'||g||':'||u,0));
    PERFORM FROM public.users WHERE group_id=g AND id=u AND disabled_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO s FROM bandarlog_api.calendar_subscriptions WHERE group_id=g AND user_id=u;
    IF coalesce(s.version,0) IS DISTINCT FROM p_version THEN RETURN NULL; END IF;

    IF p_action IN ('enable','save') THEN
      IF jsonb_typeof(p_preferences->'assigned') IS DISTINCT FROM 'boolean'
        OR jsonb_typeof(p_preferences->'commissions') IS DISTINCT FROM 'boolean'
        OR jsonb_typeof(p_preferences->'projects') IS DISTINCT FROM 'boolean'
        OR (p_preferences->'commissionIds'<>'null'::jsonb AND jsonb_typeof(p_preferences->'commissionIds') IS DISTINCT FROM 'array')
        OR (p_preferences->'projectIds'<>'null'::jsonb AND jsonb_typeof(p_preferences->'projectIds') IS DISTINCT FROM 'array')
        OR NOT (p_preferences ?& ARRAY['commissionIds','projectIds']) THEN
        RAISE EXCEPTION 'invalid calendar preferences' USING ERRCODE='22023';
      END IF;
      -- Drop IDs outside current scopes. An explicitly empty array still selects none.
      SELECT p_preferences || jsonb_build_object(
        'commissionIds',CASE WHEN p_preferences->'commissionIds'<>'null'::jsonb THEN
          coalesce(jsonb_agg(DISTINCT commission_id) FILTER (
            WHERE own_commission AND p_preferences->'commissionIds' ? commission_id),'[]'::jsonb) END,
        'projectIds',CASE WHEN p_preferences->'projectIds'<>'null'::jsonb THEN
          coalesce(jsonb_agg(DISTINCT project_id) FILTER (
            WHERE own_project AND p_preferences->'projectIds' ? project_id),'[]'::jsonb) END
        ) INTO p_preferences
      FROM bandarlog_api.calendar_scopes(g,u,a->>'role' IN ('admin','coordination'));
    END IF;

    IF p_action='enable' AND s.token_hash IS NULL AND p_hash IS NOT NULL THEN
      INSERT INTO bandarlog_api.calendar_subscriptions(group_id,user_id,version,link_version,token_hash,preferences)
      VALUES(g,u,1,1,p_hash,p_preferences)
      ON CONFLICT(group_id,user_id) DO UPDATE SET
        version=calendar_subscriptions.version+1,link_version=calendar_subscriptions.link_version+1,
        token_hash=excluded.token_hash,
        preferences=excluded.preferences,last_read_at=NULL
      RETURNING * INTO s;
    ELSIF p_action='save' AND s.token_hash IS NOT NULL THEN
      UPDATE bandarlog_api.calendar_subscriptions SET version=version+1,preferences=p_preferences
        WHERE group_id=g AND user_id=u RETURNING * INTO s;
    ELSIF (p_action='rotate' AND p_hash IS NOT NULL OR p_action='disable') AND s.token_hash IS NOT NULL THEN
      UPDATE bandarlog_api.calendar_subscriptions SET version=version+1,link_version=link_version+1,
        token_hash=CASE WHEN p_action='rotate' THEN p_hash END,last_read_at=NULL
        WHERE group_id=g AND user_id=u RETURNING * INTO s;
      UPDATE bandarlog_api.calendar_totals SET
        revoked=revoked+(p_action='disable')::integer,
        rotated=rotated+(p_action='rotate')::integer WHERE id;
    ELSE
      RETURN NULL;
    END IF;
  END IF;

  WITH allowed AS MATERIALIZED (
    SELECT * FROM bandarlog_api.calendar_scopes(g,u,a->>'role' IN ('admin','coordination'))
  )
  SELECT jsonb_build_object(
    'commissions',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',commission_id,'name',commission_name,'project',project_name)
        ORDER BY project_name,commission_name,commission_id) FROM allowed WHERE own_commission),'[]'::jsonb),
    'projects',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',project_id,'name',project_name) ORDER BY project_name,project_id)
      FROM (SELECT DISTINCT project_id,project_name FROM allowed WHERE own_project) projects),'[]'::jsonb)
  ) INTO scopes;
  RETURN jsonb_build_object(
    'version',coalesce(s.version,0),'linkVersion',coalesce(s.link_version,0),'enabled',s.token_hash IS NOT NULL,
    'lastReadAt',s.last_read_at,'preferences',coalesce(s.preferences,
      '{"assigned":true,"commissions":false,"projects":false,"commissionIds":null,"projectIds":null}'::jsonb),
    'options',scopes);
END $$;
--> statement-breakpoint
-- The trusted HTTP boundary hashes the credential before issuing any SQL.
CREATE FUNCTION bandarlog_api.calendar_feed(p_hash text,p_observe boolean) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH subscription AS MATERIALIZED (
    SELECT s.*,u.role,g.private_id,g.name
    FROM bandarlog_api.calendar_subscriptions s
    JOIN public.users u ON (u.group_id,u.id)=(s.group_id,s.user_id) AND u.disabled_at IS NULL
    JOIN public.scout_groups g ON g.id=s.group_id AND g.plan<>'audit-archived'
    WHERE p_hash ~ '^[0-9a-f]{64}$' AND s.token_hash=p_hash
  ), observed AS (
    UPDATE bandarlog_api.calendar_subscriptions s SET last_read_at=statement_timestamp()
    FROM subscription a WHERE p_observe AND (s.group_id,s.user_id)=(a.group_id,a.user_id)
      AND s.token_hash=a.token_hash
      AND (s.last_read_at IS NULL OR s.last_read_at<=statement_timestamp()-interval '1 hour')
  ), included AS (
    SELECT t.id,t.title,t.description,t.status,t.updated_at,
      to_char(t.due AT TIME ZONE 'Europe/Madrid','YYYY-MM-DD') AS day,
      c.commission_name,c.project_name,t.group_id,t.commission_id
    FROM subscription a
    CROSS JOIN LATERAL bandarlog_api.calendar_scopes(a.group_id,a.user_id,a.role IN ('admin','coordination')) c
    JOIN public.tasks t ON (t.group_id,t.commission_id)=(a.group_id,c.commission_id)
    WHERE t.deleted_at IS NULL AND t.status<>'done' AND t.due IS NOT NULL AND isfinite(t.due)
      AND (
        (a.preferences->>'assigned')::boolean AND c.own_commission AND EXISTS(
          SELECT FROM public.assignments r WHERE (r.group_id,r.task_id,r.user_id)=(a.group_id,t.id,a.user_id)
        )
        OR (a.preferences->>'commissions')::boolean AND c.own_commission AND (
          a.preferences->'commissionIds'='null'::jsonb OR a.preferences->'commissionIds' ? c.commission_id
        )
        OR (a.preferences->>'projects')::boolean AND c.own_project AND (
          a.preferences->'projectIds'='null'::jsonb OR a.preferences->'projectIds' ? c.project_id
        )
      )
  ), responsible AS (
    SELECT t.id,string_agg(u.name,', ' ORDER BY u.id) AS names
    FROM included t
    JOIN public.assignments r ON (r.group_id,r.task_id)=(t.group_id,t.id)
    JOIN public.members m ON (m.group_id,m.commission_id,m.user_id)=(t.group_id,t.commission_id,r.user_id)
    JOIN public.users u ON (u.group_id,u.id)=(m.group_id,m.user_id) AND u.disabled_at IS NULL
    GROUP BY t.id
  )
  SELECT jsonb_build_object('name',a.name,'privateId',a.private_id,'events',coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id',t.id,'title',t.title,'description',t.description,'status',t.status,
      'modified',t.updated_at,'day',t.day,'commission',t.commission_name,'project',t.project_name,
      'responsible',r.names
    ) ORDER BY t.day,t.id) FROM included t LEFT JOIN responsible r ON r.id=t.id
  ),'[]'::jsonb)) FROM subscription a
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_user_disabled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.disabled_at IS NOT NULL AND OLD.disabled_at IS NULL THEN
    UPDATE bandarlog_api.calendar_subscriptions SET token_hash=NULL,version=version+1,link_version=link_version+1,last_read_at=NULL
      WHERE group_id=NEW.group_id AND user_id=NEW.id AND token_hash IS NOT NULL;
    IF FOUND THEN UPDATE bandarlog_api.calendar_totals SET revoked=revoked+1 WHERE id; END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER calendar_user_disabled AFTER UPDATE OF disabled_at ON public.users
FOR EACH ROW EXECUTE FUNCTION bandarlog_api.calendar_user_disabled();
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_record(
  p_requests integer,p_errors integer,p_not_modified integer,p_generated integer,p_ms bigint,p_bytes bigint
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  UPDATE bandarlog_api.calendar_totals SET requests=requests+p_requests,errors=errors+p_errors,
    not_modified=not_modified+p_not_modified,generated=generated+p_generated,
    generation_ms=generation_ms+p_ms,bytes=bytes+p_bytes
  WHERE id AND least(p_requests,p_errors,p_not_modified,p_generated,p_ms,p_bytes)>=0
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_metrics(p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM bandarlog_api.platform_admin_actor(p_token);
  RETURN (
    WITH active AS (
      SELECT s.group_id,s.last_read_at FROM bandarlog_api.calendar_subscriptions s
      JOIN public.users u ON (u.group_id,u.id)=(s.group_id,s.user_id) AND u.disabled_at IS NULL
      JOIN public.scout_groups g ON g.id=s.group_id AND g.plan<>'audit-archived'
      WHERE s.token_hash IS NOT NULL
    )
    SELECT jsonb_build_object(
      'enabled',count(*),'groups',count(DISTINCT group_id),
      'consulted',count(last_read_at),
      'active7',count(*) FILTER(WHERE last_read_at>=statement_timestamp()-interval '7 days'),
      'active30',count(*) FILTER(WHERE last_read_at>=statement_timestamp()-interval '30 days')
    ) || (SELECT to_jsonb(t)-'id' FROM bandarlog_api.calendar_totals t WHERE id)
    FROM active
  );
END $$;
--> statement-breakpoint
REVOKE ALL ON bandarlog_api.calendar_subscriptions,bandarlog_api.calendar_totals FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.calendar_scopes(text,text,boolean),
  bandarlog_api.calendar_settings(text,integer,text,jsonb),bandarlog_api.calendar_feed(text,boolean),
  bandarlog_api.calendar_user_disabled(),bandarlog_api.calendar_record(integer,integer,integer,integer,bigint,bigint),
  bandarlog_api.calendar_metrics(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.calendar_settings(text,integer,text,jsonb)
  TO bandarlog_user_app,bandarlog_group_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.calendar_feed(text,boolean),
  bandarlog_api.calendar_record(integer,integer,integer,integer,bigint,bigint)
  TO bandarlog_http,bandarlog_runtime;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.calendar_metrics(text) TO bandarlog_identity,bandarlog_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 60 $$;
