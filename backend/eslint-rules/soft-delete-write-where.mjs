// Issue #280 — the soft-delete client extension filters reads only.
//
// `update`, `updateMany`, `delete`, `deleteMany` and `upsert` on a model
// that has a `deletedAt` act on removed rows unless the caller names
// `deletedAt` in the `where` itself (the extension cannot add it: it would
// change what every restore and purge path matches). PR #279 found the first
// instance (a removed allergy could be edited and removed again).
//
// This rule reports such a call whose `where` does not mention `deletedAt`.
// A site that must target removed rows, or whose row was locked live in the
// same transaction, says so with
//   // eslint-disable-next-line local/soft-delete-write-where -- <reason>
//
// Detection is by delegate name (`<anything>.patient.updateMany(...)`), which
// is how every repository in this code base reaches Prisma. It cannot see a
// delegate that was destructured or aliased into a variable, nor raw SQL
// (`$executeRaw`); `backend/docs/SOFT_DELETE_WRITE_AUDIT.md` lists the raw
// statements reviewed by hand.
import { delegateName, softDeletedModelNames } from './soft-delete-model-names.mjs';

const NAMES_DELETED_AT = /\bdeletedAt\b|\bONLY_DELETED\b/;
const WRITES = new Set(['update', 'updateMany', 'delete', 'deleteMany', 'upsert']);

/** Source text of a node, tolerant of a missing SourceCode. */
const text = (context, node) => context.sourceCode.getText(node);

function whereOf(argument) {
  if (argument?.type !== 'ObjectExpression') return { kind: 'opaque' };
  const property = argument.properties.find(
    (p) => p.type === 'Property' && !p.computed && (p.key.name ?? p.key.value) === 'where',
  );
  if (property === undefined) return { kind: 'absent' };
  return { kind: 'present', node: property.value };
}

/**
 * `where: { ...LIVE, id }` — a spread of a same-file `const LIVE = { deletedAt: null }`
 * names `deletedAt` too. Only an identifier bound to an object literal in this
 * file is followed; an imported or computed spread is not guessed at.
 */
function spreadNamesDeletedAt(context, node) {
  if (node.type !== 'ObjectExpression') return false;

  return node.properties.some((property) => {
    if (property.type !== 'SpreadElement' || property.argument.type !== 'Identifier') return false;

    let scope = context.sourceCode.getScope(node);
    while (scope !== null) {
      const variable = scope.set.get(property.argument.name);
      if (variable !== undefined) {
        return variable.defs.some((def) => {
          if (def.node.type !== 'VariableDeclarator') return false;
          // `const LIVE = { deletedAt: null } as const` wraps the literal.
          let init = def.node.init;
          while (init?.type === 'TSAsExpression' || init?.type === 'TSSatisfiesExpression') {
            init = init.expression;
          }
          return init?.type === 'ObjectExpression' && NAMES_DELETED_AT.test(text(context, init));
        });
      }
      scope = scope.upper;
    }

    return false;
  });
}

export default {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { models: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
    messages: {
      missingDeletedAt:
        '`{{delegate}}.{{method}}` targets a soft-deleted model but its `where` does not mention `deletedAt`, so it can act on a removed row (#280). Add `deletedAt: null`, or disable with a reason if this path must reach removed rows.',
    },
  },
  create(context) {
    const options = context.options[0] ?? {};
    const delegates = new Set((options.models ?? softDeletedModelNames()).map(delegateName));

    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed) return;
        if (callee.property.type !== 'Identifier' || !WRITES.has(callee.property.name)) return;

        const owner = callee.object;
        if (owner.type !== 'MemberExpression' || owner.computed) return;
        if (owner.property.type !== 'Identifier' || !delegates.has(owner.property.name)) return;

        const where = whereOf(node.arguments[0]);
        // A `where` we cannot read (an identifier, a spread-only object) is
        // reported: the reviewer states the reason instead of the rule guessing.
        if (
          where.kind === 'present' &&
          (NAMES_DELETED_AT.test(text(context, where.node)) || spreadNamesDeletedAt(context, where.node))
        ) {
          return;
        }

        context.report({
          node: callee.property,
          messageId: 'missingDeletedAt',
          data: { delegate: owner.property.name, method: callee.property.name },
        });
      },
    };
  },
};
