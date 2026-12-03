ALTER TABLE public.projects ADD COLUMN icon_color text
  CONSTRAINT project_icon_color_palette
  CHECK (icon_color IN ('forest','ocean','plum','clay','amber'));
--> statement-breakpoint
-- Retain the existing actor RLS for project metadata changes.
GRANT UPDATE(icon_color) ON public.projects TO bandarlog_user_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bandarlog_api.runtime_contract_version() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT 61 $$;
