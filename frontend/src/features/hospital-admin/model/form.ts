import { isUsableTimeZone, type MessageKey } from '@/i18n';

import type {
  InputOf,
  ClinicInput,
  Department,
  DepartmentInput,
  EntityKind,
  HospitalLocation,
  LocationInput,
  Clinic,
} from './types';

/**
 * Form drafts and their checks for the three hospital-tier collections
 * (#120). The limits are the server's (`hospital-admin.schema.ts`), checked
 * here first so a typo is caught before a round trip; the server checks
 * again and its 422 is shown on the same fields.
 *
 * Drafts are strings, as typed. An optional text field left blank is sent
 * as `null` (cleared), never as an empty string the server would refuse.
 */

export interface ClinicDraft {
  name: string;
}

export interface LocationDraft {
  name: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  region: string;
  postalCode: string;
  countryCode: string;
  latitude: string;
  longitude: string;
  timezone: string;
}

export interface DepartmentDraft {
  name: string;
  description: string;
  /** Blank for a department linked to none. */
  catalogueDepartmentId: string;
}

export interface DraftOf {
  readonly clinics: ClinicDraft;
  readonly locations: LocationDraft;
  readonly departments: DepartmentDraft;
}

export type DraftErrors<D> = Partial<Record<keyof D, MessageKey>>;

const NAME_MAX: { readonly [K in EntityKind]: number } = {
  clinics: 120,
  locations: 120,
  departments: 80,
};

export function emptyDraft<K extends EntityKind>(kind: K): DraftOf[K] {
  const drafts: DraftOf = {
    clinics: { name: '' },
    locations: {
      name: '',
      addressLine1: '',
      addressLine2: '',
      city: '',
      region: '',
      postalCode: '',
      countryCode: '',
      latitude: '',
      longitude: '',
      timezone: '',
    },
    departments: { name: '', description: '', catalogueDepartmentId: '' },
  };
  return drafts[kind];
}

const text = (value: string | null): string => value ?? '';
const coordinate = (value: number | null): string => (value === null ? '' : String(value));

export function draftFromClinic(clinic: Clinic): ClinicDraft {
  return { name: clinic.name };
}

export function draftFromLocation(location: HospitalLocation): LocationDraft {
  return {
    name: location.name,
    addressLine1: location.addressLine1,
    addressLine2: text(location.addressLine2),
    city: location.city,
    region: text(location.region),
    postalCode: text(location.postalCode),
    countryCode: location.countryCode,
    latitude: coordinate(location.latitude),
    longitude: coordinate(location.longitude),
    timezone: text(location.timezone),
  };
}

export function draftFromDepartment(department: Department): DepartmentDraft {
  return {
    name: department.name,
    description: department.description,
    catalogueDepartmentId: text(department.catalogueDepartmentId),
  };
}

function checkName(value: string, max: number): MessageKey | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return 'hospitalAdmin.form.required';
  if (trimmed.length < 2) return 'hospitalAdmin.form.nameTooShort';
  if (trimmed.length > max) return 'hospitalAdmin.form.tooLong';
  return undefined;
}

function checkLength(value: string, max: number, required: boolean): MessageKey | undefined {
  const trimmed = value.trim();
  if (required && trimmed === '') return 'hospitalAdmin.form.required';
  if (trimmed.length > max) return 'hospitalAdmin.form.tooLong';
  return undefined;
}

function parseCoordinate(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const number = Number(trimmed);
  return Number.isFinite(number) ? number : Number.NaN;
}

function withoutUndefined<D>(errors: {
  readonly [Field in keyof D]?: MessageKey | undefined;
}): DraftErrors<D> {
  return Object.fromEntries(
    Object.entries(errors).filter(([, value]) => value !== undefined),
  ) as DraftErrors<D>;
}

export function validateClinic(draft: ClinicDraft): DraftErrors<ClinicDraft> {
  return withoutUndefined<ClinicDraft>({ name: checkName(draft.name, NAME_MAX.clinics) });
}

export function validateDepartment(
  draft: Pick<DepartmentDraft, 'name' | 'description'>,
): DraftErrors<DepartmentDraft> {
  return withoutUndefined<DepartmentDraft>({
    name: checkName(draft.name, NAME_MAX.departments),
    description: checkLength(draft.description, 300, false),
  });
}

export function validateLocation(draft: LocationDraft): DraftErrors<LocationDraft> {
  const latitude = parseCoordinate(draft.latitude);
  const longitude = parseCoordinate(draft.longitude);
  const timezone = draft.timezone.trim();

  let latitudeError: MessageKey | undefined;
  let longitudeError: MessageKey | undefined;
  if ((latitude === null) !== (longitude === null)) {
    // The server sets the pair together or not at all.
    latitudeError = 'hospitalAdmin.form.coordinatesTogether';
  } else {
    if (latitude !== null && !(latitude >= -90 && latitude <= 90)) {
      latitudeError = 'hospitalAdmin.form.latitudeRange';
    }
    if (longitude !== null && !(longitude >= -180 && longitude <= 180)) {
      longitudeError = 'hospitalAdmin.form.longitudeRange';
    }
  }

  return withoutUndefined<LocationDraft>({
    name: checkName(draft.name, NAME_MAX.locations),
    addressLine1: checkLength(draft.addressLine1, 200, true),
    addressLine2: checkLength(draft.addressLine2, 200, false),
    city: checkLength(draft.city, 120, true),
    region: checkLength(draft.region, 120, false),
    postalCode: checkLength(draft.postalCode, 24, false),
    countryCode: /^[A-Za-z]{2}$/.test(draft.countryCode.trim())
      ? undefined
      : 'hospitalAdmin.form.countryCode',
    latitude: latitudeError,
    longitude: longitudeError,
    timezone:
      timezone === '' || isUsableTimeZone(timezone) ? undefined : 'hospitalAdmin.form.timezone',
  });
}

const optional = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

export function clinicInput(draft: ClinicDraft): ClinicInput {
  return { name: draft.name.trim() };
}

export function departmentInput(draft: DepartmentDraft): DepartmentInput {
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    catalogueDepartmentId: optional(draft.catalogueDepartmentId),
  };
}

/** Only called on a draft `validateLocation` passed. */
export function locationInput(draft: LocationDraft): LocationInput {
  return {
    name: draft.name.trim(),
    addressLine1: draft.addressLine1.trim(),
    addressLine2: optional(draft.addressLine2),
    city: draft.city.trim(),
    region: optional(draft.region),
    postalCode: optional(draft.postalCode),
    countryCode: draft.countryCode.trim().toUpperCase(),
    latitude: parseCoordinate(draft.latitude),
    longitude: parseCoordinate(draft.longitude),
    timezone: optional(draft.timezone),
  };
}

/**
 * An edit's body: only what the user changed since the form opened, so a save
 * never puts back a value someone else has changed meanwhile, nor resends one
 * the server would now refuse (a link to an entry that has left the
 * catalogue). Every update route takes a partial body but refuses an empty
 * one, so an empty result means there is nothing to send.
 *
 * `attempted` names the fields of an earlier save whose answer was lost. The
 * server may have stored them, so they are sent again even when they are back
 * to what they were.
 */
export function toChanges<K extends EntityKind>(
  kind: K,
  draft: DraftOf[K],
  opened: DraftOf[K],
  attempted: ReadonlySet<string> = new Set(),
): Partial<InputOf[K]> {
  const now = Object.entries(toInput(kind, draft));
  const before = new Map(Object.entries(toInput(kind, opened)));
  const changed = new Set(
    now
      .filter(([field, value]) => value !== before.get(field) || attempted.has(field))
      .map(([field]) => field),
  );
  // Half a coordinate pair is refused, so the two travel together.
  if (changed.has('latitude') || changed.has('longitude')) {
    changed.add('latitude').add('longitude');
  }
  return Object.fromEntries(now.filter(([field]) => changed.has(field))) as Partial<InputOf[K]>;
}

/** The request body for a draft that passed its check. */
export function toInput<K extends EntityKind>(kind: K, draft: DraftOf[K]): InputOf[K] {
  if (kind === 'clinics') return clinicInput(draft) as InputOf[K];
  if (kind === 'locations') return locationInput(draft as DraftOf['locations']) as InputOf[K];
  return departmentInput(draft as DraftOf['departments']) as InputOf[K];
}
