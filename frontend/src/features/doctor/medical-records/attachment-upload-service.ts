import { selectService } from '@/api/seam';

import { httpAttachmentUploadService } from './http/http-attachment-upload-service';
import { unconfiguredAttachmentUploadService } from './mock/unconfigured-attachment-upload-service';
import type { AttachmentUploadService } from './model/attachment-upload-service';

/** The attachment-upload seam's selection point (see `service.ts`). */
export const attachmentUploadService: AttachmentUploadService = selectService({
  mock: unconfiguredAttachmentUploadService,
  http: httpAttachmentUploadService,
});
