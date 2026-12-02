\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE target record;
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname IN ('campus_monitor','campus_audit_reader')
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)) THEN
        RAISE EXCEPTION 'Unsafe monitoring role';
    END IF;
    IF EXISTS (SELECT FROM pg_auth_members WHERE member IN ('campus_monitor'::regrole,'campus_audit_reader'::regrole)) THEN
        RAISE EXCEPTION 'Monitoring roles must have no memberships';
    END IF;
    FOR target IN SELECT table_name,string_agg(quote_ident(column_name),',') AS columns
      FROM information_schema.columns WHERE table_schema='public' GROUP BY table_name LOOP
        EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM campus_monitor,campus_audit_reader',target.columns,target.table_name);
    END LOOP;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM campus_monitor,campus_audit_reader;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM campus_monitor,campus_audit_reader;
GRANT USAGE ON SCHEMA public TO campus_monitor,campus_audit_reader;
GRANT SELECT(id,enabled,operator_intake_paused,health_intake_paused) ON password_reset_control TO campus_monitor;
GRANT SELECT(id,created_at,expires_at,status,lease_expires_at,completed_at,failure_category) ON password_reset_requests TO campus_monitor;
GRANT SELECT(id,request_id,user_id,email,credential_version,expires_at,consumed_at,revoked_at) ON password_reset_tokens TO campus_monitor;
GRANT SELECT(id,email,credential_version) ON campus_users TO campus_monitor;
GRANT SELECT(message_type,status,created_at,password_reset_token_id,failure_category,lease_expires_at,next_attempt_at) ON email_outbox TO campus_monitor;
GRANT SELECT(occurred_at) ON auth_security_events TO campus_monitor;
GRANT SELECT(id,completion_id,event_type,occurred_at,account_subject,correlation_id) ON auth_security_events TO campus_audit_reader;
COMMIT;
