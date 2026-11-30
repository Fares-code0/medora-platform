/**
 * Boot-time runtime-role check (multi-hospital §2.15, fix-list item 19).
 *
 * Row-Level Security binds only a role that is neither a superuser, nor
 * `BYPASSRLS`, nor the owner of the tables (no `FORCE ROW LEVEL SECURITY`
 * by design: migrations run as the owner). An application connected as the
 * owner would silently bypass every tenant policy. So in production the
 * service refuses to start on such a role; elsewhere it logs a warning,
 * because development and the e2e suites deliberately run as the owner.
 *
 * Ownership is judged by role MEMBERSHIP, not name equality (security audit
 * 2026-11-28, F-07): PostgreSQL treats a member of the owning role as the
 * owner for RLS, and even a NOINHERIT member can `SET ROLE` to it. A role
 * merely granted the owner role — or a superuser / BYPASSRLS role — owned
 * "0 tables" by name and passed this check while bypassing every policy.
 */

export interface RoleFacts {
  readonly role: string;
  readonly superuser: boolean;
  readonly bypassRls: boolean;
  /** Tables in `public` owned by this role or by any role it is a member of. */
  readonly ownedTables: number;
  /** Member (directly or not) of another role that is SUPERUSER or BYPASSRLS. */
  readonly memberOfBypass?: boolean;
}

/** The reasons `facts` would bypass RLS; empty when the role is enforced. */
export function bypassReasons(facts: RoleFacts): string[] {
  const reasons: string[] = [];
  if (facts.superuser) reasons.push('is a superuser');
  if (facts.bypassRls) reasons.push('has BYPASSRLS');
  if (facts.ownedTables > 0) reasons.push(`owns, or is a member of a role owning, ${String(facts.ownedTables)} table(s)`);
  if (facts.memberOfBypass === true) reasons.push('is a member of a SUPERUSER or BYPASSRLS role');
  return reasons;
}

export const ROLE_FACTS_SQL = `
  SELECT current_user::text AS role,
         r.rolsuper AS superuser,
         r.rolbypassrls AS "bypassRls",
         (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
             AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS "ownedTables",
         EXISTS (SELECT 1 FROM pg_roles m
                  WHERE m.oid <> r.oid AND (m.rolsuper OR m.rolbypassrls)
                    AND pg_has_role(current_user, m.oid, 'MEMBER')) AS "memberOfBypass"
    FROM pg_roles r
   WHERE r.rolname = current_user`;

/**
 * Signed tenant context (D-01). With `DATABASE_TENANT_CONTEXT` on, the
 * database must refuse unsigned context (a key installed in
 * `app_rls_private.context_key`) and must accept this application's
 * signature — otherwise a role that can run SQL can claim any tenant
 * (signing off), or every request sees nothing (wrong key, clock skew).
 */
export interface SigningFacts {
  /** Migration 20261128190000 is applied (`app_rls.context_ok()` exists). */
  readonly installed: boolean;
  /** A key is installed: unsigned or forged context is refused. */
  readonly enforced: boolean;
  /** The application holds DATABASE_CONTEXT_KEY. */
  readonly appSigns: boolean;
  /** The database accepted a context this application signed; null when not probed. */
  readonly verified: boolean | null;
}

export function signingReasons(facts: SigningFacts): string[] {
  if (!facts.installed) return ['the signed tenant context is not installed (migration 20261128190000_signed_tenant_context)'];
  const reasons: string[] = [];
  if (!facts.enforced) {
    reasons.push('does not enforce signed tenant context: no key in app_rls_private.context_key (prisma/roles/provision-context-key.sql)');
  }
  if (!facts.appSigns) reasons.push('DATABASE_CONTEXT_KEY is not set, so the application sends its tenant context unsigned');
  if (facts.verified === false) {
    reasons.push('rejected a tenant context this application signed (DATABASE_CONTEXT_KEY differs from the installed key, or the clocks differ by more than the signature lifetime)');
  }
  return reasons;
}

export const SIGNING_INSTALLED_SQL = `SELECT to_regprocedure('app_rls.context_ok()') IS NOT NULL AS installed`;
export const SIGNING_ENFORCED_SQL = `SELECT app_rls.context_signing_enforced() AS enforced`;
/** Run under a signed `self` context; true when the signature verifies. */
export const SIGNING_PROBE_SQL = `SELECT app_rls.context_ok() AS ok`;
/** The `self` context the probe signs: a user id no account has. */
export const SIGNING_PROBE_USER = '00000000-0000-0000-0000-000000000000';
