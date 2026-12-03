CREATE OR REPLACE FUNCTION bandarlog_api.adoption_insights(p_token text,p_days integer,p_role text,p_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM bandarlog_api.platform_admin_actor(p_token);
  RETURN (
    WITH groups AS MATERIALIZED (
      SELECT id,created_at FROM public.scout_groups
      WHERE plan<>'audit-archived'
        AND (p_days=0 OR created_at >= statement_timestamp()-make_interval(days=>p_days))
    ), events AS MATERIALIZED (
      SELECT e.* FROM bandarlog_api.adoption_events e JOIN groups g ON g.id=e.group_id
    ), per_group AS (
      SELECT g.id,g.created_at,
        min(e.occurred_at) FILTER(WHERE e.event='guide_started') AS guide,
        min(e.occurred_at) FILTER(WHERE e.event='project') AS project,
        min(e.occurred_at) FILTER(WHERE e.event='member_added') AS member,
        min(e.occurred_at) FILTER(WHERE e.event='task_completed') AS task,
        min(e.occurred_at) FILTER(WHERE e.event='activated') AS activated,
        coalesce(bool_or(e.event='group_created'),false) AS tracked
      FROM groups g LEFT JOIN events e ON e.group_id=g.id GROUP BY g.id,g.created_at
    ), history AS (
      SELECT group_id AS id FROM events WHERE account_id='' AND event='historical_activation'
    ), founder AS (
      SELECT g.id,w.completed_at,w.reopened_at, f.choices, f.first_choice,
        f.prepared,f.explored,f.replayed,f.prepare_choices,f.explore_choices,f.replay_choices
      FROM groups g JOIN public.users u ON u.group_id=g.id
        AND u.preferences::jsonb->>'foundingAdmin'='true'
      LEFT JOIN public.welcome_presentation w ON w.group_id=g.id AND w.user_id=u.id AND w.version=p_version
      LEFT JOIN LATERAL (
        SELECT max(source) FILTER(WHERE event='first_choice') AS first_choice,
          greatest(count(*) FILTER(WHERE event='choice_log')-1,0) AS choices,
          count(*) FILTER(WHERE event='choice_log' AND source='choice_prepare') AS prepare_choices,
          count(*) FILTER(WHERE event='choice_log' AND source='choice_explore') AS explore_choices,
          count(*) FILTER(WHERE event='choice_log' AND source='choice_replay') AS replay_choices,
          bool_or(event='choice_prepare') AS prepared,
          bool_or(event='choice_explore') AS explored,
          bool_or(event='choice_replay') AS replayed
        FROM events WHERE group_id=g.id AND account_id=u.id
      ) f ON true
    ), tutorial_people AS (
      SELECT u.id,u.group_id,u.role,u.preferences::jsonb->>'adminGuideCompleted'='true' AS historical_guide,
        coalesce(e.events,'{}'::jsonb) AS e,w.viewed_at,w.completed_at,w.skipped_at,w.reopened_at,
        coalesce(t.events,'{}'::jsonb) AS t
      FROM groups g JOIN public.users u ON u.group_id=g.id
      LEFT JOIN public.welcome_presentation w ON w.group_id=g.id AND w.user_id=u.id AND w.version=p_version
      LEFT JOIN public.tutorial_progress t ON t.group_id=g.id AND t.user_id=u.id AND p_version=1
      LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(event,occurred_at) AS events FROM events
          WHERE group_id=g.id AND account_id=u.id AND version=p_version AND receipt=''
      ) e ON true
      WHERE p_role='' OR u.role=p_role
    ), experience AS (
      SELECT v.* FROM tutorial_people p CROSS JOIN LATERAL (VALUES
        ('welcome',p.e?'welcome_eligible',p.e?'welcome_shown' OR p.viewed_at IS NOT NULL,p.viewed_at,
          p.completed_at,p.skipped_at,p.reopened_at,
          p.viewed_at IS NOT NULL AND p.completed_at IS NULL AND p.skipped_at IS NULL AND p.viewed_at<statement_timestamp()-interval '1 day',false),
        ('guide',p.e?'guide_eligible',p.e?'guide_offered' OR p.e?'guide_started',(p.e->>'guide_started')::timestamptz,
          (p.e->>'guide_completed')::timestamptz,(p.e->>'guide_skipped')::timestamptz,
          (coalesce(p.e->>'guide_resumed',p.e->>'guide_repeated'))::timestamptz,
          p.e?'guide_abandoned' OR (p.e?'guide_started' AND NOT (p.e?'guide_completed' OR p.e?'guide_skipped')
            AND coalesce(p.e->>'guide_resumed',p.e->>'guide_started')::timestamptz<statement_timestamp()-interval '1 day'),
          coalesce(p.historical_guide,false)),
        ('mission',p.e?'mission_eligible',p.t?'tutorial_shown',(p.t->>'tutorial_started')::timestamptz,
          (p.t->>'tutorial_completed')::timestamptz,(p.t->>'tutorial_skipped')::timestamptz,
          (p.t->>'tutorial_reopened')::timestamptz,p.t?'tutorial_abandoned',false)
      ) v(name,eligible,shown,started,completed,skipped,reopened,abandoned,historical)
    ), stage AS (
      SELECT p.*,f.completed_at,f.reopened_at,f.choices,f.first_choice,f.prepared,f.explored,f.replayed,f.prepare_choices,f.explore_choices,f.replay_choices,
        h.id IS NOT NULL AS historical_activation FROM per_group p LEFT JOIN founder f USING(id) LEFT JOIN history h USING(id)
    )
    SELECT jsonb_build_object(
      'summary',(SELECT jsonb_build_object('groups',count(*),'welcomeCompleted',count(completed_at),
        'prepared',count(*) FILTER(WHERE prepared),'explored',count(*) FILTER(WHERE explored),
        'replayed',count(*) FILTER(WHERE replayed OR reopened_at IS NOT NULL),'guideStarted',count(guide),
        'activated',count(*) FILTER(WHERE activated IS NOT NULL OR historical_activation),
        'historicalActivated',count(*) FILTER(WHERE historical_activation),'tracked',count(*) FILTER(WHERE tracked),'medianDays',percentile_cont(.5) WITHIN GROUP
          (ORDER BY extract(epoch FROM activated-created_at)/86400)) FROM stage),
      'funnel',(SELECT jsonb_build_array(count(*),count(completed_at),
        count(*) FILTER(WHERE guide>=completed_at),
        count(*) FILTER(WHERE guide>=completed_at AND project>=guide),
        count(*) FILTER(WHERE guide>=completed_at AND project>=guide AND member>=project),
        count(*) FILTER(WHERE guide>=completed_at AND project>=guide AND member>=project AND task>=member),
        count(*) FILTER(WHERE guide>=completed_at AND project>=guide AND member>=project AND task>=member AND activated>=task)
      ) FROM stage),
      'intent',(SELECT jsonb_build_object('prepare',count(*) FILTER(WHERE first_choice='choice_prepare'),
        'explore',count(*) FILTER(WHERE first_choice='choice_explore'),'replay',count(*) FILTER(WHERE first_choice='choice_replay'),
        'unknown',count(*) FILTER(WHERE first_choice IS NULL),'later',coalesce(sum(choices),0),
        'laterPrepare',coalesce(sum(prepare_choices),0)-count(*) FILTER(WHERE first_choice='choice_prepare'),
        'laterExplore',coalesce(sum(explore_choices),0)-count(*) FILTER(WHERE first_choice='choice_explore'),
        'laterReplay',coalesce(sum(replay_choices),0)-count(*) FILTER(WHERE first_choice='choice_replay'),
        'explorersPrepared',count(*) FILTER(WHERE first_choice='choice_explore' AND prepared),
        'explorersActivated',count(*) FILTER(WHERE first_choice='choice_explore' AND (activated IS NOT NULL OR historical_activation))) FROM stage),
      'cohorts',(SELECT jsonb_agg(row_to_json(c) ORDER BY days) FROM (
        SELECT days,count(*) FILTER(WHERE tracked AND created_at<=statement_timestamp()-make_interval(days=>days)) AS eligible,
          count(*) FILTER(WHERE tracked AND created_at<=statement_timestamp()-make_interval(days=>days)
            AND activated<=created_at+make_interval(days=>days)) AS activated
        FROM (VALUES(7),(14),(30)) windows(days) LEFT JOIN per_group ON true GROUP BY days
      ) c),
      'experiences',(SELECT coalesce(jsonb_object_agg(name,to_jsonb(x)-'name'),'{}'::jsonb) FROM (
        SELECT name,count(*) FILTER(WHERE eligible) AS eligible,count(*) FILTER(WHERE shown) AS shown,
          count(started) AS started,count(completed) AS completed,count(skipped) AS skipped,
          count(reopened) AS reopened,count(*) FILTER(WHERE abandoned) AS abandoned,
          count(*) FILTER(WHERE historical) AS historical,
          count(*) FILTER(WHERE shown AND started IS NOT NULL) AS "startedAmongShown",
          count(*) FILTER(WHERE started IS NOT NULL AND completed IS NOT NULL) AS "completedAmongStarted",
          percentile_cont(.5) WITHIN GROUP(ORDER BY extract(epoch FROM completed-started)/60)
            FILTER(WHERE completed>=started) AS "medianMinutes"
        FROM experience GROUP BY name
      ) x),
      'eligibilitySources',(SELECT coalesce(jsonb_object_agg(source,n),'{}'::jsonb) FROM (
        SELECT source,count(*) AS n FROM events WHERE event='guide_eligible' AND version=p_version GROUP BY source
      ) x),
      'milestones',(SELECT coalesce(jsonb_object_agg(event,n),'{}'::jsonb) FROM (
        SELECT event,count(*) AS n FROM events WHERE account_id='' GROUP BY event
      ) x)
    )
  );
END $$;
