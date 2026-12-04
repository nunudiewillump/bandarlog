CREATE TABLE bandarlog_api.calendar_provider_states (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  group_id text NOT NULL,
  user_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('google','outlook')),
  session_id text NOT NULL,
  sealed_verifier text NOT NULL CHECK (length(sealed_verifier) BETWEEN 1 AND 1024),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  UNIQUE(group_id,user_id,provider),
  FOREIGN KEY (group_id,user_id) REFERENCES public.users(group_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX calendar_provider_state_expiry ON bandarlog_api.calendar_provider_states(expires_at);
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.current_calendar_provider_session(p_session text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  a jsonb := bandarlog_api.actor();
BEGIN
  IF p_session !~ '^[a-f0-9]{64}$' OR NOT EXISTS(
    SELECT FROM public.sessions s
    JOIN public.users u ON (u.group_id,u.id)=(s.group_id,s.user_id)
    JOIN public.scout_groups g ON g.id=u.group_id
    WHERE (s.group_id,s.user_id,s.id)=(a->>'group',a->>'id',p_session)
      AND s.expires>now() AND s.absolute_expires_at>now() AND u.disabled_at IS NULL
      AND g.plan<>'audit-archived'
  ) THEN RETURN NULL; END IF;
  RETURN a;
END $$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_start(
  p_provider text,p_session text,p_hash text,p_verifier text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  a jsonb := bandarlog_api.current_calendar_provider_session(p_session);
BEGIN
  IF a IS NULL OR p_provider IS NULL OR p_provider NOT IN ('google','outlook') THEN RETURN false; END IF;
  INSERT INTO bandarlog_api.calendar_provider_states (
    state_hash,group_id,user_id,provider,session_id,sealed_verifier,expires_at
  ) VALUES (
    p_hash,a->>'group',a->>'id',p_provider,p_session,p_verifier,now()+interval '10 minutes'
  ) ON CONFLICT(group_id,user_id,provider) DO UPDATE SET
    state_hash=excluded.state_hash,session_id=excluded.session_id,
    sealed_verifier=excluded.sealed_verifier,expires_at=excluded.expires_at,claimed_at=NULL;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_consume(
  p_provider text,p_session text,p_hash text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  a jsonb := bandarlog_api.current_calendar_provider_session(p_session);
  verifier text;
BEGIN
  IF a IS NULL THEN RETURN NULL; END IF;
  UPDATE bandarlog_api.calendar_provider_states SET claimed_at=now()
    WHERE (group_id,user_id,provider,session_id,state_hash)=(a->>'group',a->>'id',p_provider,p_session,p_hash)
      AND expires_at>now() AND claimed_at IS NULL
    RETURNING sealed_verifier INTO verifier;
  RETURN verifier;
END $$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_group(p_provider text,p_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('id',g.id,'privateId',g.private_id,'name',g.name,
    'colorPrimary',g.color_primary,'colorSecondary',g.color_secondary,'plan',g.plan)
  FROM bandarlog_api.calendar_provider_states s
  JOIN public.scout_groups g ON g.id=s.group_id AND g.plan<>'audit-archived'
  WHERE s.provider=p_provider AND s.state_hash=p_hash AND s.expires_at>now() AND s.claimed_at IS NULL
$$;
--> statement-breakpoint
REVOKE ALL ON bandarlog_api.calendar_provider_states FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.current_calendar_provider_session(text),
  bandarlog_api.calendar_provider_start(text,text,text,text),
  bandarlog_api.calendar_provider_consume(text,text,text),
  bandarlog_api.calendar_provider_group(text,text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.calendar_provider_start(text,text,text,text),
  bandarlog_api.calendar_provider_consume(text,text,text)
  TO bandarlog_user_app,bandarlog_group_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.calendar_provider_group(text,text) TO bandarlog_http,bandarlog_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 63 $$;
--> statement-breakpoint
CREATE TABLE bandarlog_api.calendar_provider_connections (
  group_id text NOT NULL,
  user_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('google','outlook')),
  binding text NOT NULL UNIQUE CHECK (binding ~ '^[0-9a-f]{64}$'),
  sealed_refresh_token text NOT NULL CHECK (length(sealed_refresh_token) BETWEEN 1 AND 33000),
  calendar_id text CHECK (length(calendar_id) BETWEEN 1 AND 1024 AND lower(calendar_id)<>'primary'),
  phase text NOT NULL DEFAULT 'queued' CHECK (phase IN ('queued','creating','connected','review','reauthorize')),
  pending_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id,user_id,provider),
  FOREIGN KEY (group_id,user_id) REFERENCES public.users(group_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_connect(
  p_provider text,p_session text,p_hash text,p_refresh text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  a jsonb := bandarlog_api.current_calendar_provider_session(p_session);
BEGIN
  IF a IS NULL OR p_provider IS NULL OR p_provider NOT IN ('google','outlook') THEN RETURN false; END IF;
  DELETE FROM bandarlog_api.calendar_provider_states
    WHERE (group_id,user_id,provider,session_id,state_hash)=(a->>'group',a->>'id',p_provider,p_session,p_hash)
      AND expires_at>now() AND claimed_at IS NOT NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO bandarlog_api.calendar_provider_connections (
    group_id,user_id,provider,binding,sealed_refresh_token
  ) VALUES (
    a->>'group',a->>'id',p_provider,p_hash,p_refresh
  ) ON CONFLICT(group_id,user_id,provider) DO NOTHING;
  RETURN FOUND;
END $$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_connections_for_actor(p_session text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  a jsonb := bandarlog_api.current_calendar_provider_session(p_session);
BEGIN
  RETURN coalesce((
    SELECT jsonb_object_agg(c.provider,c.phase)
    FROM bandarlog_api.calendar_provider_connections c
    WHERE (c.group_id,c.user_id)=(a->>'group',a->>'id')
  ),'{}'::jsonb);
END $$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.calendar_provider_disconnect(p_provider text,p_session text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  a jsonb := bandarlog_api.current_calendar_provider_session(p_session);
BEGIN
  IF a IS NULL THEN RETURN false; END IF;
  -- Invalidate any outstanding callback for this actor before deleting credentials.
  DELETE FROM bandarlog_api.calendar_provider_states
    WHERE (group_id,user_id,provider)=(a->>'group',a->>'id',p_provider);
  DELETE FROM bandarlog_api.calendar_provider_connections
    WHERE (group_id,user_id,provider)=(a->>'group',a->>'id',p_provider);
  RETURN FOUND;
END $$;
--> statement-breakpoint
REVOKE ALL ON bandarlog_api.calendar_provider_connections FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.calendar_provider_connect(text,text,text,text),
  bandarlog_api.calendar_provider_connections_for_actor(text),
  bandarlog_api.calendar_provider_disconnect(text,text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.calendar_provider_connect(text,text,text,text),
  bandarlog_api.calendar_provider_connections_for_actor(text),
  bandarlog_api.calendar_provider_disconnect(text,text)
  TO bandarlog_user_app,bandarlog_group_app;
