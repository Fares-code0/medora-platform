/**
 * The patient's own lab orders, status columns only (contract §4).
 *
 * Read from the view `patient_lab_order_status` (#236): scope `patient` cannot
 * read `lab_orders` itself, so `clinical_indication`, `interpretation`,
 * `has_critical_result` and the reviewer cannot reach the wire by a later
 * change here. The view also leaves out deleted rows and rows of no hospital
 * (#17).
 */

import { Injectable } from '@nestjs/common';

import {
  countPatientLabOrders,
  type PatientLabOrderStatus,
  patientLabOrders,
  PrismaService,
} from '../../../shared/database';

@Injectable()
export class PatientLabStatusRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** `patientPublicId` is the `PT-…` handle `PatientSelfScopeService` resolves. */
  async page(
    patientPublicId: string,
    page: number,
    pageSize: number,
  ): Promise<{ rows: readonly PatientLabOrderStatus[]; totalItems: number }> {
    const [rows, totalItems] = await Promise.all([
      patientLabOrders(this.prisma, patientPublicId, { skip: (page - 1) * pageSize, take: pageSize }),
      countPatientLabOrders(this.prisma, patientPublicId),
    ]);
    return { rows, totalItems };
  }

  /** Hospital names for a page — the directory every scope may read. */
  async hospitalNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.db.hospital.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((row) => [row.id, row.name]));
  }
}
