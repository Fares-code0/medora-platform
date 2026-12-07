import { selectService } from '@/api/seam';

import { fixtureDiscoveryService } from './fixtures/discovery-fixtures';
import { httpDiscoveryService } from './http-discovery-service';
import type { DiscoveryService } from './model';

export const discoveryService: DiscoveryService = selectService({
  fixture: fixtureDiscoveryService,
  http: httpDiscoveryService,
});
