ALTER TABLE public.group_evaluations
  ADD COLUMN layout jsonb CHECK (layout IS NULL OR (jsonb_typeof(layout)='object' AND project_id IS NOT NULL)),
  ADD COLUMN request_hash text;
--> statement-breakpoint
ALTER TABLE public.group_evaluation_assignments
  DROP CONSTRAINT group_evaluation_assignments_section_ids_check,
  ADD COLUMN snapshot_name text,
  ADD COLUMN snapshot_commission_ids text[],
  ADD CHECK (section_ids IS NULL OR cardinality(section_ids)>0);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.group_evaluation_project_closed(p_id text, p_lock boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target_group text := bandarlog_api.current_group();
        target_project text;
        archived text;
        independent boolean;
BEGIN
  IF current_setting('role',true) <> 'bandarlog_group_app' THEN
    IF NOT coalesce(bandarlog_api.actor_manages(),false) AND NOT EXISTS (
      SELECT FROM public.group_evaluation_assignments a
      WHERE (a.group_id,a.evaluation_id,a.user_id)=(target_group,p_id,bandarlog_api.actor_id())
    ) THEN RETURN false; END IF;
  END IF;
  SELECT e.project_id, e.layout IS NOT NULL AND e.closure_event_no IS NULL INTO target_project, independent FROM public.group_evaluations e
  WHERE (e.group_id,e.id)=(target_group,p_id);
  IF NOT FOUND THEN RETURN false; END IF;
  IF target_project IS NULL OR independent THEN RETURN true; END IF;
  IF p_lock THEN
    SELECT p.archived INTO archived FROM public.projects p
    WHERE (p.group_id,p.id)=(target_group,target_project) FOR SHARE;
  ELSE
    SELECT p.archived INTO archived FROM public.projects p
    WHERE (p.group_id,p.id)=(target_group,target_project);
  END IF;
  RETURN coalesce(archived='true',false);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.store_anonymous_evaluation_answer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication_layout jsonb;
BEGIN
  IF OLD.submitted_at IS NULL AND NEW.submitted_at IS NOT NULL THEN
    SELECT e.layout INTO publication_layout FROM public.group_evaluations e
    WHERE (e.group_id,e.id)=(OLD.group_id,OLD.evaluation_id) AND e.response_mode='anonymous';
    IF FOUND THEN
      IF publication_layout IS NULL THEN
        INSERT INTO bandarlog_api.anonymous_evaluation_answers(group_id,evaluation_id,answers)
        VALUES (OLD.group_id,OLD.evaluation_id,NEW.answers);
      ELSE
        INSERT INTO bandarlog_api.anonymous_evaluation_answers(group_id,evaluation_id,answers)
        SELECT OLD.group_id,OLD.evaluation_id,jsonb_object_agg(a.key,a.value)
        FROM jsonb_array_elements(publication_layout->'instances') i
        JOIN jsonb_each(NEW.answers) a ON split_part(a.key,':',1)=i.value->>'id'
        GROUP BY i.value->'scope'->'id';
      END IF;
      NEW.answers := '{}'::jsonb;
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.group_evaluation_results(p_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH evaluation AS (
    SELECT e.group_id,e.id,e.response_mode,v.structure,e.layout FROM public.group_evaluations e
    JOIN public.evaluation_template_versions v ON
      (v.group_id,v.template_id,v.revision)=(e.group_id,e.template_id,e.template_revision)
    WHERE e.group_id=(SELECT bandarlog_api.current_group()) AND e.id=p_id
      AND e.due_at <= statement_timestamp()
      AND (current_setting('role',true)='bandarlog_group_app' OR (SELECT bandarlog_api.actor_manages()))
  ), assignments AS MATERIALIZED (
    SELECT a.answers,a.submitted_at,a.section_ids FROM public.group_evaluation_assignments a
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
    FROM (SELECT coalesce(a.snapshot_name,u.name) AS name,a.answers,a.section_ids AS "sectionIds",u.id AS user_id FROM public.group_evaluation_assignments a
      JOIN public.users u ON (u.group_id,u.id)=(a.group_id,a.user_id)
      WHERE (a.group_id,a.evaluation_id)=(scoped_group,p_id) AND a.submitted_at IS NOT NULL
      ORDER BY coalesce(a.snapshot_name,u.name),u.id) items);
END $$;
--> statement-breakpoint
ALTER TABLE public.group_evaluation_conclusions
  DROP CONSTRAINT group_evaluation_conclusions_body_check,
  ADD COLUMN scope_bodies jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(scope_bodies)='object'),
  ADD CHECK (length(btrim(body)) BETWEEN 1 AND 8000 OR (body='' AND scope_bodies<>'{}'::jsonb));
--> statement-breakpoint
GRANT UPDATE (scope_bodies) ON public.group_evaluation_conclusions TO bandarlog_user_app,bandarlog_group_app;
--> statement-breakpoint
ALTER TABLE public.group_evaluation_actions ADD COLUMN scope_id text;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.evaluation_consolidations(p_scope text,p_ids text[],p_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE g text := bandarlog_api.current_group(); items jsonb; next_revision integer;
BEGIN
  IF g IS NULL OR (current_setting('role',true)<>'bandarlog_group_app' AND NOT coalesce(bandarlog_api.actor_manages(),false))
    THEN RETURN NULL; END IF;
  IF p_ids IS NULL THEN
    IF p_revision IS NOT NULL THEN
      RETURN (SELECT report FROM bandarlog_api.evaluation_consolidations
        WHERE (group_id,scope,revision)=(g,p_scope,p_revision));
    END IF;
    RETURN (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY revision DESC),'[]'::jsonb)
      FROM (SELECT revision,created_at FROM bandarlog_api.evaluation_consolidations
        WHERE (group_id,scope)=(g,p_scope) ORDER BY revision DESC LIMIT 30) r);
  END IF;
  IF cardinality(p_ids) NOT BETWEEN 2 AND 8 OR p_scope !~ '^[a-f0-9]{64}$'
    OR (SELECT count(DISTINCT id) FROM unnest(p_ids) ids(id))<>cardinality(p_ids) THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(g,p_scope)::text,0));
  SELECT jsonb_agg(jsonb_build_object(
    'id',e.id,'title',e.title,'dueAt',e.due_at,'templateId',e.template_id,
    'templateRevision',e.template_revision,'structure',v.structure,'layout',e.layout,'body',c.body,
    'scopeBodies',c.scope_bodies,'responseMode',e.response_mode,'summary',a.summary
  ) ORDER BY picked.position) INTO items
  FROM unnest(p_ids) WITH ORDINALITY picked(id,position)
  JOIN public.group_evaluations e ON (e.group_id,e.id)=(g,picked.id)
  JOIN public.evaluation_template_versions v ON (v.group_id,v.template_id,v.revision)=(g,e.template_id,e.template_revision)
  LEFT JOIN public.group_evaluation_conclusions c ON (c.group_id,c.evaluation_id)=(g,e.id)
  CROSS JOIN LATERAL (SELECT bandarlog_api.group_evaluation_results(e.id) AS summary) a
  WHERE a.summary IS NOT NULL AND (e.project_id IS NULL OR bandarlog_api.group_evaluation_project_closed(e.id));
  IF coalesce(jsonb_array_length(items),0)<>cardinality(p_ids) THEN RETURN NULL; END IF;
  SELECT coalesce(max(revision),0)+1 INTO next_revision FROM bandarlog_api.evaluation_consolidations
    WHERE (group_id,scope)=(g,p_scope);
  INSERT INTO bandarlog_api.evaluation_consolidations(group_id,scope,revision,evaluation_ids,report)
    VALUES(g,p_scope,next_revision,p_ids,items);
  RETURN jsonb_build_object('revision',next_revision,'reports',items);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 63 $$;
