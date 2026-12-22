/**
 * Response schemas for the OpenAPI document, derived from the controllers'
 * own TypeScript return types (G-2, database readiness audit 2026-12-16).
 *
 *   npm run openapi:responses           write docs/openapi-responses.json
 *   npm run openapi:responses -- --check  exit 1 if the committed file is stale
 *
 * Handlers return TypeScript types that do not exist at run time, which is why
 * `src/openapi/openapi.generator.ts` emitted no response schemas. This tool
 * asks the TypeScript checker for each handler's return type (declared or
 * inferred, `Promise` unwrapped) and writes the JSON the type serialises to:
 *
 *   - `Date` → string/date-time; a type with `toJSON()` → its return type;
 *   - a property whose type admits `undefined` (or is `?`) → not required
 *     (JSON.stringify drops it); `null` → nullable;
 *   - string/number literal unions → `enum`; methods → dropped;
 *   - an object type without an index signature → `additionalProperties: false`,
 *     so a response carrying a field its type does not declare is caught;
 *   - anything JSON cannot carry faithfully (`any`, `unknown`, `bigint`,
 *     `Map`, `Set`, functions, binary) → `{}` marked `x-medora-unresolved`.
 *
 * Nothing is written by hand: a type change changes the catalog, and
 * `test/openapi-contract.e2e-spec.ts` fails until it is regenerated. The e2e
 * harness validates real responses against it (test/support/response-contract.ts),
 * so a type that does not describe what the handler really sends is caught.
 *
 * This file needs the `typescript` dev dependency and lives outside `src/`
 * (tsconfig.build.json compiles `src/` only), so nothing here ships.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import ts from 'typescript';

type Json = Record<string, unknown>;

export interface ResponseOperation {
  /** `json`: a body described by `schema`; `empty`: no body (void); `raw`: the handler writes the response itself. */
  readonly kind: 'json' | 'empty' | 'raw';
  readonly schema?: Json;
}

export interface ResponseCatalog {
  readonly version: 1;
  readonly operations: Record<string, ResponseOperation>;
  readonly components: Record<string, Json>;
}

const HTTP_DECORATORS = new Set(['Get', 'Post', 'Put', 'Patch', 'Delete']);
const UNRESOLVED = 'x-medora-unresolved';
const MAX_DEPTH = 24;

function decoratorNames(node: ts.Node): string[] {
  const decorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
  return decorators.map((decorator) => {
    const expression = decorator.expression;
    const callee = ts.isCallExpression(expression) ? expression.expression : expression;
    return ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
  });
}

class SchemaBuilder {
  readonly components: Record<string, Json> = {};
  private readonly names = new Map<ts.Type, string>();
  private readonly taken = new Set<string>();

  constructor(private readonly checker: ts.TypeChecker) {}

  /** The schema of the JSON `type` serialises to. */
  schema(type: ts.Type, depth = 0): Json {
    if (depth > MAX_DEPTH) return { [UNRESOLVED]: 'depth' };
    const checker = this.checker;
    const flags = type.flags;

    if (flags & ts.TypeFlags.Any) return { [UNRESOLVED]: 'any' };
    if (flags & ts.TypeFlags.Unknown) return { [UNRESOLVED]: 'unknown' };
    if (flags & ts.TypeFlags.Never) return { not: {} };
    if (flags & ts.TypeFlags.Null) return { type: 'null' };
    if (flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return { [UNRESOLVED]: 'undefined' };
    if (flags & ts.TypeFlags.BigIntLike) return { [UNRESOLVED]: 'bigint' };
    if (flags & ts.TypeFlags.StringLiteral) return { type: 'string', enum: [(type as ts.StringLiteralType).value] };
    if (flags & ts.TypeFlags.NumberLiteral) return { type: 'number', enum: [(type as ts.NumberLiteralType).value] };
    if (flags & ts.TypeFlags.BooleanLiteral) return { type: 'boolean', enum: [checker.typeToString(type) === 'true'] };
    if (flags & (ts.TypeFlags.String | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) return { type: 'string' };
    if (flags & ts.TypeFlags.Number) return { type: 'number' };
    if (flags & ts.TypeFlags.Boolean) return { type: 'boolean' };
    if (flags & ts.TypeFlags.EnumLike) {
      if (type.isUnion()) return this.union(type.types, depth);
      return this.schema(checker.getBaseTypeOfLiteralType(type), depth);
    }
    if (type.isUnion()) return this.union(type.types, depth);
    if (type.isIntersection() || flags & ts.TypeFlags.Object) return this.object(type, depth);
    return { [UNRESOLVED]: checker.typeToString(type) };
  }

  private union(members: readonly ts.Type[], depth: number): Json {
    const present = members.filter((member) => !(member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)));
    const nullable = present.some((member) => member.flags & ts.TypeFlags.Null);
    const rest = present.filter((member) => !(member.flags & ts.TypeFlags.Null));
    let schema: Json;
    if (rest.length === 0) return { type: 'null' };
    const literalKind = (member: ts.Type): string | null =>
      member.flags & ts.TypeFlags.StringLiteral
        ? 'string'
        : member.flags & ts.TypeFlags.NumberLiteral
          ? 'number'
          : member.flags & ts.TypeFlags.BooleanLiteral
            ? 'boolean'
            : null;
    const kinds = new Set(rest.map(literalKind));
    if (kinds.size === 1 && !kinds.has(null)) {
      const kind = [...kinds][0] as string;
      const values = rest.map((member) =>
        kind === 'string'
          ? (member as ts.StringLiteralType).value
          : kind === 'number'
            ? (member as ts.NumberLiteralType).value
            : this.checker.typeToString(member) === 'true',
      );
      schema = kind === 'boolean' && new Set(values).size === 2 ? { type: 'boolean' } : { type: kind, enum: [...new Set(values)].sort() };
    } else {
      // `boolean` is the union `true | false`: keep it one option, not two literals.
      const booleans = rest.filter((member) => member.flags & ts.TypeFlags.BooleanLiteral);
      const others = rest.filter((member) => !(member.flags & ts.TypeFlags.BooleanLiteral));
      const options = [
        ...others.map((member) => this.schema(member, depth + 1)),
        ...(booleans.length === 2 ? [{ type: 'boolean' }] : booleans.map((member) => this.schema(member, depth + 1))),
      ];
      const unique = [...new Map(options.map((option) => [JSON.stringify(option), option])).values()];
      schema = unique.length === 1 ? (unique[0] as Json) : { anyOf: unique };
    }
    if (!nullable) return schema;
    if (typeof schema['type'] === 'string' && schema['$ref'] === undefined) {
      const out: Json = { ...schema, type: [schema['type'], 'null'] };
      if (Array.isArray(schema['enum'])) out['enum'] = [...(schema['enum'] as unknown[]), null];
      return out;
    }
    return { anyOf: [...(Array.isArray(schema['anyOf']) ? (schema['anyOf'] as Json[]) : [schema]), { type: 'null' }] };
  }

  private object(type: ts.Type, depth: number): Json {
    const checker = this.checker;
    const symbolName = type.getSymbol()?.getName() ?? '';
    if (symbolName === 'Date') return { type: 'string', format: 'date-time' };
    if (['Map', 'Set', 'WeakMap', 'WeakSet', 'Buffer', 'Uint8Array', 'ArrayBuffer', 'Promise', 'Function'].includes(symbolName)) {
      return { [UNRESOLVED]: symbolName };
    }
    if (checker.getSignaturesOfType(type, ts.SignatureKind.Call).length > 0) return { [UNRESOLVED]: 'function' };

    const toJson = type.getProperty('toJSON');
    if (toJson !== undefined) {
      const declaration = toJson.valueDeclaration ?? toJson.declarations?.[0];
      const method = declaration === undefined ? undefined : checker.getTypeOfSymbolAtLocation(toJson, declaration);
      const signature = method?.getCallSignatures()[0];
      if (signature !== undefined) return this.schema(checker.getReturnTypeOfSignature(signature), depth + 1);
    }

    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      const args = checker.getTypeArguments(type as ts.TypeReference);
      if (checker.isTupleType(type)) {
        return { type: 'array', prefixItems: args.map((arg) => this.schema(arg, depth + 1)), items: false };
      }
      return { type: 'array', items: args[0] === undefined ? {} : this.schema(args[0], depth + 1) };
    }

    const name = this.componentName(type);
    if (name !== undefined) {
      const existing = this.names.get(type);
      if (existing !== undefined) return { $ref: `#/components/schemas/${existing}` };
      this.names.set(type, name);
      this.components[name] = {};
      this.components[name] = this.plainObject(type, depth);
      return { $ref: `#/components/schemas/${name}` };
    }
    return this.plainObject(type, depth);
  }

  private plainObject(type: ts.Type, depth: number): Json {
    const checker = this.checker;
    const properties: Record<string, Json> = {};
    const required: string[] = [];
    for (const property of checker.getPropertiesOfType(type)) {
      const declaration = property.valueDeclaration ?? property.declarations?.[0];
      if (declaration !== undefined && (ts.isMethodDeclaration(declaration) || ts.isMethodSignature(declaration))) continue;
      // Mapped types (Record<'a' | 'b', T>, Readonly<…>, Partial<…>) give their
      // properties no declaration node: read the type from the symbol itself.
      const propertyType =
        declaration === undefined ? checker.getTypeOfSymbol(property) : checker.getTypeOfSymbolAtLocation(property, declaration);
      if (checker.getSignaturesOfType(propertyType, ts.SignatureKind.Call).length > 0 && propertyType.getProperties().length === 0) continue;
      const admitsUndefined =
        (property.flags & ts.SymbolFlags.Optional) !== 0 ||
        (propertyType.isUnion() && propertyType.types.some((member) => member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void))) ||
        (propertyType.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0;
      properties[property.getName()] = this.schema(propertyType, depth + 1);
      if (!admitsUndefined) required.push(property.getName());
    }
    const out: Json = { type: 'object', properties };
    if (required.length > 0) out['required'] = required.sort();
    const index = checker.getIndexInfoOfType(type, ts.IndexKind.String);
    out['additionalProperties'] = index === undefined ? false : this.schema(index.type, depth + 1);
    return out;
  }

  /** A stable component name for a named interface / class / alias, or undefined for an anonymous shape. */
  private componentName(type: ts.Type): string | undefined {
    const checker = this.checker;
    const symbol = type.aliasSymbol ?? type.getSymbol();
    const base = symbol?.getName();
    if (base === undefined || base.startsWith('__') || base === 'Object') return undefined;
    const args = type.aliasTypeArguments ?? ((type as ts.TypeReference).typeArguments ?? []);
    const suffix = args.map((arg) => checker.typeToString(arg).replace(/[^A-Za-z0-9]+/g, '')).filter((part) => part !== '');
    let name = [base, ...suffix].join('_').slice(0, 120);
    if (this.taken.has(name) && ![...this.names.entries()].some(([known, value]) => value === name && known === type)) {
      let n = 2;
      while (this.taken.has(`${name}__${n}`)) n += 1;
      name = `${name}__${n}`;
    }
    this.taken.add(name);
    return name;
  }
}

function sortKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(sortKeys) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Json)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, sortKeys(entry)]),
  ) as T;
}

/** The catalog for every controller under `<backendRoot>/src`. */
export function buildResponseCatalog(backendRoot: string): ResponseCatalog {
  const configFile = ts.readConfigFile(join(backendRoot, 'tsconfig.build.json'), (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, backendRoot);
  const program = ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true, incremental: false });
  const checker = program.getTypeChecker();
  const builder = new SchemaBuilder(checker);
  const operations: Record<string, ResponseOperation> = {};
  const srcRoot = resolve(backendRoot, 'src') + sep;

  for (const sourceFile of program.getSourceFiles()) {
    if (sourceFile.isDeclarationFile || !resolve(sourceFile.fileName).startsWith(srcRoot)) continue;
    if (!sourceFile.fileName.endsWith('.controller.ts')) continue;
    ts.forEachChild(sourceFile, function visit(node) {
      if (ts.isClassDeclaration(node) && node.name !== undefined && decoratorNames(node).includes('Controller')) {
        const controller = node.name.text.replace(/Controller$/, '');
        for (const member of node.members) {
          if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
          if (!decoratorNames(member).some((name) => HTTP_DECORATORS.has(name))) continue;
          const operationId = `${controller}_${member.name.text}`;
          const writesItself = member.parameters.some((parameter) => {
            const names = decoratorNames(parameter);
            if (!names.includes('Res')) return false;
            // @Res({ passthrough: true }) still lets Nest send the return value.
            const decorator = (ts.getDecorators(parameter) ?? []).find((d) => ts.isCallExpression(d.expression) && ts.isIdentifier(d.expression.expression) && d.expression.expression.text === 'Res');
            const arg = decorator !== undefined && ts.isCallExpression(decorator.expression) ? decorator.expression.arguments[0] : undefined;
            return !(arg !== undefined && arg.getText(sourceFile).includes('passthrough: true'));
          });
          if (writesItself) {
            operations[operationId] = { kind: 'raw' };
            continue;
          }
          const signature = checker.getSignatureFromDeclaration(member);
          if (signature === undefined) continue;
          const returned = checker.getAwaitedType(checker.getReturnTypeOfSignature(signature)) ?? checker.getReturnTypeOfSignature(signature);
          if (returned.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) {
            operations[operationId] = { kind: 'empty' };
            continue;
          }
          operations[operationId] = { kind: 'json', schema: builder.schema(returned) };
        }
      }
      ts.forEachChild(node, visit);
    });
  }
  return sortKeys({ version: 1, operations, components: builder.components });
}

export const CATALOG_PATH = 'docs/openapi-responses.json';

export function renderCatalog(catalog: ResponseCatalog): string {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

if (require.main === module) {
  const backendRoot = resolve(__dirname, '..');
  const rendered = renderCatalog(buildResponseCatalog(backendRoot));
  const target = join(backendRoot, CATALOG_PATH);
  if (process.argv.includes('--check')) {
    const committed = readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
    if (committed !== rendered) {
      console.error(`${CATALOG_PATH} is stale: run \`npm run openapi:responses\`.`);
      process.exit(1);
    }
    console.info(`${CATALOG_PATH} is up to date.`);
  } else {
    writeFileSync(target, rendered);
    const ops = Object.values((JSON.parse(rendered) as ResponseCatalog).operations);
    const count = (kind: string): number => ops.filter((op) => op.kind === kind).length;
    console.info(`Wrote ${CATALOG_PATH}: ${ops.length} operations (${count('json')} json, ${count('empty')} empty, ${count('raw')} raw).`);
  }
}
