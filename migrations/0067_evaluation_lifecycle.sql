ALTER TABLE public.group_evaluations
 ADD COLUMN frozen_at timestamptz, ADD COLUMN cancelled_at timestamptz,
 ADD COLUMN notice_revision integer NOT NULL DEFAULT 0;
--> statement-breakpoint
DROP FUNCTION bandarlog_api.queue_group_evaluation_reminder(text);
--> statement-breakpoint
DROP FUNCTION bandarlog_api.evaluation_deadline(text,timestamptz,timestamptz,text,text);
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.evaluation_transition(p_id text,p_expected timestamptz,p_due timestamptz,p_action text,p_actor text,p_revision integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE g text := bandarlog_api.current_group(); e public.group_evaluations%ROWTYPE; t timestamptz;
BEGIN
 IF current_setting('role',true)='bandarlog_group_app' THEN
   IF NOT EXISTS (SELECT FROM public.users WHERE (group_id,id)=(g,p_actor) AND role IN ('admin','coordination') AND disabled_at IS NULL) THEN RETURN false; END IF;
 ELSIF NOT coalesce(bandarlog_api.actor_manages(),false) OR p_actor IS DISTINCT FROM bandarlog_api.actor_id() THEN RETURN false;
 END IF;
 SELECT * INTO e FROM public.group_evaluations WHERE (group_id,id,due_at,notice_revision)=(g,p_id,p_expected,p_revision)
   AND cancelled_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT bandarlog_api.group_evaluation_project_closed(p_id,true) THEN RETURN false; END IF;
 t:=clock_timestamp();
 IF p_action='reopen' THEN
   IF e.due_at>t OR e.response_mode='anonymous' OR NOT EXISTS(SELECT FROM public.group_evaluation_assignments
     WHERE (group_id,evaluation_id)=(g,p_id) AND submitted_at IS NULL) THEN RETURN false; END IF;
   e.frozen_at:=e.due_at;
 ELSIF e.due_at<=t THEN RETURN false;
 ELSIF p_action='close' THEN p_due:=t;
 ELSIF p_action='cancel' THEN e.cancelled_at:=t; p_due:=e.due_at;
 ELSIF p_action IS DISTINCT FROM 'deadline' THEN RETURN false;
 END IF;
 IF p_action IN ('deadline','reopen') AND (p_due IS NULL OR p_due<=t OR p_due=p_expected OR
    (p_due AT TIME ZONE 'Europe/Madrid')::time <> time '23:59:59.999') THEN RETURN false; END IF;
 UPDATE public.group_evaluations SET due_at=p_due,cancelled_at=e.cancelled_at,frozen_at=e.frozen_at
 WHERE (group_id,id)=(g,p_id);
 INSERT INTO bandarlog_api.evaluation_deadline_history(group_id,evaluation_id,actor_id,previous_due_at,due_at,reason)
 VALUES(g,p_id,p_actor,p_expected,p_due,CASE p_action WHEN 'close' THEN 'Cierre anticipado' WHEN 'cancel' THEN 'Cancelación'
 WHEN 'reopen' THEN 'Reapertura' ELSE 'Cambio de plazo' END);
 RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.evaluation_transition(text,timestamptz,timestamptz,text,text,integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.evaluation_transition(text,timestamptz,timestamptz,text,text,integer) TO bandarlog_user_app,bandarlog_group_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.group_evaluation_results(p_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH evaluation AS (
    SELECT e.group_id,e.id,e.response_mode,v.structure,e.layout,CASE WHEN e.cancelled_at IS NULL AND e.due_at<=statement_timestamp() THEN NULL ELSE e.frozen_at END AS cutoff FROM public.group_evaluations e
    JOIN public.evaluation_template_versions v ON
      (v.group_id,v.template_id,v.revision)=(e.group_id,e.template_id,e.template_revision)
    WHERE e.group_id=(SELECT bandarlog_api.current_group()) AND e.id=p_id
      AND (CASE WHEN e.cancelled_at IS NULL AND e.due_at<=statement_timestamp() THEN e.due_at ELSE e.frozen_at END) IS NOT NULL
      AND (current_setting('role',true)='bandarlog_group_app' OR (SELECT bandarlog_api.actor_manages()))
  ), assignments AS MATERIALIZED (
    SELECT a.answers,CASE WHEN e.cutoff IS NULL OR a.submitted_at<=e.cutoff THEN a.submitted_at END AS submitted_at,a.section_ids FROM public.group_evaluation_assignments a
    JOIN evaluation e ON (e.group_id,e.id)=(a.group_id,a.evaluation_id)
  ), submitted AS (
    SELECT a.answers FROM assignments a CROSS JOIN evaluation e
    WHERE a.submitted_at IS NOT NULL AND e.response_mode<>'anonymous'
    UNION ALL
    SELECT a.answers FROM bandarlog_api.anonymous_evaluation_answers a
    JOIN evaluation e ON (e.group_id,e.id)=(a.group_id,a.evaluation_id)
  ), sections AS MATERIALIZED (
    SELECT coalesce(i.value->>'id',s.value->>'id','legacy-'||s.position) AS id, i.value->'scope' AS scope,
      s.value->'questions' AS questions
    FROM evaluation e CROSS JOIN LATERAL jsonb_array_elements(e.structure->'sections') WITH ORDINALITY s(value,position)
    LEFT JOIN LATERAL jsonb_array_elements(e.layout->'instances') i ON i.value->>'sectionId'=s.value->>'id'
    WHERE e.layout IS NULL OR i.value IS NOT NULL
  ), enrollment AS (
    SELECT section_id,count(*) AS assigned,count(*) FILTER (WHERE submitted_at IS NOT NULL) AS submitted
    FROM assignments CROSS JOIN LATERAL unnest(section_ids) ids(section_id) GROUP BY section_id
  ), unrestricted AS (
    SELECT count(*) AS assigned,count(*) FILTER (WHERE submitted_at IS NOT NULL) AS submitted
    FROM assignments WHERE section_ids IS NULL
  ), participation AS (
    SELECT s.id,s.scope,coalesce(en.assigned,0)+u.assigned AS assigned,
      coalesce(en.submitted,0)+u.submitted AS submitted
    FROM sections s LEFT JOIN enrollment en ON en.section_id=s.id CROSS JOIN unrestricted u
  ), questions AS (
    SELECT CASE WHEN s.scope IS NULL THEN q.value->>'id' ELSE s.id||':'||(q.value->>'id') END AS id,
      s.id AS section_id,q.value->>'type' AS kind
    FROM sections s CROSS JOIN LATERAL jsonb_array_elements(s.questions) q
  ), answered AS MATERIALIZED (
    SELECT q.id,q.kind,a.value FROM submitted s CROSS JOIN LATERAL jsonb_each(s.answers) a
    JOIN questions q ON q.id=a.key
  ), counts AS (
    SELECT id,count(*) AS answered FROM answered GROUP BY id
  ), frequencies AS (
    SELECT a.id,choice.value,count(*) AS amount FROM answered a
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(a.value)='array' THEN a.value ELSE jsonb_build_array(a.value) END
    ) choice
    WHERE a.kind IN ('singleChoice','multipleChoice','likert','yesNo','numberScale','nps','tags')
      AND (a.kind NOT IN ('tags','multipleChoice') OR (SELECT response_mode FROM evaluation)<>'anonymous'
        OR (a.kind='multipleChoice' AND (SELECT layout FROM evaluation) IS NULL))
    GROUP BY a.id,choice.value
  ), distributions AS (
    SELECT id,jsonb_agg(jsonb_build_object('value',value,'count',amount) ORDER BY value) AS values
    FROM frequencies GROUP BY id
    HAVING (SELECT response_mode FROM evaluation)<>'anonymous' OR (min(amount)>=5 AND count(*)>=2)
  ), scope_stats AS (
    SELECT scope,max(assigned) AS assigned,max(submitted) AS submitted FROM participation
    WHERE scope IS NOT NULL GROUP BY scope
  )
  SELECT jsonb_build_object(
    'assigned',(SELECT count(*) FROM assignments),
    'submitted',(SELECT count(*) FROM assignments WHERE submitted_at IS NOT NULL),
    'openAnswers',CASE WHEN response_mode<>'anonymous' THEN (SELECT jsonb_object_agg(id,entries) FROM (
      SELECT id,jsonb_agg(value ORDER BY value) entries FROM answered WHERE kind IN ('shortText','longText','date','tags') GROUP BY id
    ) grouped) END,
    'questions',coalesce((SELECT jsonb_object_agg(q.id,jsonb_build_object(
      'answered',coalesce(c.answered,0),'distribution',coalesce(d.values,'[]'::jsonb)
    ) || CASE WHEN evaluation.layout IS NOT NULL AND evaluation.response_mode<>'anonymous'
      THEN jsonb_build_object('assigned',p.assigned,'submitted',p.submitted)
      WHEN evaluation.layout IS NOT NULL THEN '{"assigned":null,"submitted":null}'::jsonb
      WHEN p.assigned<>(SELECT count(*) FROM assignments) AND evaluation.response_mode<>'anonymous'
      THEN jsonb_build_object('assigned',p.assigned,'submitted',p.submitted)
      ELSE '{}'::jsonb END)
      FROM questions q JOIN participation p ON p.id=q.section_id
      LEFT JOIN counts c ON c.id=q.id LEFT JOIN distributions d ON d.id=q.id
      WHERE evaluation.response_mode<>'anonymous' OR (c.answered>=5 AND
        (evaluation.layout IS NULL OR (d.values IS NOT NULL AND p.submitted-c.answered NOT BETWEEN 1 AND 4)))),
    '{}'::jsonb)
  ) || CASE WHEN evaluation.layout IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
    'scopes',coalesce((SELECT jsonb_agg(jsonb_build_object('id',scope->'id','name',scope->>'name',
      'assigned',CASE WHEN evaluation.response_mode<>'anonymous' THEN assigned END,
      'submitted',CASE WHEN evaluation.response_mode<>'anonymous' THEN submitted END))
      FROM scope_stats),'[]'::jsonb)) END FROM evaluation
  WHERE response_mode<>'anonymous' OR (SELECT count(*) FROM assignments WHERE submitted_at IS NOT NULL)>=5
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.group_evaluation_annex(p_id text,p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE cutoff timestamptz; scoped_group text := bandarlog_api.current_group();
BEGIN
  IF current_setting('role',true)='bandarlog_group_app' THEN
    IF NOT EXISTS (SELECT FROM public.users WHERE (group_id,id)=(scoped_group,p_actor)
      AND role IN ('admin','coordination') AND disabled_at IS NULL) THEN
      RAISE EXCEPTION 'Annex requires group administration' USING ERRCODE='42501';
    END IF;
  ELSE
    IF NOT coalesce(bandarlog_api.actor_manages(),false) OR p_actor IS DISTINCT FROM bandarlog_api.actor_id() THEN
      RAISE EXCEPTION 'Annex requires group administration' USING ERRCODE='42501';
    END IF;
  END IF;
  SELECT CASE WHEN e.cancelled_at IS NULL AND e.due_at<=statement_timestamp() THEN 'infinity'::timestamptz ELSE e.frozen_at END INTO cutoff FROM public.group_evaluations e
    WHERE (group_id,id)=(scoped_group,p_id) AND response_mode<>'anonymous';
  IF cutoff IS NULL THEN RETURN NULL; END IF;
  INSERT INTO bandarlog_api.evaluation_annex_audit(group_id,evaluation_id,actor_id) VALUES(scoped_group,p_id,p_actor);
  RETURN (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name',coalesce(a.snapshot_name,u.name),'answers',a.answers,
    'sectionIds',a.section_ids)) ORDER BY u.name,u.id),'[]'::jsonb)
    FROM public.group_evaluation_assignments a JOIN public.users u ON (u.group_id,u.id)=(a.group_id,a.user_id)
    WHERE (a.group_id,a.evaluation_id)=(scoped_group,p_id) AND a.submitted_at<=cutoff);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.check_group_evaluation_response() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE evaluation public.group_evaluations%ROWTYPE;
BEGIN
  SELECT * INTO evaluation FROM public.group_evaluations e
  WHERE (e.group_id,e.id)=(OLD.group_id,OLD.evaluation_id) FOR SHARE;
  IF NOT FOUND OR evaluation.cancelled_at IS NOT NULL OR OLD.submitted_at<=evaluation.frozen_at OR NEW.revision <> OLD.revision + 1 OR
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
CREATE FUNCTION bandarlog_api.evaluation_participation(p_id text,details boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('assigned',count(*),'submitted',count(a.submitted_at),'latest',CASE WHEN e.response_mode<>'anonymous' THEN max(a.submitted_at) END,
 'people',CASE WHEN details AND e.response_mode<>'anonymous' THEN
 jsonb_agg(jsonb_build_object('name',coalesce(a.snapshot_name,u.name),'sent',a.submitted_at IS NOT NULL) ORDER BY u.name) END)
 FROM public.group_evaluations e JOIN public.group_evaluation_assignments a ON (e.group_id,e.id)=(a.group_id,a.evaluation_id)
 LEFT JOIN public.users u ON details AND (u.group_id,u.id)=(a.group_id,a.user_id)
 WHERE (e.group_id,e.id)=(bandarlog_api.current_group(),p_id)
 AND (current_setting('role',true)='bandarlog_group_app' OR bandarlog_api.actor_manages())
 GROUP BY e.response_mode
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.evaluation_participation(text,boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.evaluation_participation(text,boolean) TO bandarlog_user_app,bandarlog_group_app;
--> statement-breakpoint
ALTER POLICY conclusion_manage ON public.group_evaluation_conclusions USING (
  group_id=(SELECT bandarlog_api.current_group()) AND (SELECT bandarlog_api.actor_manages())
) WITH CHECK (
  group_id=(SELECT bandarlog_api.current_group()) AND (SELECT bandarlog_api.actor_manages())
  AND author_id=(SELECT bandarlog_api.actor_id())
  AND EXISTS (SELECT FROM public.group_evaluations e WHERE
    (e.group_id,e.id)=(group_evaluation_conclusions.group_id,group_evaluation_conclusions.evaluation_id)
    AND (CASE WHEN e.cancelled_at IS NULL AND e.due_at<=statement_timestamp() THEN e.due_at ELSE e.frozen_at END) IS NOT NULL)
);
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.guard_evaluation_state() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.response_mode='anonymous' OR NEW.frozen_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL OR NEW.notice_revision<>0 THEN RAISE EXCEPTION 'Invalid evaluation'; END IF;
 ELSE
   IF OLD.cancelled_at IS NOT NULL OR (OLD.response_mode='anonymous' AND OLD.due_at<=clock_timestamp() AND NEW.due_at>clock_timestamp()) THEN RAISE EXCEPTION 'Invalid transition'; END IF;
   IF NEW.due_at<>OLD.due_at OR NEW.cancelled_at IS NOT NULL THEN NEW.notice_revision:=OLD.notice_revision+1; END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_evaluation_state BEFORE INSERT OR UPDATE ON public.group_evaluations FOR EACH ROW EXECUTE FUNCTION bandarlog_api.guard_evaluation_state();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 67 $$;
--> statement-breakpoint
ALTER TABLE public.push_outbox ADD COLUMN scheduled_at timestamptz;
--> statement-breakpoint
CREATE INDEX evaluation_scheduled_push ON public.push_outbox(group_id,scheduled_at) WHERE sent_at IS NULL;
--> statement-breakpoint
CREATE INDEX evaluation_scheduled_mail ON public.notifications(group_id,next_attempt_at) WHERE status IN ('pending','pending_v2');
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.schedule_evaluation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE e public.group_evaluations%ROWTYPE; recipient text; label text; reminder timestamptz;
BEGIN
 IF TG_OP='INSERT' THEN
   SELECT * INTO e FROM public.group_evaluations WHERE (group_id,id)=(NEW.group_id,NEW.evaluation_id);
   recipient:=NEW.user_id;
   label:='Nueva evaluación';
 ELSE
   e:=NEW;
   IF OLD.notice_revision=NEW.notice_revision THEN RETURN NEW; END IF;
   label:=CASE WHEN OLD.due_at<=statement_timestamp() THEN 'Evaluación reabierta' ELSE 'Nuevo plazo de evaluación' END;
 END IF;
 IF e.cancelled_at IS NOT NULL OR e.due_at<=clock_timestamp() THEN RETURN NEW; END IF;
 reminder:=(((e.due_at AT TIME ZONE 'Europe/Madrid')::date-1)+time '18:00') AT TIME ZONE 'Europe/Madrid';
 WITH jobs AS MATERIALIZED (
   SELECT a.user_id,u.email,v.title,v.delivery,
    jsonb_build_object('evaluation',e.id,'revision',e.notice_revision,'user',a.user_id) AS event,
    encode(sha256(convert_to(jsonb_build_array('evaluation-v2',e.group_id,e.id,e.notice_revision,a.user_id,v.title)::text,'UTF8')),'hex') AS key
   FROM public.group_evaluation_assignments a JOIN public.users u ON (u.group_id,u.id)=(a.group_id,a.user_id)
   CROSS JOIN (VALUES(label,NULL::timestamptz),('Evaluación pendiente',reminder)) v(title,delivery)
   WHERE (a.group_id,a.evaluation_id)=(e.group_id,e.id) AND (recipient IS NULL OR a.user_id=recipient)
    AND a.submitted_at IS NULL AND u.disabled_at IS NULL AND (v.delivery IS NULL OR v.delivery>clock_timestamp())
    AND coalesce(u.preferences::jsonb->>'notifications','true')='true'
    AND coalesce(u.preferences::jsonb->>'evaluations','true')='true'
 ), mail AS (
   INSERT INTO public.notifications(group_id,id,dedupe,email,subject,body,html,status,created_at,next_attempt_at)
   SELECT e.group_id,key,key,email,title||' · Bandarlog','evaluation-v2:'||event::text,'','pending_v2',statement_timestamp(),delivery FROM jobs
   ON CONFLICT DO NOTHING
 )
 INSERT INTO public.push_outbox(group_id,id,user_id,payload,scheduled_at)
 SELECT e.group_id,key,user_id,(event||jsonb_build_object('title',title,'body','Consulta Mis evaluaciones en Bandarlog.','tag',key))::text,delivery
 FROM jobs ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.schedule_evaluation() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER evaluation_publication AFTER INSERT ON public.group_evaluation_assignments FOR EACH ROW EXECUTE FUNCTION bandarlog_api.schedule_evaluation();
--> statement-breakpoint
CREATE TRIGGER evaluation_rescheduled AFTER UPDATE ON public.group_evaluations FOR EACH ROW EXECUTE FUNCTION bandarlog_api.schedule_evaluation();
--> statement-breakpoint
CREATE FUNCTION bandarlog_api.can_deliver_evaluation(p_id text,p_user text,p_revision integer,p_email text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM public.group_evaluations e
 JOIN public.group_evaluation_assignments a ON (e.group_id,e.id)=(a.group_id,a.evaluation_id)
 JOIN public.users u ON (u.group_id,u.id)=(a.group_id,a.user_id)
 LEFT JOIN public.projects p ON (p.group_id,p.id)=(e.group_id,e.project_id)
 WHERE (e.group_id,e.id,a.user_id,e.notice_revision)=(bandarlog_api.current_group(),p_id,p_user,p_revision)
 AND e.cancelled_at IS NULL AND e.due_at>statement_timestamp() AND a.submitted_at IS NULL
 AND (e.project_id IS NULL OR (e.layout IS NOT NULL AND e.closure_event_no IS NULL) OR p.archived='true')
 AND u.disabled_at IS NULL AND (p_email IS NULL OR u.email=p_email)
 AND coalesce(u.preferences::jsonb->>'notifications','true')='true'
 AND coalesce(u.preferences::jsonb->>'evaluations','true')='true')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION bandarlog_api.can_deliver_evaluation(text,text,integer,text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION bandarlog_api.can_deliver_evaluation(text,text,integer,text) TO bandarlog_delivery_app,bandarlog_group_app;
