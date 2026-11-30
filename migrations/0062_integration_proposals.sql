CREATE TABLE bandarlog_api.integration_proposals (
  id uuid PRIMARY KEY,
  analysis_id uuid NOT NULL REFERENCES bandarlog_api.integration_analysis_reservations(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX integration_proposals_analysis ON bandarlog_api.integration_proposals(analysis_id);
--> statement-breakpoint
CREATE INDEX integration_proposals_expiration ON bandarlog_api.integration_proposals(expires_at);
--> statement-breakpoint
ALTER TABLE bandarlog_api.integration_proposals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON bandarlog_api.integration_proposals FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.integration_publish_proposals(
  p_provider text, p_token text, p_analysis uuid, p_proposals uuid[]
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  g text:=nullif(current_setting('bandarlog.group_id',true),'');
  u text:=bandarlog_api.integration_actor(p_provider,p_token,true);
  ts timestamptz:=statement_timestamp();
BEGIN
  IF u IS NULL OR p_proposals IS NULL OR cardinality(p_proposals)>20 THEN RETURN false; END IF;

  UPDATE bandarlog_api.integration_analysis_reservations
    SET outcome='completed'
    WHERE id=p_analysis AND provider=p_provider AND group_id=g AND user_id=u
      AND outcome IS NULL AND lease_until>ts;
  IF NOT FOUND THEN RETURN false; END IF;

  DELETE FROM bandarlog_api.integration_proposals
    WHERE id IN (
      SELECT id FROM bandarlog_api.integration_proposals WHERE expires_at<=ts
        ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    );
  INSERT INTO bandarlog_api.integration_proposals (id,analysis_id,expires_at)
  SELECT p.id,p_analysis,ts+interval '24 hours' FROM unnest(p_proposals) AS p(id);
  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.integration_publish_proposals(text,text,uuid,uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.integration_publish_proposals(text,text,uuid,uuid[])
  TO bandarlog_group_app,bandarlog_user_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 62 $$;
