-- Amate owns the public schema in its dedicated database. Requests go through
-- the backend, which checks workspace, page and MCP permissions per operation.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'supabase_admin') THEN
    REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'amate_app') THEN
    GRANT USAGE ON SCHEMA public TO amate_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO amate_app;
    -- Resource limits belong to the installation operator.
    IF to_regclass('public.workspace_limits') IS NOT NULL THEN
      REVOKE INSERT, UPDATE, DELETE ON public.workspace_limits FROM amate_app;
    END IF;
    IF to_regclass('public.legacy_commerce') IS NOT NULL THEN
      REVOKE ALL ON public.legacy_commerce FROM amate_app;
    END IF;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO amate_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO amate_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO amate_app;
  END IF;
END
$$;
