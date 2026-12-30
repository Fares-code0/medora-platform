import { expect, it } from 'vitest';

import { OFFERED_SETTINGS_PANELS, SETTINGS_PANELS } from './admin-settings.types';

// The live build's shorter list is asserted in `live-posture.test.tsx`.
it('offers every settings panel in the demo build', () => {
  expect(OFFERED_SETTINGS_PANELS).toEqual(SETTINGS_PANELS);
  expect(SETTINGS_PANELS).toHaveLength(17);
});
