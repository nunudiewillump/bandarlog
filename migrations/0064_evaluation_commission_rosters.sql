CREATE OR REPLACE FUNCTION bandarlog_api.group_evaluation_annex(p_id text,p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE scoped_group text := bandarlog_api.current_group();
BEGIN
  IF current_setting('role',true)='bandarlog_group_app' THEN
    IF NOT EXISTS (SELECT FROM public.users WHERE (group_id,id)=(scoped_group,p_actor)
      AND role='admin' AND disabled_at IS NULL) THEN
      RAISE EXCEPTION 'Annex requires group administration' USING ERRCODE='42501';
    END IF;
  ELSE
    IF NOT coalesce(bandarlog_api.actor_manages(true),false) OR p_actor IS DISTINCT FROM bandarlog_api.actor_id() THEN
      RAISE EXCEPTION 'Annex requires group administration' USING ERRCODE='42501';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT FROM public.group_evaluations
    WHERE (group_id,id)=(scoped_group,p_id) AND response_mode<>'anonymous'
      AND due_at<=statement_timestamp())
  THEN RETURN NULL; END IF;
  INSERT INTO bandarlog_api.evaluation_annex_audit(group_id,evaluation_id,actor_id)
  VALUES (scoped_group,p_id,p_actor);
  RETURN (SELECT coalesce(jsonb_agg((jsonb_strip_nulls(to_jsonb(items)) - 'user_id') ORDER BY items.name,items.user_id),'[]'::jsonb)
    FROM (SELECT coalesce(a.snapshot_name,u.name) AS name,CASE WHEN a.submitted_at IS NULL THEN '{}'::jsonb ELSE a.answers END AS answers,a.section_ids AS "sectionIds", CASE WHEN a.submitted_at IS NULL THEN false END AS submitted, u.id AS user_id FROM public.group_evaluation_assignments a
      JOIN public.users u ON (u.group_id,u.id)=(a.group_id,a.user_id)
      WHERE (a.group_id,a.evaluation_id)=(scoped_group,p_id) AND (a.submitted_at IS NOT NULL OR EXISTS (SELECT FROM public.group_evaluations e
        WHERE (e.group_id,e.id)=(a.group_id,a.evaluation_id) AND e.layout IS NOT NULL))
      ORDER BY coalesce(a.snapshot_name,u.name),u.id) items);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 64 $$;
