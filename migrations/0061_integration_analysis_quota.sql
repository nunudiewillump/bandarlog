CREATE TABLE bandarlog_api.integration_analysis_limits (
  provider text PRIMARY KEY CHECK (provider ~ '^[a-z][a-z0-9-]{1,40}$'),
  daily_user integer NOT NULL CHECK (daily_user > 0),
  daily_group integer NOT NULL CHECK (daily_group >= daily_user),
  daily_provider integer NOT NULL CHECK (daily_provider >= daily_group),
  concurrent_group integer NOT NULL CHECK (concurrent_group > 0),
  concurrent_provider integer NOT NULL CHECK (concurrent_provider >= concurrent_group),
  max_input_bytes integer NOT NULL CHECK (max_input_bytes BETWEEN 1 AND 262144),
  max_output_tokens integer NOT NULL CHECK (max_output_tokens BETWEEN 1 AND 4500),
  input_microusd_per_million bigint NOT NULL CHECK (input_microusd_per_million BETWEEN 1 AND 1000000000),
  output_microusd_per_million bigint NOT NULL CHECK (output_microusd_per_million BETWEEN 1 AND 1000000000),
  daily_group_microusd bigint NOT NULL CHECK (daily_group_microusd > 0),
  daily_provider_microusd bigint NOT NULL CHECK (daily_provider_microusd >= daily_group_microusd)
);
--> statement-breakpoint
CREATE TABLE bandarlog_api.integration_analysis_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  group_id text NOT NULL,
  user_id text NOT NULL,
  quota_day date NOT NULL,
  lease_until timestamptz NOT NULL,
  reserved_microusd bigint NOT NULL,
  outcome text CHECK (outcome IN ('completed','failed'))
);
--> statement-breakpoint
CREATE INDEX integration_analysis_reservations_day
  ON bandarlog_api.integration_analysis_reservations(provider,quota_day,group_id,user_id);
--> statement-breakpoint
CREATE INDEX integration_analysis_reservations_lease
  ON bandarlog_api.integration_analysis_reservations(provider,lease_until) WHERE outcome IS NULL;
--> statement-breakpoint
ALTER TABLE bandarlog_api.integration_analysis_limits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE bandarlog_api.integration_analysis_reservations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON bandarlog_api.integration_analysis_limits,
  bandarlog_api.integration_analysis_reservations FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.integration_reserve_analysis(
  p_provider text, p_token text, p_input_bytes integer, p_output_tokens integer
) RETURNS TABLE(status text, reservation_id uuid, output_tokens integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  g text:=nullif(current_setting('bandarlog.group_id',true),'');
  u text;
  limits bandarlog_api.integration_analysis_limits;
  ts timestamptz;
  today date;
  cost bigint;
  used record;
  active record;
  reservation uuid;
BEGIN
  IF bandarlog_api.integration_actor(p_provider,p_token,true) IS NULL
    THEN RETURN QUERY SELECT 'unauthorized',NULL::uuid,NULL::integer; RETURN; END IF;

  -- One short critical section per provider, shared by all replicas.
  SELECT * INTO limits FROM bandarlog_api.integration_analysis_limits
    WHERE provider=p_provider FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT 'unavailable',NULL::uuid,NULL::integer; RETURN; END IF;
  ts:=clock_timestamp();
  today:=(ts AT TIME ZONE 'UTC')::date;

  -- Re-check authorization after waiting for the quota lock.
  SELECT c.user_id INTO u
    FROM bandarlog_api.integration_connections c
    JOIN public.users a ON (a.group_id,a.id)=(c.group_id,c.user_id)
    WHERE c.group_id=g AND c.provider=p_provider
      AND c.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')
      AND c.token_expires>ts AND c.token_allows_analysis AND a.disabled_at IS NULL;
  IF u IS NULL THEN RETURN QUERY SELECT 'unauthorized',NULL::uuid,NULL::integer; RETURN; END IF;

  IF p_input_bytes IS NULL OR p_input_bytes NOT BETWEEN 1 AND limits.max_input_bytes
    OR p_output_tokens IS NULL OR p_output_tokens NOT BETWEEN 1 AND 4500
    THEN RETURN QUERY SELECT 'too_large',NULL::uuid,NULL::integer; RETURN; END IF;

  -- Reserve against the byte bound for input tokens and the requested output cap.
  output_tokens:=least(p_output_tokens,limits.max_output_tokens);
  cost:=(p_input_bytes*limits.input_microusd_per_million
    +output_tokens*limits.output_microusd_per_million+999999)/1000000;
  SELECT count(*) AS provider_count, coalesce(sum(reserved_microusd),0) AS provider_cost,
    count(*) FILTER (WHERE group_id=g) AS group_count,
    coalesce(sum(reserved_microusd) FILTER (WHERE group_id=g),0) AS group_cost,
    count(*) FILTER (WHERE group_id=g AND user_id=u) AS user_count
    INTO used FROM bandarlog_api.integration_analysis_reservations
    WHERE provider=p_provider AND quota_day=today;
  SELECT count(*) AS provider_count, count(*) FILTER (WHERE group_id=g) AS group_count,
    count(*) FILTER (WHERE group_id=g AND user_id=u) AS user_count
    INTO active FROM bandarlog_api.integration_analysis_reservations
    WHERE provider=p_provider AND outcome IS NULL AND lease_until>ts;

  IF used.provider_count>=limits.daily_provider OR used.group_count>=limits.daily_group
    OR used.user_count>=limits.daily_user OR used.provider_cost+cost>limits.daily_provider_microusd
    OR used.group_cost+cost>limits.daily_group_microusd
    OR active.provider_count>=limits.concurrent_provider OR active.group_count>=limits.concurrent_group
    OR active.user_count>=1
    THEN RETURN QUERY SELECT 'limited',NULL::uuid,NULL::integer; RETURN; END IF;

  DELETE FROM bandarlog_api.integration_analysis_reservations
    WHERE provider=p_provider AND quota_day<today-30;
  INSERT INTO bandarlog_api.integration_analysis_reservations
    (provider,group_id,user_id,quota_day,lease_until,reserved_microusd)
    VALUES(p_provider,g,u,today,ts+interval '45 seconds',cost)
    RETURNING id INTO reservation;
  RETURN QUERY SELECT 'reserved',reservation,output_tokens;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.integration_finish_analysis(
  p_provider text, p_reservation uuid, p_outcome text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('completed','failed') THEN RETURN false; END IF;
  UPDATE bandarlog_api.integration_analysis_reservations SET outcome=p_outcome
    WHERE id=p_reservation AND provider=p_provider AND outcome IS NULL
      AND group_id=nullif(current_setting('bandarlog.group_id',true),'');
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.integration_reserve_analysis(text,text,integer,integer),
  bandarlog_api.integration_finish_analysis(text,uuid,text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.integration_reserve_analysis(text,text,integer,integer),
  bandarlog_api.integration_finish_analysis(text,uuid,text) TO bandarlog_group_app,bandarlog_user_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 61 $$;
