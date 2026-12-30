import { z } from 'zod';

import type {
  AiAgentEvent,
  AiAgentRequest,
  AiStopReason,
  AiStructuredRequest,
  AiStructuredResult,
  AiToolCall,
  AiToolSpec,
} from './ai-agent.types';
import { AiGatewayError } from './ai-gateway.errors';

/**
 * The rules of the agent contract (`ai-agent.types.ts`), applied by
 * `ResilientAiGateway` to what goes to an adapter and to what comes back.
 *
 * No error here quotes the model: a tool name, an argument or a value it
 * wrote may repeat what a person typed.
 */

/** The JSON Schema an adapter sends for a tool's arguments or a structured answer. */
export function providerSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { io: 'input' });
}

/** Argument names that would let the model say who is asking (ADR-064 §6.3), without case or separators. */
const IDENTITY_ARGUMENTS = ['patientid', 'userid', 'role'];
const HOSPITAL_ARGUMENT = 'hospitalid';

/**
 * Refuses a tool declaration the contract does not allow. A plain `Error`: it
 * is a mistake in this repository's code, not a provider failure.
 */
export function assertToolSpecs(request: Pick<AiAgentRequest, 'audience' | 'tools'>): void {
  const names = new Set<string>();
  for (const tool of request.tools) {
    const refuse = (rule: string): never => {
      throw new Error(`AI tool "${tool.name}" ${rule} (ADR-064 §6)`);
    };
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(tool.name)) refuse('must have a snake_case name');
    if (names.has(tool.name)) refuse('is declared twice');
    names.add(tool.name);
    if (tool.audience !== request.audience) refuse(`is not a tool of the ${request.audience} assistant`);
    if (tool.audience === 'clinician' && tool.effect !== 'read') refuse('cannot act: the clinician assistant has no actions');

    const schema = providerSchemaOf(tool.input);
    if (schema['type'] !== 'object') refuse('must take an object');
    visitObjects(schema, (properties, strict) => {
      if (!strict) refuse('must refuse unknown arguments at every level (use z.strictObject)');
      for (const [property, shape] of Object.entries(properties)) {
        if (!SHAPES.some((key) => key in shape)) refuse(`must say what "${property}" may hold`);
        const name = property.toLowerCase().replace(/[^a-z]/g, '');
        if (IDENTITY_ARGUMENTS.includes(name)) refuse(`must not take "${property}": identity comes from the session`);
        if (name === HOSPITAL_ARGUMENT && (tool.hospitalFilter !== 'public_search' || tool.effect !== 'read')) {
          refuse(`must not take "${property}" unless it only filters a public search`);
        }
      }
    });
  }
}

type Properties = Readonly<Record<string, object>>;

/** What makes a property's schema say something; `z.unknown()` has none of them. */
const SHAPES = ['type', 'enum', 'const', 'anyOf', 'oneOf', 'allOf', '$ref'];

/** Every object schema inside `node`, with its properties and whether it refuses others. */
function visitObjects(node: unknown, visit: (properties: Properties, strict: boolean) => void): void {
  if (typeof node !== 'object' || node === null) return;
  if (Array.isArray(node)) {
    for (const entry of node) visitObjects(entry, visit);
    return;
  }
  const schema = node as Record<string, unknown>;
  if (schema['type'] === 'object') {
    visit((schema['properties'] as Properties | undefined) ?? {}, schema['additionalProperties'] === false);
  }
  for (const value of Object.values(schema)) visitObjects(value, visit);
}

const STOP_REASONS: readonly AiStopReason[] = ['end', 'tool_use', 'max_tokens', 'refusal', 'other'];

/**
 * Checks one step's events as they arrive.
 *
 * Text passes through. Tool calls are **held until the step has ended** and
 * released only when it ended in `tool_use`. So a tool can never run for a
 * step that is then retried, cancelled or cut short, and a truncated argument
 * never looks like a whole one.
 */
export class AgentStepReader {
  private readonly tools: ReadonlyMap<string, AiToolSpec>;
  private readonly calls: AiToolCall[] = [];
  private stop: AiStopReason | undefined;

  constructor(request: AiAgentRequest) {
    this.tools = new Map(request.tools.map((tool) => [tool.name, tool]));
  }

  read(event: AiAgentEvent): readonly AiAgentEvent[] {
    if (this.stop !== undefined) throw invalid('The adapter sent an event after the stop event');

    switch (event.type) {
      case 'text':
        if (typeof event.text !== 'string') throw invalid('The adapter yielded text that is not a string');
        return [{ type: 'text', text: event.text }];
      case 'tool_call':
        this.calls.push(this.parsed(event));
        return [];
      case 'stop':
        if (!STOP_REASONS.includes(event.reason)) throw invalid('The adapter sent an unknown stop reason');
        this.stop = event.reason;
        return [];
      default:
        throw invalid('The adapter sent an unknown event');
    }
  }

  /** What the end of the stream releases. */
  end(): readonly AiAgentEvent[] {
    if (this.stop === undefined) throw invalid('The step ended without a stop event');
    if (this.stop === 'tool_use' && this.calls.length === 0) throw invalid('The step stopped for a tool and named none');
    const stop: AiAgentEvent = { type: 'stop', reason: this.stop };
    if (this.stop !== 'tool_use') return [stop];
    return [...this.calls.map((call) => ({ type: 'tool_call', ...call }) as const), stop];
  }

  private parsed(call: AiToolCall): AiToolCall {
    const tool = this.tools.get(call.name);
    if (tool === undefined) throw new UnusableModelOutput('The model asked for a tool it was not offered');
    if (typeof call.id !== 'string' || call.id === '' || this.calls.some((other) => other.id === call.id)) {
      throw invalid('A tool call has no id of its own');
    }
    const input = tool.input.safeParse(call.input);
    // The tool's name is from this repository; the arguments are not, and stay out.
    if (!input.success) throw new UnusableModelOutput(`The arguments for ${tool.name} do not match its schema`);
    return { id: call.id, name: tool.name, input: input.data };
  }
}

/**
 * The provider answered, and what the model wrote cannot be used. Not a sign
 * of an unhealthy provider, so it does not count towards the circuit breaker:
 * otherwise one person's messages could switch the assistant off for everybody.
 */
export class UnusableModelOutput extends AiGatewayError {
  constructor(detail: string) {
    super('invalid_response', { detail });
  }
}

/** Checks a structured answer against the shape it was asked for. */
export function parseStructured<T>(
  request: AiStructuredRequest<T>,
  result: AiStructuredResult<unknown>,
): AiStructuredResult<T> {
  switch (result.stopReason) {
    case 'end': {
      const value = request.schema.safeParse(result.value);
      if (!value.success) throw new UnusableModelOutput('The structured answer does not match its schema');
      return { stopReason: 'end', value: value.data };
    }
    // Only the reason travels: a partial value must not be mistaken for one.
    case 'max_tokens':
    case 'refusal':
    case 'other':
      return { stopReason: result.stopReason };
    default:
      throw invalid('The adapter sent an unknown stop reason');
  }
}

function invalid(detail: string): AiGatewayError {
  return new AiGatewayError('invalid_response', { detail });
}
