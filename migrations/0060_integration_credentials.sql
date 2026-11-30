CREATE TABLE bandarlog_api.integration_groups (
  group_id text NOT NULL REFERENCES public.scout_groups(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{1,40}$'),
  PRIMARY KEY (group_id, provider)
);
--> statement-breakpoint
CREATE TABLE bandarlog_api.integration_connections (
  group_id text NOT NULL,
  provider text NOT NULL,
  user_id text NOT NULL,
  code_hash text CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  challenge text CHECK (challenge ~ '^[a-f0-9]{64}$'),
  code_expires timestamptz,
  code_allows_analysis boolean NOT NULL DEFAULT false,
  token_hash text CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  token_expires timestamptz,
  token_allows_analysis boolean NOT NULL DEFAULT false,
  PRIMARY KEY (group_id, provider, user_id),
  FOREIGN KEY (group_id, provider) REFERENCES bandarlog_api.integration_groups ON DELETE CASCADE,
  FOREIGN KEY (group_id, user_id) REFERENCES public.users(group_id, id) ON DELETE CASCADE,
  UNIQUE (code_hash),
  UNIQUE (token_hash)
);
--> statement-breakpoint
ALTER TABLE bandarlog_api.integration_groups ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE bandarlog_api.integration_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON bandarlog_api.integration_groups, bandarlog_api.integration_connections FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.integration_session(p_bearer text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT s.user_id
  FROM public.sessions s
  JOIN public.users u ON (u.group_id,u.id)=(s.group_id,s.user_id)
  WHERE p_bearer ~ '^[a-f0-9]{64}$'
    AND s.id=encode(sha256(convert_to(p_bearer,'UTF8')),'hex')
    AND s.group_id=nullif(current_setting('bandarlog.group_id',true),'')
    AND s.expires>statement_timestamp() AND s.absolute_expires_at>statement_timestamp()
    AND u.disabled_at IS NULL
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.integration_issue(
  p_provider text, p_session text, p_code text, p_challenge text, p_analysis boolean
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE g text:=nullif(current_setting('bandarlog.group_id',true),'');
DECLARE u text:=bandarlog_api.integration_session(p_session);
BEGIN
  IF u IS NULL OR p_code IS NULL OR p_challenge IS NULL OR NOT EXISTS (
    SELECT FROM bandarlog_api.integration_groups WHERE group_id=g AND provider=p_provider
  ) THEN RETURN false; END IF;

  INSERT INTO bandarlog_api.integration_connections
    (group_id,provider,user_id,code_hash,challenge,code_expires,code_allows_analysis)
    VALUES(g,p_provider,u,p_code,p_challenge,statement_timestamp()+interval '5 minutes',coalesce(p_analysis,false))
  ON CONFLICT (group_id,provider,user_id) DO UPDATE
    SET code_hash=excluded.code_hash, challenge=excluded.challenge, code_expires=excluded.code_expires, code_allows_analysis=excluded.code_allows_analysis;
  RETURN true;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.integration_exchange(
  p_provider text, p_code text, p_verifier text, p_token text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE allows_analysis boolean;
BEGIN
  IF p_token IS NULL OR p_verifier IS NULL OR p_verifier !~ '^[A-Za-z0-9._~-]{43,128}$'
    THEN RETURN NULL; END IF;
  UPDATE bandarlog_api.integration_connections c
    SET code_hash=NULL, challenge=NULL, code_expires=NULL, code_allows_analysis=false,
      token_allows_analysis=c.code_allows_analysis,
      token_hash=p_token, token_expires=statement_timestamp()+interval '8 hours'
    FROM public.users u
    WHERE c.group_id=nullif(current_setting('bandarlog.group_id',true),'')
      AND c.provider=p_provider AND c.code_hash=p_code AND c.code_expires>statement_timestamp()
      AND c.challenge=encode(sha256(convert_to(p_verifier,'UTF8')),'hex')
      AND (u.group_id,u.id)=(c.group_id,c.user_id) AND u.disabled_at IS NULL
    RETURNING c.token_allows_analysis INTO allows_analysis;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN CASE WHEN allows_analysis THEN 'connection:read document:analyze' ELSE 'connection:read' END;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.integration_actor(p_provider text,p_token text,p_analysis boolean DEFAULT false) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT c.user_id
  FROM bandarlog_api.integration_connections c
  JOIN public.users u ON (u.group_id,u.id)=(c.group_id,c.user_id)
  WHERE c.group_id=nullif(current_setting('bandarlog.group_id',true),'')
    AND c.provider=p_provider AND p_token ~ '^[a-f0-9]{64}$'
    AND c.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')
    AND c.token_expires>statement_timestamp() AND u.disabled_at IS NULL
    AND (NOT p_analysis OR c.token_allows_analysis)
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.integration_revoke(p_provider text,p_session text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM bandarlog_api.integration_connections
  WHERE group_id=nullif(current_setting('bandarlog.group_id',true),'')
    AND provider=p_provider AND user_id=bandarlog_api.integration_session(p_session);
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.integration_session(text),
  bandarlog_api.integration_issue(text,text,text,text,boolean),
  bandarlog_api.integration_exchange(text,text,text,text),
  bandarlog_api.integration_actor(text,text,boolean),
  bandarlog_api.integration_revoke(text,text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.integration_issue(text,text,text,text,boolean),
  bandarlog_api.integration_exchange(text,text,text,text),
  bandarlog_api.integration_actor(text,text,boolean),
  bandarlog_api.integration_revoke(text,text) TO bandarlog_group_app, bandarlog_user_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 60 $$;
