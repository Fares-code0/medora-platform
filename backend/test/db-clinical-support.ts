/**
 * Shared plumbing for the `db-clinical-*` specs (WS-D): an owner connection
 * that writes fixtures (Row-Level Security exempts the owner by design), and
 * a real LOGIN runtime role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS, owns
 * nothing) that runs every assertion with transaction-local tenant context,
 * exactly as the application does.
 *
 * The role name comes from `E2E_CLINICAL_RUNTIME_ROLE` so parallel agents or
 * CI jobs on one cluster do not collide; each spec file passes its own suffix.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';

import { contextStatement } from './support/context-key';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import type { TenantScope } from '../src/shared/database/tenant-context';

export interface TenantContext {
  readonly scope?: string;
  readonly hospitalId?: string;
  readonly userId?: string;
  readonly patientId?: string;
}

export interface ClinicalDb {
  readonly owner: Client;
  /** Runs `work` in one runtime-role transaction with `context` set. */
  as<T>(context: TenantContext, work: (client: PoolClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openClinicalDb(suffix: string): Promise<ClinicalDb> {
  const ownerUrl = process.env['DATABASE_URL'] ?? '';
  const role = `${process.env['E2E_CLINICAL_RUNTIME_ROLE'] ?? 'medora_runtime_clinical_e2e'}_${suffix}`;
  const password = `rt_${randomUUID().replace(/-/g, '')}`;

  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(join(__dirname, '../prisma/roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', role)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${role} LOGIN PASSWORD '${password}'`);
  });

  const url = new URL(ownerUrl);
  url.username = role;
  url.password = password;
  url.searchParams.delete('schema');
  const pool = new Pool({ connectionString: url.toString(), max: 2 });

  return {
    owner,
    async as<T>(context: TenantContext, work: (client: PoolClient) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // D-01: the application's signed context statement.
        const signed = contextStatement({
          scope: (context.scope ?? '') as TenantScope,
          hospitalId: context.hospitalId,
          userId: context.userId,
          patientId: context.patientId,
        });
        await client.query(signed.text, signed.values);
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      await pool.end();
      await withRoleProvisioningLock(owner, async () => {
        await applyRoleStatement(owner, `DROP OWNED BY ${role}`).catch(() => undefined);
        await owner.query(`DROP ROLE IF EXISTS ${role}`);
      });
      await owner.end();
    },
  };
}

/** The minimal clinical world: hospitals, a patient with records, doctors employed. */
export interface ClinicalWorld {
  readonly tag: string;
  readonly hospitals: readonly string[];
  readonly patient: string;
  /** Hospital Medical Record per hospital, same order as `hospitals`. */
  readonly records: readonly string[];
  readonly users: readonly string[];
  readonly doctors: readonly { readonly id: string; readonly employment: string; readonly hospital: string }[];
}

/**
 * Seeds `hospitalCount` hospitals, one patient holding a record at each, and
 * one doctor per entry of `doctorHospitals` (an index into the hospitals),
 * employed there.
 */
export async function seedClinicalWorld(
  owner: Client,
  hospitalCount: number,
  doctorHospitals: readonly number[],
): Promise<ClinicalWorld> {
  const tag = randomUUID().slice(0, 8);
  const hospitals = Array.from({ length: hospitalCount }, () => randomUUID());
  const patient = randomUUID();
  for (const [index, hospital] of hospitals.entries()) {
    await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`, [
      hospital,
      `hsp_wsd_${tag}_${index}`,
      `WSD Hospital ${index} ${tag}`,
    ]);
  }
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
     VALUES ($1, $2, $3, 'Clinical Probe', '1980-01-01', 'female', 'O+', '+1 555 000 0101', now())`,
    [patient, `PT-WSD${tag}`, `MRN-WSD-${tag}`],
  );
  const records: string[] = [];
  for (const hospital of hospitals) {
    const record = randomUUID();
    await owner.query(
      `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
      [record, patient, hospital],
    );
    records.push(record);
  }
  const users: string[] = [];
  const doctors: { id: string; employment: string; hospital: string }[] = [];
  for (const [index, at] of doctorHospitals.entries()) {
    const user = randomUUID();
    const doctor = randomUUID();
    const employment = randomUUID();
    const hospital = hospitals[at] ?? '';
    await owner.query(
      `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                          terms_accepted_at, privacy_accepted_at, updated_at)
       SELECT $1, $2, 'Clinical', 'Probe', 'Clinical Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
         FROM roles r WHERE r.code = 'doctor'`,
      [user, `usr_wsd_${tag}_${index}`, `doc${index}.${tag}@db-clinical.e2e.test`],
    );
    await owner.query(
      `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
       VALUES ($1, $2, $3, 'GP', $4, $5, '+1 555 000 0002', now())`,
      [doctor, user, `Doctor ${index} ${tag}`, `LIC-WSD-${tag}-${index}`, `doc${index}.${tag}@db-clinical.e2e.test`],
    );
    await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
      employment,
      doctor,
      hospital,
    ]);
    users.push(user);
    doctors.push({ id: doctor, employment, hospital });
  }
  return { tag, hospitals, patient, records, users, doctors };
}

/** Removes a world seeded by `seedClinicalWorld` and the given extra rows first. */
export async function dropClinicalWorld(owner: Client, world: ClinicalWorld): Promise<void> {
  await owner.query('DELETE FROM patient_doctor_assignments WHERE patient_id = $1', [world.patient]);
  await owner.query('DELETE FROM doctor_employments WHERE doctor_id = ANY($1::uuid[])', [world.doctors.map((d) => d.id)]);
  await owner.query('DELETE FROM doctors WHERE id = ANY($1::uuid[])', [world.doctors.map((d) => d.id)]);
  await owner.query('DELETE FROM hospital_medical_records WHERE patient_id = $1', [world.patient]);
  await owner.query('DELETE FROM patients WHERE id = $1', [world.patient]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [world.users]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [world.hospitals]);
}
