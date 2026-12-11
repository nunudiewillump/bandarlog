ALTER POLICY assignment_update ON public.group_evaluation_assignments USING (
  group_id=(SELECT bandarlog_api.current_group()) AND user_id=(SELECT bandarlog_api.actor_id())
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.check_group_evaluation_response() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE evaluation public.group_evaluations%ROWTYPE;
BEGIN
  SELECT * INTO evaluation FROM public.group_evaluations e
  WHERE (e.group_id,e.id)=(OLD.group_id,OLD.evaluation_id);
  IF NOT FOUND OR NEW.revision <> OLD.revision + 1 OR
     (OLD.submitted_at IS NOT NULL AND (evaluation.response_mode='anonymous' OR NEW.submitted_at IS NULL)) OR
     (evaluation.project_id IS NOT NULL AND NOT bandarlog_api.group_evaluation_project_closed(evaluation.id,true)) OR
     clock_timestamp() >= evaluation.due_at THEN
    RAISE EXCEPTION 'Evaluation is closed or the response revision is invalid' USING ERRCODE='23514';
  END IF;
  IF NEW.submitted_at IS NOT NULL THEN
    NEW.submitted_at := coalesce(OLD.submitted_at, clock_timestamp());
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 65 $$;
