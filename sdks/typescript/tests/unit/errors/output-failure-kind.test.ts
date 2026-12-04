import { describe, it, expect } from 'vitest';
import { JSONParseError, NoObjectGeneratedError, TypeValidationError } from 'ai';
import {
  LLMOutputProcessingError,
  LLMRefusalError,
  outputFailureKindOf,
  wrapProviderError,
} from '../../../src/errors.js';

/**
 * The classifier behind `output_failure_kind`. Structured signals only: a case these
 * fixtures do not cover must come back `undefined`, never a guess read off message text.
 */

const noObject = (options: { cause?: unknown; text?: string; finishReason?: string }) =>
  new NoObjectGeneratedError({
    message: 'No object generated.',
    cause: options.cause as Error | undefined,
    text: options.text,
    response: { id: 'r', timestamp: new Date(0), modelId: 'm' },
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } as never,
    finishReason: (options.finishReason ?? 'stop') as never,
  });

describe('outputFailureKindOf', () => {
  it('classifies unparseable JSON as malformed_json', () => {
    const error = noObject({
      text: '{"a":',
      cause: new JSONParseError({ text: '{"a":', cause: new Error('unexpected end') }),
    });
    expect(outputFailureKindOf(error)).toBe('malformed_json');
  });

  it('classifies a schema validation failure as schema_mismatch', () => {
    const error = noObject({
      text: '{"wrong": true}',
      cause: new TypeValidationError({ value: { wrong: true }, cause: new Error('bad shape') }),
    });
    expect(outputFailureKindOf(error)).toBe('schema_mismatch');
  });

  it('classifies a length finish as truncated, whatever the cause says', () => {
    const error = noObject({
      text: '{"a":',
      finishReason: 'length',
      cause: new JSONParseError({ text: '{"a":', cause: new Error('cut off') }),
    });
    expect(outputFailureKindOf(error)).toBe('truncated');
  });

  it('classifies a content-filter finish as declined', () => {
    expect(outputFailureKindOf(noObject({ text: '', finishReason: 'content-filter' }))).toBe(
      'declined',
    );
  });

  it('classifies a refusal as declined', () => {
    const refusal = new LLMRefusalError('declined', { dependency: 'anthropic' });
    expect(outputFailureKindOf(refusal)).toBe('declined');
  });

  it('classifies a response with no text at all as empty', () => {
    expect(outputFailureKindOf(noObject({ text: undefined }))).toBe('empty');
  });

  it('prefers the explicit kind a raise site set', () => {
    const error = new LLMOutputProcessingError('stopped at the limit', null, undefined, {
      outputFailureKind: 'truncated',
    });
    expect(outputFailureKindOf(error)).toBe('truncated');
  });

  it('reads through the wrapping wrapProviderError applies', () => {
    const wrapped = wrapProviderError(
      noObject({
        text: '{"a":',
        cause: new JSONParseError({ text: '{"a":', cause: new Error('unexpected end') }),
      }),
      { dependency: 'openai', model: 'gpt-x' },
    );
    expect(wrapped).toBeInstanceOf(LLMOutputProcessingError);
    expect(outputFailureKindOf(wrapped)).toBe('malformed_json');
    expect((wrapped as LLMOutputProcessingError).outputFailureKind).toBe('malformed_json');
  });

  it('returns undefined rather than guessing from message text', () => {
    expect(outputFailureKindOf(new Error('schema validation failed: malformed json'))).toBe(
      undefined,
    );
    expect(outputFailureKindOf(undefined)).toBe(undefined);
    expect(
      outputFailureKindOf(new LLMOutputProcessingError('output failed', null)),
    ).toBe(undefined);
  });

  it('a NoObjectGeneratedError that carries text but no typed cause stays unclassified', () => {
    // There was output and nothing structured says why it failed; `empty` would be a lie.
    expect(outputFailureKindOf(noObject({ text: 'some prose' }))).toBe(undefined);
  });
});
