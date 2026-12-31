/** Synthetic data for the CLI failure fixtures: the handle, name and address are invented. */
export const HANDLE = 'PT-7K2M9Q45';
export const PRISMA_TEXT = 'Synthetic Testname';
export const EMAIL = 'synthetic.person@example.test';

export class PrismaClientKnownRequestError extends Error {
  readonly code = 'P2002';
  readonly meta = {
    modelName: 'Patient',
    driverAdapterError: { cause: { detail: `Key (public_id)=(${HANDLE}) already exists.` } },
  };

  constructor() {
    super(`Unique constraint failed: Failing row contains (${PRISMA_TEXT}, ${HANDLE}, ${EMAIL})`);
    this.name = 'PrismaClientKnownRequestError';
  }
}
