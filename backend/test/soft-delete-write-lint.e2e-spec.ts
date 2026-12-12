import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import { Prisma } from '../src/generated/prisma/client';
import {
  delegateName,
  softDeletedModelNames,
} from '../eslint-rules/soft-delete-model-names.mjs';
import rule from '../eslint-rules/soft-delete-write-where.mjs';

/**
 * The #280 regression guard, tested without linting the code base.
 *
 * The rule's model list is read from `prisma/schema/*.prisma`; this proves it
 * agrees with the generated client's own metadata, so a model added to the
 * schema is covered by the rule with no edit anywhere.
 */
RuleTester.describe = describe;
RuleTester.it = it;

describe('soft-deleted model list (#280)', () => {
  it('equals the models the generated client says carry deletedAt', () => {
    // `<Model>ScalarFieldEnum` lists a model's columns, straight from the
    // generated client — a source independent of the schema text the rule parses.
    const scalarFields = Prisma as unknown as Record<string, Record<string, string> | undefined>;
    const fromClient = Object.values(Prisma.ModelName)
      .filter((model) => scalarFields[`${model}ScalarFieldEnum`]?.['deletedAt'] !== undefined)
      .sort();

    expect(softDeletedModelNames()).toEqual(fromClient);
    expect(fromClient.length).toBeGreaterThan(40);
  });

  it('names the delegate the way the client does', () => {
    expect(delegateName('PatientAllergy')).toBe('patientAllergy');
    expect(delegateName('AiConversation')).toBe('aiConversation');
  });
});

const tester = new RuleTester({ languageOptions: { ecmaVersion: 2022, sourceType: 'module' } });
const error = (delegate: string, method: string) => ({
  messageId: 'missingDeletedAt' as const,
  data: { delegate, method },
});

tester.run('local/soft-delete-write-where', rule, {
  valid: [
    // names deletedAt, however it is spelled
    'this.prisma.db.patientAllergy.updateMany({ where: { id, deletedAt: null }, data: {} });',
    'tx.patient.update({ where: { id, deletedAt: null }, data: {} });',
    'tx.file.updateMany({ where: { id, deletedAt: { not: null } }, data: {} });',
    'tx.file.updateMany({ where: { id, ...ONLY_DELETED }, data: {} });',
    'tx.recordNote.deleteMany({ where: { AND: [{ recordId }, { deletedAt: null }] } });',
    // a model without soft delete is out of scope
    'tx.session.updateMany({ where: { userId, revokedAt: null }, data: {} });',
    'tx.userCredential.update({ where: { userId }, data: {} });',
    // reads and creates are the extension's job or not at issue
    'tx.patient.findMany({ where: { id } });',
    'tx.patient.create({ data: {} });',
    // `deletedAt` only in `data` is the soft delete itself, still needs the where
    'tx.patient.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });',
    // a spread of a same-file object that names deletedAt
    'const LIVE = { deletedAt: null }; tx.aiConversation.updateMany({ where: { ...LIVE, id }, data: {} });',
    // not a delegate call
    'service.update({ where: { id } });',
    'patients.update({ where: { id } });',
  ],
  invalid: [
    {
      code: 'tx.patientAllergy.updateMany({ where: { id }, data: {} });',
      errors: [error('patientAllergy', 'updateMany')],
    },
    {
      code: 'this.prisma.db.patientNote.deleteMany({ where: { id } });',
      errors: [error('patientNote', 'deleteMany')],
    },
    {
      code: 'tx.doctor.update({ where: { id }, data: {} });',
      errors: [error('doctor', 'update')],
    },
    {
      code: 'tx.user.delete({ where: { id } });',
      errors: [error('user', 'delete')],
    },
    {
      code: 'tx.labResult.upsert({ where: { id }, create: {}, update: {} });',
      errors: [error('labResult', 'upsert')],
    },
    {
      // deletedAt written in `data` is not a filter on the where
      code: 'tx.patient.updateMany({ where: { id }, data: { deletedAt: new Date() } });',
      errors: [error('patient', 'updateMany')],
    },
    {
      // a where the rule cannot read is reported, not guessed at
      code: 'tx.patient.updateMany({ where, data: {} });',
      errors: [error('patient', 'updateMany')],
    },
    {
      code: 'tx.patient.updateMany(args);',
      errors: [error('patient', 'updateMany')],
    },
    {
      // a spread the rule cannot resolve to an object that names deletedAt
      code: 'const LIVE = { active: true }; tx.room.updateMany({ where: { ...LIVE, id }, data: {} });',
      errors: [error('room', 'updateMany')],
    },
    {
      code: 'tx.room.updateMany({ where: { ...importedLive, id }, data: {} });',
      errors: [error('room', 'updateMany')],
    },
    {
      code: 'tx.room.updateMany({ data: {} });',
      errors: [error('room', 'updateMany')],
    },
    {
      code: 'tx.room.updateMany({ where: { id }, data: { deletedAt: null } });',
      errors: [error('room', 'updateMany')],
    },
  ],
});

new RuleTester({ languageOptions: { ecmaVersion: 2022 } }).run(
  'local/soft-delete-write-where (models option)',
  rule,
  {
    valid: [{ code: 'tx.patient.update({ where: { id } });', options: [{ models: ['Room'] }] }],
    invalid: [
      {
        code: 'tx.room.update({ where: { id } });',
        options: [{ models: ['Room'] }],
        errors: [error('room', 'update')],
      },
    ],
  },
);

// `const LIVE = { deletedAt: null } as const` is how the ai repositories spell
// their live filter; the wrapper must not hide the literal from the rule.
new RuleTester({
  languageOptions: { parser: tseslint.parser, ecmaVersion: 2022, sourceType: 'module' },
}).run('local/soft-delete-write-where (TypeScript wrappers)', rule, {
  valid: [
    'const LIVE = { deletedAt: null } as const; tx.aiConversation.updateMany({ where: { ...LIVE, id }, data: {} });',
    'const LIVE = { deletedAt: null } satisfies object; tx.aiConversation.updateMany({ where: { ...LIVE, id }, data: {} });',
  ],
  invalid: [
    {
      code: 'const LIVE = { active: true } as const; tx.room.updateMany({ where: { ...LIVE, id }, data: {} });',
      errors: [error('room', 'updateMany')],
    },
  ],
});
