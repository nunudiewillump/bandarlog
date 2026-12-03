CREATE TABLE bandarlog_api.entry_codes (
  email text PRIMARY KEY,
  id text NOT NULL UNIQUE,
  verifier text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  window_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  requests integer NOT NULL DEFAULT 1,
  attempts integer NOT NULL DEFAULT 0,
  consumed boolean NOT NULL DEFAULT false
);
--> statement-breakpoint
CREATE TABLE bandarlog_api.entry_google_flows (
  id text PRIMARY KEY,
  browser text NOT NULL,
  verifier text NOT NULL,
  nonce text NOT NULL,
  expires timestamptz NOT NULL DEFAULT statement_timestamp()+interval '10 minutes'
);
--> statement-breakpoint
CREATE TABLE bandarlog_api.entry_grants (
  id text PRIMARY KEY,
  email text NOT NULL,
  subject text,
  authoritative boolean NOT NULL,
  expires timestamptz NOT NULL DEFAULT statement_timestamp()+interval '5 minutes'
);
--> statement-breakpoint
REVOKE ALL ON bandarlog_api.entry_codes,bandarlog_api.entry_google_flows,bandarlog_api.entry_grants FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.entry_candidates(p_email text,p_subject text,p_authoritative boolean)
RETURNS TABLE(group_id text,private_id text,name text,user_id text,linked boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT g.id,g.private_id,g.name,u.id,
    EXISTS(SELECT FROM public.google_identities i
      WHERE (i.group_id,i.user_id)=(u.group_id,u.id) AND i.subject=p_subject)
  FROM public.users u JOIN public.scout_groups g ON g.id=u.group_id
  WHERE u.disabled_at IS NULL AND g.plan<>'audit-archived' AND g.private_id ~ '^[a-f0-9]{32}$'
    AND (p_subject IS NULL AND u.email=p_email
      OR p_subject IS NOT NULL AND (
        EXISTS(SELECT FROM public.google_identities i
          WHERE (i.group_id,i.user_id)=(u.group_id,u.id) AND i.subject=p_subject)
        OR p_authoritative AND u.email=p_email
          AND NOT EXISTS(SELECT FROM public.google_identities i WHERE i.group_id=u.group_id
            AND (i.subject=p_subject OR i.user_id=u.id))))
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.group_entry(p_action text,p_body text,p_deadline bigint,p_proof text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE b jsonb;
DECLARE k text;
DECLARE c bandarlog_api.entry_codes;
DECLARE o bandarlog_api.entry_google_flows;
DECLARE a bandarlog_api.entry_grants;
DECLARE chosen record;
DECLARE wait integer;
DECLARE stamp timestamptz := statement_timestamp();
BEGIN
  SELECT secret INTO k FROM bandarlog_api.context_key WHERE id;
  IF (session_user<>'bandarlog_identity' AND session_user<>current_user)
    OR length(p_body)>128000 OR p_deadline<extract(epoch FROM stamp)*1000
    OR p_deadline>extract(epoch FROM stamp)*1000+60000
    OR k IS NULL OR p_proof IS DISTINCT FROM bandarlog_api.context_hmac(
      'group-entry-v1'||E'\n'||p_action||E'\n'||p_deadline::text||E'\n'||p_body,k)
  THEN RAISE EXCEPTION 'invalid entry authority' USING ERRCODE='42501'; END IF;
  b:=p_body::jsonb;
  IF p_action='code.request' THEN
    DELETE FROM bandarlog_api.entry_codes WHERE requested_at<stamp-interval '1 day';
    INSERT INTO bandarlog_api.entry_codes(email,id,verifier,requested_at,window_at,requests)
      VALUES(b->>'email',b->>'id',b->>'verifier',stamp,stamp,0) ON CONFLICT(email) DO NOTHING;
    SELECT * INTO c FROM bandarlog_api.entry_codes WHERE email=b->>'email' FOR UPDATE;
    wait:=ceil(extract(epoch FROM c.requested_at+interval '60 seconds'-stamp));
    IF c.requests>0 AND (wait>0 OR (c.window_at>stamp-interval '15 minutes' AND c.requests>=5)) THEN
      RETURN jsonb_build_object('retryAfter',greatest(1,wait,CASE WHEN c.requests>=5
        THEN ceil(extract(epoch FROM c.window_at+interval '15 minutes'-stamp))::integer ELSE 0 END));
    END IF;
    UPDATE bandarlog_api.entry_codes SET id=b->>'id',verifier=b->>'verifier',requested_at=stamp,
      window_at=CASE WHEN c.window_at<=stamp-interval '15 minutes' THEN stamp ELSE c.window_at END,
      requests=CASE WHEN c.window_at<=stamp-interval '15 minutes' THEN 1 ELSE c.requests+1 END,
      attempts=0,consumed=false WHERE email=c.email;
    IF EXISTS(SELECT FROM bandarlog_api.entry_candidates(c.email,NULL,false)) THEN
      PERFORM bandarlog_api.queue_registration_mail(b->'mail',c.email,'group-entry-code-'||(b->>'id'));
    END IF;
    RETURN jsonb_build_object('ok',true);
  ELSIF p_action='code.verify' THEN
    SELECT * INTO c FROM bandarlog_api.entry_codes WHERE id=b->>'id' AND NOT consumed
      AND requested_at>stamp-interval '10 minutes' FOR UPDATE;
    IF NOT FOUND OR c.attempts>=5 THEN RETURN NULL; END IF;
    UPDATE bandarlog_api.entry_codes SET attempts=attempts+1,
      consumed=(c.verifier=b->>'verifier') WHERE email=c.email;
    IF c.verifier IS DISTINCT FROM b->>'verifier' THEN RETURN NULL; END IF;
    a.email:=c.email; a.authoritative:=false;
  ELSIF p_action='google.start' THEN
    DELETE FROM bandarlog_api.entry_google_flows WHERE expires<=stamp;
    INSERT INTO bandarlog_api.entry_google_flows(id,browser,verifier,nonce)
      VALUES(b->>'id',b->>'browser',b->>'verifier',b->>'nonce');
    RETURN jsonb_build_object('ok',true);
  ELSIF p_action='google.consume' THEN
    DELETE FROM bandarlog_api.entry_google_flows WHERE id=b->>'id' AND browser=b->>'browser'
      AND expires>stamp RETURNING * INTO o;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('verifier',o.verifier,'nonce',o.nonce);
  ELSIF p_action='google.verify' THEN
    a.email:=b->>'email'; a.subject:=b->>'subject'; a.authoritative:=(b->>'authoritative')::boolean;
  ELSIF p_action IN ('groups','choose') THEN
    SELECT * INTO a FROM bandarlog_api.entry_grants WHERE id=b->>'grant' AND expires>stamp FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_action='choose' THEN
      SELECT * INTO chosen FROM bandarlog_api.entry_candidates(a.email,a.subject,a.authoritative)
        WHERE private_id=b->>'group';
      IF NOT FOUND THEN RETURN NULL; END IF;
      DELETE FROM bandarlog_api.entry_grants WHERE id=a.id;
      RETURN to_jsonb(chosen)||jsonb_build_object('subject',a.subject,'email',a.email);
    END IF;
  ELSE RAISE EXCEPTION 'unknown entry operation' USING ERRCODE='22023';
  END IF;
  IF p_action IN ('code.verify','google.verify') THEN
    IF NOT EXISTS(SELECT FROM bandarlog_api.entry_candidates(a.email,a.subject,a.authoritative)) THEN
      RETURN '[]'::jsonb;
    END IF;
    DELETE FROM bandarlog_api.entry_grants WHERE expires<=stamp;
    INSERT INTO bandarlog_api.entry_grants(id,email,subject,authoritative)
      VALUES(b->>'grant',a.email,a.subject,a.authoritative);
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',private_id,'name',name)
    ORDER BY name,private_id),'[]'::jsonb) FROM bandarlog_api.entry_candidates(a.email,a.subject,a.authoritative));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.entry_candidates(text,text,boolean),bandarlog_api.group_entry(text,text,bigint,text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.group_entry(text,text,bigint,text) TO bandarlog_identity,bandarlog_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 59 $$;
