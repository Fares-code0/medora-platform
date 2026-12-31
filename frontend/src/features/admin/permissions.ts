/**
 * Permission matrix — the capabilities × roles model behind ADM-09 (UX §3.9).
 *
 * The capability ids are the `Permission` union from `@/types/auth`, which is
 * already the single source of truth for route guards and `useCan()`. This
 * module adds the *editable* half: what each platform role holds, which cells
 * an administrator is not allowed to move, and the pure diff/validation
 * helpers the editor and its tests share.
 *
 * Everything here is pure. Persistence lives in `admin-settings.api.ts`.
 */

// Types only: the backend's parity spec loads this module by itself, so it
// must not import the i18n runtime.
import type { MessageKey } from '@/i18n';
import type { Permission } from '@/types/auth';

/* ── Roles ────────────────────────────────────────────────────── */

/**
 * The platform's role set. Defined here rather than in
 * `admin-settings.types.ts` so the matrix module has no dependency on the
 * settings document (the dependency runs the other way).
 */
export const PLATFORM_ROLES = ['admin', 'doctor', 'reception', 'laboratory', 'pharmacy'] as const;

export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const PLATFORM_ROLE_LABEL: Record<PlatformRole, string> = {
  admin: 'Administrator',
  doctor: 'Doctor',
  reception: 'Reception',
  laboratory: 'Laboratory',
  pharmacy: 'Pharmacy',
};

/** The same names as catalogue keys, for screens. */
export const PLATFORM_ROLE_LABEL_KEY: Record<PlatformRole, MessageKey> = {
  admin: 'adminx.role.admin',
  doctor: 'adminx.role.doctor',
  reception: 'adminx.role.reception',
  laboratory: 'adminx.role.laboratory',
  pharmacy: 'adminx.role.pharmacy',
};

/* ── Capabilities ─────────────────────────────────────────────── */

export const PERMISSION_GROUPS = [
  'Clinical data',
  'Scheduling',
  'Communication',
  'Administration',
  'Audit',
  'AI assistant',
] as const;

export type PermissionGroup = (typeof PERMISSION_GROUPS)[number];

export const PERMISSION_GROUP_LABEL_KEY: Record<PermissionGroup, MessageKey> = {
  'Clinical data': 'adminx.group.clinicalData',
  Scheduling: 'adminx.group.scheduling',
  Communication: 'adminx.group.communication',
  Administration: 'adminx.group.administration',
  Audit: 'adminx.group.audit',
  'AI assistant': 'adminx.group.ai',
};

export interface CapabilityMeta {
  readonly id: Permission;
  readonly label: string;
  readonly labelKey: MessageKey;
  readonly description: string;
  readonly descriptionKey: MessageKey;
  readonly group: PermissionGroup;
  /**
   * Touches protected health information. Granting one is called out
   * separately in the review dialog and is what ADM-10's elevation gate
   * keys off.
   */
  readonly phi?: boolean;
  /** Roles that must always hold it — the switch is on and disabled. */
  readonly lockedOn?: readonly PlatformRole[];
  /** Roles that must never hold it — the switch is off and disabled. */
  readonly lockedOff?: readonly PlatformRole[];
  /** Shown in the lock tooltip; explains the rule rather than restating it. */
  readonly lockReason?: string;
  readonly lockReasonKey?: MessageKey;
  /**
   * No role is approved to hold it yet, so a matrix in which none does is
   * valid. An administrator can still grant it.
   */
  readonly mayBeUnheld?: true;
}

const EVERY_ROLE_BUT_ADMIN: readonly PlatformRole[] = [
  'doctor',
  'reception',
  'laboratory',
  'pharmacy',
];

export const PERMISSION_CAPABILITIES: readonly CapabilityMeta[] = [
  /* ── Clinical data ──────────────────────────────────────────── */
  {
    id: 'patients.view',
    label: 'View patient directory',
    labelKey: 'adminx.capability.patients.view',
    description: 'See the patient list and demographic summary, identifiers masked.',
    descriptionKey: 'adminx.capability.patients.view.description',
    group: 'Clinical data',
  },
  {
    id: 'patients.revealIdentity',
    label: 'Reveal patient identity',
    labelKey: 'adminx.capability.patients.revealIdentity',
    description: 'Unmask a patient name or MRN. Every reveal is audit-logged.',
    descriptionKey: 'adminx.capability.patients.revealIdentity.description',
    group: 'Clinical data',
    phi: true,
  },
  {
    id: 'patients.insurance.view_full',
    label: 'Reveal full insurance number',
    labelKey: 'adminx.capability.patients.insurance.view_full',
    description: 'See a patient’s full insurance number. Every reveal is audit-logged.',
    descriptionKey: 'adminx.capability.patients.insurance.view_full.description',
    group: 'Clinical data',
    phi: true,
    lockedOff: ['admin', 'reception', 'laboratory', 'pharmacy'],
    lockReason: 'Which roles may see the full insurance number is not decided yet.',
    lockReasonKey: 'adminx.capability.patients.insurance.view_full.lock',
    mayBeUnheld: true,
  },
  {
    id: 'records.view',
    label: 'View medical records',
    labelKey: 'adminx.capability.records.view',
    description: 'Open record bodies, diagnoses, and attached clinical documents.',
    descriptionKey: 'adminx.capability.records.view.description',
    group: 'Clinical data',
    phi: true,
  },
  {
    id: 'records.edit',
    label: 'Author medical records',
    labelKey: 'adminx.capability.records.edit',
    description: 'Create and amend records. Amendments are versioned, never overwritten.',
    descriptionKey: 'adminx.capability.records.edit.description',
    group: 'Clinical data',
    lockedOff: ['reception', 'laboratory', 'pharmacy'],
    lockReason: 'Only clinical roles may author records.',
    lockReasonKey: 'adminx.capability.records.edit.lock',
  },
  {
    id: 'prescriptions.create',
    label: 'Prescribe',
    labelKey: 'adminx.capability.prescriptions.create',
    description: 'Issue and renew prescriptions.',
    descriptionKey: 'adminx.capability.prescriptions.create.description',
    group: 'Clinical data',
    lockedOff: ['reception', 'laboratory', 'pharmacy'],
    lockReason: 'Prescribing is restricted to prescribing clinicians.',
    lockReasonKey: 'adminx.capability.prescriptions.create.lock',
  },
  {
    id: 'labs.review',
    label: 'Review lab results',
    labelKey: 'adminx.capability.labs.review',
    description: 'Open lab reports and acknowledge critical values.',
    descriptionKey: 'adminx.capability.labs.review.description',
    group: 'Clinical data',
    phi: true,
  },

  /* ── Scheduling ─────────────────────────────────────────────── */
  {
    id: 'appointments.manageOwn',
    label: 'Manage own appointments',
    labelKey: 'adminx.capability.appointments.manageOwn',
    description: 'Confirm, reschedule, and complete appointments on your own calendar.',
    descriptionKey: 'adminx.capability.appointments.manageOwn.description',
    group: 'Scheduling',
  },
  {
    id: 'appointments.reassign',
    label: 'Reassign across doctors',
    labelKey: 'adminx.capability.appointments.reassign',
    description: 'Move an appointment from one doctor to another.',
    descriptionKey: 'adminx.capability.appointments.reassign.description',
    group: 'Scheduling',
  },
  {
    id: 'appointments.cancelAdministratively',
    label: 'Cancel administratively',
    labelKey: 'adminx.capability.appointments.cancelAdministratively',
    description: 'Cancel any appointment with an attributed administrative reason.',
    descriptionKey: 'adminx.capability.appointments.cancelAdministratively.description',
    group: 'Scheduling',
  },

  /* ── Communication ──────────────────────────────────────────── */
  {
    id: 'messages.send',
    label: 'Send messages',
    labelKey: 'adminx.capability.messages.send',
    description: 'Participate in conversations from your own account.',
    descriptionKey: 'adminx.capability.messages.send.description',
    group: 'Communication',
  },
  {
    id: 'communications.viewMetadata',
    label: 'View conversation metadata',
    labelKey: 'adminx.capability.communications.viewMetadata',
    description: 'See participants, timestamps, and volume — never message bodies.',
    descriptionKey: 'adminx.capability.communications.viewMetadata.description',
    group: 'Communication',
  },
  {
    id: 'communications.viewContent',
    label: 'Read message content',
    labelKey: 'adminx.capability.communications.viewContent',
    description: 'Open message bodies through the gated, watermarked reader.',
    descriptionKey: 'adminx.capability.communications.viewContent.description',
    group: 'Communication',
    phi: true,
    lockedOff: ['laboratory', 'pharmacy'],
    lockReason: 'Content access is limited to oversight and clinical roles.',
    lockReasonKey: 'adminx.capability.communications.viewContent.lock',
  },
  {
    id: 'communications.resolveFlags',
    label: 'Resolve safety flags',
    labelKey: 'adminx.capability.communications.resolveFlags',
    description: 'Triage and close flagged conversations.',
    descriptionKey: 'adminx.capability.communications.resolveFlags.description',
    group: 'Communication',
  },

  /* ── Administration ─────────────────────────────────────────── */
  {
    id: 'doctors.manage',
    label: 'Manage doctor accounts',
    labelKey: 'adminx.capability.doctors.manage',
    description: 'Create, suspend, and edit doctor accounts.',
    descriptionKey: 'adminx.capability.doctors.manage.description',
    group: 'Administration',
  },
  {
    id: 'doctors.verify',
    label: 'Decide verifications',
    labelKey: 'adminx.capability.doctors.verify',
    description: 'Approve or reject doctor credential submissions.',
    descriptionKey: 'adminx.capability.doctors.verify.description',
    group: 'Administration',
    lockedOff: ['doctor'],
    lockReason: 'Doctors cannot sit on their own verification decisions.',
    lockReasonKey: 'adminx.capability.doctors.verify.lock',
  },
  {
    id: 'patients.manageAccounts',
    label: 'Manage patient accounts',
    labelKey: 'adminx.capability.patients.manageAccounts',
    description: 'Unlock, reset credentials, and deactivate patient accounts.',
    descriptionKey: 'adminx.capability.patients.manageAccounts.description',
    group: 'Administration',
  },
  {
    id: 'roles.manage',
    label: 'Edit roles & permissions',
    labelKey: 'adminx.capability.roles.manage',
    description: 'Change this matrix.',
    descriptionKey: 'adminx.capability.roles.manage.description',
    group: 'Administration',
    lockedOn: ['admin'],
    lockedOff: EVERY_ROLE_BUT_ADMIN,
    lockReason: 'Only administrators may edit the permission matrix.',
    lockReasonKey: 'adminx.capability.roles.manage.lock',
  },
  {
    id: 'settings.manageSystem',
    label: 'Manage system settings',
    labelKey: 'adminx.capability.settings.manageSystem',
    description: 'Change platform-wide configuration and security policy.',
    descriptionKey: 'adminx.capability.settings.manageSystem.description',
    group: 'Administration',
    lockedOn: ['admin'],
    lockedOff: EVERY_ROLE_BUT_ADMIN,
    lockReason: 'Platform configuration is an administrator responsibility.',
    lockReasonKey: 'adminx.capability.settings.manageSystem.lock',
  },
  {
    id: 'integrations.manage',
    label: 'Manage integrations',
    labelKey: 'adminx.capability.integrations.manage',
    description: 'Connect, configure, and disable external services.',
    descriptionKey: 'adminx.capability.integrations.manage.description',
    group: 'Administration',
    lockedOff: EVERY_ROLE_BUT_ADMIN,
    lockReason: 'Integration credentials are administrator-only.',
    lockReasonKey: 'adminx.capability.integrations.manage.lock',
  },

  /* ── Audit ──────────────────────────────────────────────────── */
  {
    id: 'logs.view',
    label: 'View system logs',
    labelKey: 'adminx.capability.logs.view',
    description: 'Open the investigation table of platform events.',
    descriptionKey: 'adminx.capability.logs.view.description',
    group: 'Audit',
    lockedOn: ['admin'],
    lockReason: 'Removing audit visibility from every administrator would blind the platform.',
    lockReasonKey: 'adminx.capability.logs.view.lock',
  },
  {
    id: 'logs.export',
    label: 'Export system logs',
    labelKey: 'adminx.capability.logs.export',
    description: 'Download filtered log selections as CSV or JSON.',
    descriptionKey: 'adminx.capability.logs.export.description',
    group: 'Audit',
  },

  /* ── AI assistant ───────────────────────────────────────────── */
  {
    id: 'ai.use',
    label: 'Use the AI assistant',
    labelKey: 'adminx.capability.ai.use',
    description: 'Access AI drafting and summarization. Output always needs review.',
    descriptionKey: 'adminx.capability.ai.use.description',
    group: 'AI assistant',
  },
];

const CAPABILITY_BY_ID = new Map<string, CapabilityMeta>(
  PERMISSION_CAPABILITIES.map((capability) => [capability.id, capability]),
);

export function findCapability(id: string): CapabilityMeta | undefined {
  return CAPABILITY_BY_ID.get(id);
}

/* ── Matrix ───────────────────────────────────────────────────── */

export type PermissionMatrix = Readonly<Record<PlatformRole, readonly Permission[]>>;

/** The persisted matrix plus the attribution and revision a save needs. */
export interface PermissionMatrixState {
  readonly matrix: PermissionMatrix;
  /** Bumped on every successful save; a stale base revision is a conflict. */
  readonly revision: number;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

/**
 * The seeded baseline. Mirrors the capability bundles the mock auth backend
 * hands out, so the matrix describes the access the app actually grants
 * rather than an aspirational one.
 *
 * Written in reading order and then sorted into catalog order, so the
 * baseline is byte-identical to what `normalizePermissionMatrix` produces —
 * otherwise a round-trip through storage would look like a change.
 */
const SEEDED_MATRIX: PermissionMatrix = {
  admin: [
    'patients.view',
    // The right to elevate, not standing access — see ADM-10.
    'patients.revealIdentity',
    'patients.manageAccounts',
    'appointments.reassign',
    'appointments.cancelAdministratively',
    'messages.send',
    'communications.viewMetadata',
    'communications.viewContent',
    'communications.resolveFlags',
    'doctors.manage',
    'doctors.verify',
    'roles.manage',
    'settings.manageSystem',
    'integrations.manage',
    'logs.view',
    'logs.export',
  ],
  doctor: [
    'patients.view',
    'patients.revealIdentity',
    'records.view',
    'records.edit',
    'prescriptions.create',
    'labs.review',
    'appointments.manageOwn',
    'messages.send',
    'communications.viewMetadata',
    'ai.use',
  ],
  reception: [
    'patients.view',
    'appointments.manageOwn',
    'appointments.reassign',
    'messages.send',
    'communications.viewMetadata',
  ],
  laboratory: ['patients.view', 'records.view', 'labs.review', 'messages.send'],
  pharmacy: ['patients.view', 'messages.send'],
};

export const DEFAULT_PERMISSION_MATRIX: PermissionMatrix = Object.fromEntries(
  PLATFORM_ROLES.map((role) => [role, orderCapabilities(SEEDED_MATRIX[role])] as const),
) as PermissionMatrix;

export const DEFAULT_PERMISSION_STATE: PermissionMatrixState = {
  matrix: DEFAULT_PERMISSION_MATRIX,
  revision: 1,
  updatedAt: '2026-07-01T09:00:00Z',
  updatedBy: 'Platform baseline',
};

export function hasCapability(
  matrix: PermissionMatrix,
  role: PlatformRole,
  capability: Permission,
): boolean {
  return matrix[role].includes(capability);
}

/**
 * Returns the matrix with one cell set. A locked cell is returned unchanged —
 * the safety rules hold even if a caller ignores the disabled control.
 */
export function setCapability(
  matrix: PermissionMatrix,
  role: PlatformRole,
  capability: Permission,
  granted: boolean,
): PermissionMatrix {
  if (lockOf(capability, role) !== null) return matrix;
  const held = matrix[role];
  if (held.includes(capability) === granted) return matrix;
  return {
    ...matrix,
    [role]: granted
      ? orderCapabilities([...held, capability])
      : held.filter((id) => id !== capability),
  };
}

function orderCapabilities(ids: readonly Permission[]): readonly Permission[] {
  const order = PERMISSION_CAPABILITIES.map((capability) => capability.id);
  return [...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/* ── Safety rules ─────────────────────────────────────────────── */

export type CellLock = {
  readonly value: boolean;
  readonly reason: string;
  readonly reasonKey: MessageKey;
};

/** The lock on one cell, or null when the administrator may move it. */
export function lockOf(capability: Permission, role: PlatformRole): CellLock | null {
  const meta = CAPABILITY_BY_ID.get(capability);
  if (!meta) return null;
  const reason = meta.lockReason ?? 'This cell is fixed by platform policy.';
  const reasonKey = meta.lockReasonKey ?? 'adminx.lock.fallback';
  if (meta.lockedOn?.includes(role)) {
    return { value: true, reason, reasonKey };
  }
  if (meta.lockedOff?.includes(role)) {
    return { value: false, reason, reasonKey };
  }
  return null;
}

/**
 * Capabilities no role would hold. Saving one of these would leave the
 * platform with a feature nobody can reach, so it blocks the save.
 */
export function orphanedCapabilities(matrix: PermissionMatrix): readonly CapabilityMeta[] {
  return PERMISSION_CAPABILITIES.filter(
    (capability) =>
      capability.mayBeUnheld !== true &&
      PLATFORM_ROLES.every((role) => !matrix[role].includes(capability.id)),
  );
}

/**
 * Repairs any matrix — a stored document from an older capability set, a
 * hand-edited one, or junk — into a valid one: known ids only, locks applied.
 */
export function normalizePermissionMatrix(input: unknown): PermissionMatrix {
  const source =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};

  const entries = PLATFORM_ROLES.map((role) => {
    const raw = source[role];
    const stored: readonly Permission[] = Array.isArray(raw)
      ? raw.filter((id): id is Permission => typeof id === 'string' && CAPABILITY_BY_ID.has(id))
      : DEFAULT_PERMISSION_MATRIX[role];

    const held = new Set<Permission>(stored);
    for (const capability of PERMISSION_CAPABILITIES) {
      const lock = lockOf(capability.id, role);
      if (lock === null) continue;
      if (lock.value) held.add(capability.id);
      else held.delete(capability.id);
    }
    return [role, orderCapabilities([...held])] as const;
  });

  return Object.fromEntries(entries) as PermissionMatrix;
}

export function normalizePermissionState(input: unknown): PermissionMatrixState {
  if (typeof input !== 'object' || input === null) return DEFAULT_PERMISSION_STATE;
  const stored = input as Partial<PermissionMatrixState>;
  return {
    matrix: normalizePermissionMatrix(stored.matrix),
    revision:
      typeof stored.revision === 'number' ? stored.revision : DEFAULT_PERMISSION_STATE.revision,
    updatedAt:
      typeof stored.updatedAt === 'string' ? stored.updatedAt : DEFAULT_PERMISSION_STATE.updatedAt,
    updatedBy:
      typeof stored.updatedBy === 'string' ? stored.updatedBy : DEFAULT_PERMISSION_STATE.updatedBy,
  };
}

/* ── Diff & preview ───────────────────────────────────────────── */

export interface PermissionChange {
  readonly role: PlatformRole;
  readonly capability: CapabilityMeta;
  /** The value the draft would save. */
  readonly next: boolean;
}

/** Every cell that differs, in matrix reading order (group → capability → role). */
export function diffMatrix(base: PermissionMatrix, draft: PermissionMatrix): PermissionChange[] {
  const changes: PermissionChange[] = [];
  for (const capability of PERMISSION_CAPABILITIES) {
    for (const role of PLATFORM_ROLES) {
      const before = base[role].includes(capability.id);
      const after = draft[role].includes(capability.id);
      if (before !== after) changes.push({ role, capability, next: after });
    }
  }
  return changes;
}

export interface AffectedRole {
  readonly role: PlatformRole;
  readonly grants: number;
  readonly revokes: number;
  readonly users: number;
}

export interface AffectedPreview {
  readonly roles: readonly AffectedRole[];
  /** Distinct active accounts across every changed role. */
  readonly users: number;
  readonly phiGrants: readonly PermissionChange[];
}

export interface RoleHolder {
  readonly id: string;
  readonly role: PlatformRole;
  readonly active: boolean;
}

/**
 * Who a pending change set would actually reach. Only active accounts are
 * counted — a deactivated account cannot exercise a capability, and an
 * inflated number is worse than no number on a confirmation screen.
 */
export function previewAffected(
  changes: readonly PermissionChange[],
  holders: readonly RoleHolder[],
): AffectedPreview {
  const counts = Object.fromEntries(
    PLATFORM_ROLES.map((role) => [
      role,
      holders.filter((holder) => holder.role === role && holder.active).length,
    ]),
  ) as Record<PlatformRole, number>;
  return previewAffectedByCounts(changes, counts);
}

/**
 * The same preview from per-role counts of active accounts — what the live
 * API serves (`GET /roles`'s `activeMembers`) instead of the accounts
 * themselves. Each account holds one role, so the per-role counts add up
 * to the distinct total.
 */
export function previewAffectedByCounts(
  changes: readonly PermissionChange[],
  activeByRole: Readonly<Record<PlatformRole, number>>,
): AffectedPreview {
  const roles = PLATFORM_ROLES.map((role) => {
    const forRole = changes.filter((change) => change.role === role);
    return {
      role,
      grants: forRole.filter((change) => change.next).length,
      revokes: forRole.filter((change) => !change.next).length,
      users: activeByRole[role],
    };
  }).filter((entry) => entry.grants + entry.revokes > 0);

  return {
    roles,
    users: roles.reduce((total, entry) => total + entry.users, 0),
    phiGrants: changes.filter((change) => change.next && change.capability.phi === true),
  };
}

/**
 * A proposed matrix as the review dialog shows it — API §15.3's dry run.
 *
 * `changes` are the cells that would really move once locks are applied,
 * which can be fewer than the cells the editor shows as changed; `orphaned`
 * are the capabilities no role would hold, which the save refuses.
 */
export interface MatrixPreview extends AffectedPreview {
  readonly changes: readonly PermissionChange[];
  readonly orphaned: readonly CapabilityMeta[];
}

/** The dry run computed here, for an adapter that has no server to ask. */
export function localMatrixPreview(
  base: PermissionMatrix,
  proposed: PermissionMatrix,
  activeByRole: Readonly<Record<PlatformRole, number>>,
): MatrixPreview {
  const normalized = normalizePermissionMatrix(proposed);
  const changes = diffMatrix(base, normalized);
  return {
    ...previewAffectedByCounts(changes, activeByRole),
    changes,
    orphaned: orphanedCapabilities(normalized),
  };
}

/* ── Concurrent-edit merge (UX §3.9 "save conflicts") ─────────── */

export class PermissionConflictError extends Error {
  readonly current: PermissionMatrixState;

  constructor(current: PermissionMatrixState) {
    super('The permission matrix changed since this editor was opened.');
    this.name = 'PermissionConflictError';
    this.current = current;
  }
}

export function isPermissionConflict(error: unknown): error is PermissionConflictError {
  return error instanceof PermissionConflictError;
}
