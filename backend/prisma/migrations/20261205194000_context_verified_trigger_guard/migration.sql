-- D-01 / D-03 follow-up (independent re-review MEDIUM-R1): a row trigger never
-- acts on an unverified tenant context.
--
-- After 20261205192000 every context read returns NULL unless the signature
-- verifies at that moment. Five row triggers read the context
-- (audit_events_trusted_attribution, domain_events_stamp_hospital,
-- patient_access_grants_revoke_only, patient_account_link_codes_redeem_guard,
-- users_privileged_columns_guard). Four take their strict path on NULL; the
-- audit trigger did not: a multi-row INSERT … SELECT that flipped app.user_id
-- before row 2 wrote row 2 with actor NULL ("NULL actor = no acting user"), an
-- anonymous event that looks like a system one.
--
-- One guard per table, named to fire FIRST (row triggers fire in name order):
-- for a role that Row-Level Security binds (not the owner), a row write is
-- refused (42501) unless `app_rls.context_ok()` holds at that row — i.e. the
-- context is either absent altogether (still allowed: e.g. an unauthenticated
-- failed-login audit event) or validly signed. A flipped context fails. The
-- existing triggers are unchanged. Cost: one signature check per written row
-- on these five tables (≈55 µs).
BEGIN;

CREATE OR REPLACE FUNCTION public.require_verified_tenant_context() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF row_security_active(TG_RELID) AND NOT app_rls.context_ok() THEN
    RAISE EXCEPTION '%: the tenant context changed or is not signed', TG_TABLE_NAME
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.require_verified_tenant_context() FROM PUBLIC;

DO $guards$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['audit_events', 'domain_events', 'patient_access_grants',
                           'patient_account_link_codes', 'users'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS a0_require_verified_tenant_context ON public.%I', t);
    -- On the partitioned audit_events parent this is cloned to every
    -- partition, current and future.
    EXECUTE format(
      'CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.require_verified_tenant_context()', t);
  END LOOP;
END
$guards$;

COMMIT;
