import {
  Ban,
  CheckCircle2,
  FlaskConical,
  Microscope,
  Stethoscope,
  TestTube,
  Truck,
  type LucideIcon,
} from 'lucide-react';

import type {
  LabSpecimenCondition,
  LabSpecimenType,
  LabTestCategory,
  LabTimelineKind,
} from '@/features/shared-domain/lab-studies';
import type { MessageKey } from '@/i18n';

/**
 * Laboratory presentation model.
 *
 * **The model itself moved to `shared-domain/lab-studies` in D-05**, together
 * with the StatusBadge meta maps, because the patient profile's "Lab results"
 * tab lists the same orders and §3.4 forbids it importing this feature. Two
 * copies of the status mapping is how that tab ends up calling an order
 * "Processing" that this screen calls "Collected".
 *
 * What remains here is the one map that is genuinely this feature's own: the
 * timeline icons, which bind the model to `lucide-react` and which only the
 * labs detail page draws.
 *
 * Everything from the shared model is re-exported below, so the 36 modules
 * that import `model/types` did not change, and a reader following an import
 * still lands somewhere that names the whole model.
 */

export * from '@/features/shared-domain/lab-studies';

export const LAB_TIMELINE_META: Record<
  LabTimelineKind,
  { readonly labelKey: MessageKey; readonly icon: LucideIcon }
> = {
  ordered: { labelKey: 'labs.timeline.ordered', icon: Stethoscope },
  collected: { labelKey: 'labs.timeline.collected', icon: TestTube },
  received: { labelKey: 'labs.timeline.received', icon: Truck },
  processing: { labelKey: 'labs.timeline.processing', icon: FlaskConical },
  resulted: { labelKey: 'labs.timeline.resulted', icon: Microscope },
  verified: { labelKey: 'labs.timeline.verified', icon: CheckCircle2 },
  cancelled: { labelKey: 'labs.timeline.cancelled', icon: Ban },
};

/*
 * The closed vocabularies the API sends as English words. The value stays the
 * filter and wire value; these are only how it is shown.
 */
export const LAB_CATEGORY_KEYS: Record<LabTestCategory, MessageKey> = {
  Hematology: 'labs.category.hematology',
  Chemistry: 'labs.category.chemistry',
  Microbiology: 'labs.category.microbiology',
  Immunology: 'labs.category.immunology',
  Pathology: 'labs.category.pathology',
  Urinalysis: 'labs.category.urinalysis',
  Hormones: 'labs.category.hormones',
  'Blood Bank': 'labs.category.bloodBank',
};

export const LAB_SPECIMEN_TYPE_KEYS: Record<LabSpecimenType, MessageKey> = {
  Serum: 'labs.specimenType.serum',
  Plasma: 'labs.specimenType.plasma',
  'Whole blood': 'labs.specimenType.wholeBlood',
  Urine: 'labs.specimenType.urine',
  Swab: 'labs.specimenType.swab',
  'Tissue biopsy': 'labs.specimenType.tissueBiopsy',
  Stool: 'labs.specimenType.stool',
  Sputum: 'labs.specimenType.sputum',
  CSF: 'labs.specimenType.csf',
};

export const LAB_SPECIMEN_CONDITION_KEYS: Record<LabSpecimenCondition, MessageKey> = {
  Acceptable: 'labs.specimenCondition.acceptable',
  Hemolyzed: 'labs.specimenCondition.hemolyzed',
  Clotted: 'labs.specimenCondition.clotted',
  'Insufficient volume': 'labs.specimenCondition.insufficient',
};
