import type { MessageKey } from '@/i18n';

import type { MedicationCategory, MedicationForm, MedicationRoute } from './types';

/**
 * Labels for the closed medication lists. The value itself is what the server
 * sends and what filters, exports and the safety screen compare, so only what
 * is drawn goes through these keys.
 */
export const MEDICATION_CATEGORY_KEY: Readonly<Record<MedicationCategory, MessageKey>> = {
  Antibiotics: 'pharmacy.category.antibiotics',
  Analgesics: 'pharmacy.category.analgesics',
  Antihypertensives: 'pharmacy.category.antihypertensives',
  Antidiabetics: 'pharmacy.category.antidiabetics',
  'Lipid-lowering': 'pharmacy.category.lipidLowering',
  Anticoagulants: 'pharmacy.category.anticoagulants',
  Corticosteroids: 'pharmacy.category.corticosteroids',
  Bronchodilators: 'pharmacy.category.bronchodilators',
  Psychiatric: 'pharmacy.category.psychiatric',
  Gastrointestinal: 'pharmacy.category.gastrointestinal',
  Opioids: 'pharmacy.category.opioids',
  Thyroid: 'pharmacy.category.thyroid',
};

export const MEDICATION_FORM_KEY: Readonly<Record<MedicationForm, MessageKey>> = {
  Tablet: 'pharmacy.form.tablet',
  Capsule: 'pharmacy.form.capsule',
  Syrup: 'pharmacy.form.syrup',
  Injection: 'pharmacy.form.injection',
  Inhaler: 'pharmacy.form.inhaler',
  Cream: 'pharmacy.form.cream',
  Drops: 'pharmacy.form.drops',
  Patch: 'pharmacy.form.patch',
};

export const MEDICATION_ROUTE_KEY: Readonly<Record<MedicationRoute, MessageKey>> = {
  Oral: 'pharmacy.route.oral',
  Intravenous: 'pharmacy.route.intravenous',
  Intramuscular: 'pharmacy.route.intramuscular',
  Subcutaneous: 'pharmacy.route.subcutaneous',
  Topical: 'pharmacy.route.topical',
  Inhalation: 'pharmacy.route.inhalation',
  Ophthalmic: 'pharmacy.route.ophthalmic',
  Transdermal: 'pharmacy.route.transdermal',
};
