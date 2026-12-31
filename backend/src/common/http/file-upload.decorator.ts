import { applyDecorators, SetMetadata, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';

/** Metadata key holding the multipart field name a route reads its file from. */
export const FILE_UPLOAD_FIELD_METADATA = 'medora:file-upload-field';

/**
 * Browsers and mobile clients send a part's file name as UTF-8 without naming
 * the charset, and multer's default reads it as latin1. Nest passes the option
 * through but does not declare it, hence the intersection.
 */
const UPLOAD_OPTIONS: MulterOptions & { readonly defParamCharset: string } = {
  defParamCharset: 'utf8',
};

/**
 * A single-file multipart upload read from `field`.
 *
 * `UseInterceptors(FileInterceptor(field))`, plus the field name
 * recorded as metadata. The interceptor keeps the name in a closure, so
 * without this the OpenAPI generator could not see that the route is
 * multipart, or which part carries the bytes, and documented it as JSON.
 */
export function FileUpload(field: string): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(FILE_UPLOAD_FIELD_METADATA, field),
    UseInterceptors(FileInterceptor(field, UPLOAD_OPTIONS)),
  );
}
