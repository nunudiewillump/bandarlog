ALTER TABLE public.group_evaluations ADD COLUMN recovery_members text[];
--> statement-breakpoint
ALTER TABLE public.project_lifecycle_events ADD COLUMN recovered_evaluation_id text
  CHECK (recovered_evaluation_id IS NULL OR kind='closed'),
  ADD FOREIGN KEY (group_id,recovered_evaluation_id) REFERENCES public.group_evaluations(group_id,id);
--> statement-breakpoint
GRANT INSERT (recovered_evaluation_id) ON public.project_lifecycle_events TO bandarlog_user_app, bandarlog_group_app;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.evaluation_recovery_roster(p_project text,p_evaluation text)
RETURNS TABLE(user_id text, scoped boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT a.user_id,a.section_ids IS NOT NULL
  FROM public.group_evaluations e JOIN public.group_evaluation_assignments a
    ON (a.group_id,a.evaluation_id)=(e.group_id,e.id)
  WHERE (e.group_id,e.project_id,e.id)=(bandarlog_api.current_group(),p_project,p_evaluation)
    AND e.closure_event_no IS NOT NULL
    AND (CASE WHEN current_setting('role',true)='bandarlog_group_app' THEN true ELSE coalesce(bandarlog_api.actor_manages(),false) END)
  ORDER BY a.user_id
$$;
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.apply_evaluation_recovery(
  p_project text,p_evaluation text,p_event bigint,p_expected timestamptz,p_due timestamptz,
  p_layout jsonb,p_actor text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE g text := bandarlog_api.current_group();
BEGIN
  IF g IS NULL OR (CASE WHEN current_setting('role',true)='bandarlog_group_app' THEN false ELSE NOT coalesce(bandarlog_api.actor_manages(),false) END)
    THEN RETURN false; END IF;
  IF NOT EXISTS (
    SELECT FROM public.project_lifecycle_events e
    WHERE (e.group_id,e.project_id,e.event_no,e.recovered_evaluation_id)=(g,p_project,p_event,p_evaluation)
      AND e.kind='closed'
      AND e.event_no=(SELECT max(x.event_no) FROM public.project_lifecycle_events x WHERE (x.group_id,x.project_id)=(g,p_project))
  ) OR p_due<=clock_timestamp() OR (p_expected>clock_timestamp() AND p_due<>p_expected)
    THEN RETURN false; END IF;
  UPDATE public.group_evaluations
  SET due_at=p_due,layout=p_layout
  WHERE (group_id,project_id,id,due_at)=(g,p_project,p_evaluation,p_expected)
    AND closure_event_no IS NOT NULL
    AND (layout IS NOT DISTINCT FROM p_layout OR (
      layout IS NOT NULL AND p_layout->>'projectName'=layout->>'projectName'
      AND jsonb_typeof(p_layout->'instances')='array'
      AND (SELECT jsonb_agg(p_layout->'instances'->i ORDER BY i)
        FROM generate_series(0,jsonb_array_length(layout->'instances')-1) i)=layout->'instances'
    ));
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_due<>p_expected THEN
    INSERT INTO bandarlog_api.evaluation_deadline_history(group_id,evaluation_id,actor_id,previous_due_at,due_at,reason)
    VALUES(g,p_evaluation,CASE WHEN current_setting('role',true)='bandarlog_group_app' THEN p_actor ELSE bandarlog_api.actor_id() END,
      p_expected,p_due,'Recuperación al cerrar el proyecto');
  END IF;
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.evaluation_recovery_roster(text,text),
  bandarlog_api.apply_evaluation_recovery(text,text,bigint,timestamptz,timestamptz,jsonb,text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.evaluation_recovery_roster(text,text),
  bandarlog_api.apply_evaluation_recovery(text,text,bigint,timestamptz,timestamptz,jsonb,text)
  TO bandarlog_user_app,bandarlog_group_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 66 $$;
