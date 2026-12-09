import { describe, it, expect } from 'vitest';
import {
  validateInputs,
  primaryTextField,
  type DeclaredInputSchema,
} from '../../../src/evaluators/inputs.js';
import { InputValidationError } from '../../../src/errors.js';

/** Two text inputs and a closed enum — between them these cover every branch. */
const SCHEMA: DeclaredInputSchema = {
  properties: {
    text: { type: 'string', minLength: 10, maxLength: 40 },
    grade_level: { type: 'string', enum: ['3', '4', '5'] },
    note: { type: 'string', minLength: 1, maxLength: 20 },
  },
  required: ['text', 'grade_level'],
};

const valid = { text: 'a'.repeat(12), grade_level: '4' };

describe('validateInputs — accepted', () => {
  it('accepts exactly the required inputs', () => {
    expect(() => validateInputs(valid, SCHEMA)).not.toThrow();
  });

  it('accepts an optional input when supplied', () => {
    expect(() => validateInputs({ ...valid, note: 'fine' }, SCHEMA)).not.toThrow();
  });

  it('accepts an absent optional input', () => {
    expect(() => validateInputs(valid, SCHEMA)).not.toThrow();
  });

  it('accepts the bounds themselves, not just inside them', () => {
    expect(() => validateInputs({ ...valid, text: 'a'.repeat(10) }, SCHEMA)).not.toThrow();
    expect(() => validateInputs({ ...valid, text: 'a'.repeat(40) }, SCHEMA)).not.toThrow();
  });

  it('accepts a schema that declares no required list', () => {
    expect(() => validateInputs({ text: 'a'.repeat(12) }, { properties: SCHEMA.properties })).not.toThrow();
  });
});

describe('validateInputs — rejected', () => {
  it('rejects an unknown key and names what is accepted', () => {
    expect(() => validateInputs({ ...valid, nope: 'x' }, SCHEMA)).toThrow(
      'Unknown input "nope". This evaluator accepts: text, grade_level, note.',
    );
  });

  it('rejects a missing required input', () => {
    expect(() => validateInputs({ grade_level: '4' }, SCHEMA)).toThrow('text is required.');
  });

  it('treats an explicit null as absent', () => {
    expect(() => validateInputs({ ...valid, text: null }, SCHEMA)).toThrow('text is required.');
  });

  it('rejects a non-string where a string is declared', () => {
    expect(() => validateInputs({ ...valid, text: 42 }, SCHEMA)).toThrow('text must be a string.');
  });

  it.each(['   ', '\n\t', ''])('rejects blank text (%j)', (blank) => {
    expect(() => validateInputs({ ...valid, text: blank }, SCHEMA)).toThrow(
      'text cannot be empty or contain only whitespace',
    );
  });

  it('rejects text under the declared minimum', () => {
    expect(() => validateInputs({ ...valid, text: 'a'.repeat(9) }, SCHEMA)).toThrow(
      'text is too short. Minimum length is 10 characters.',
    );
  });

  it('rejects text over the declared maximum', () => {
    expect(() => validateInputs({ ...valid, text: 'a'.repeat(41) }, SCHEMA)).toThrow(
      'text is too long. Maximum length is 40 characters.',
    );
  });

  it('rejects a value outside a declared enum and lists the accepted ones', () => {
    expect(() => validateInputs({ ...valid, grade_level: '9' }, SCHEMA)).toThrow(
      'Invalid grade_level "9". Accepted values: 3, 4, 5.',
    );
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'text'],
    ['a number', 7],
    ['an array', ['text']],
  ])('rejects %s in place of an inputs object', (_label, bad) => {
    // A JS caller or an `any` can hand over anything. Reaching Object.keys with it
    // would raise a TypeError, which is neither diagnosable nor in the taxonomy.
    expect(() => validateInputs(bad as never, SCHEMA)).toThrow(InputValidationError);
  });

  it('throws InputValidationError, not a bare Error', () => {
    expect(() => validateInputs({}, SCHEMA)).toThrow(InputValidationError);
  });
});

describe('validateInputs — order is fixed', () => {
  // Two bad inputs must always yield the same message, here and in any other SDK
  // reading the same schema, or the two disagree about what the caller did wrong.
  it('reports a required field before an optional one', () => {
    expect(() =>
      validateInputs({ text: 'short', grade_level: '4', note: '' }, SCHEMA),
    ).toThrow(/^text is too short/);
  });

  it('reports required fields in declared order', () => {
    expect(() => validateInputs({ text: 'short', grade_level: '9' }, SCHEMA)).toThrow(
      /^text is too short/,
    );
  });

  it('still validates an optional field when the required ones are fine', () => {
    // Guards the field ordering: optional fields are appended after required ones, and
    // an ordering that dropped them would accept invalid input silently.
    expect(() => validateInputs({ ...valid, note: 'a'.repeat(21) }, SCHEMA)).toThrow(
      'note is too long. Maximum length is 20 characters.',
    );
  });

  it('does not bound-check an enum field', () => {
    // An enum is a closed set; length has no meaning for it.
    const enumOnly: DeclaredInputSchema = {
      properties: { grade_level: { type: 'string', enum: ['3'], minLength: 99 } },
      required: ['grade_level'],
    };

    expect(() => validateInputs({ grade_level: '3' }, enumOnly)).not.toThrow();
  });
});

describe('primaryTextField', () => {
  it('picks the first declared string that is not an enum', () => {
    expect(primaryTextField(SCHEMA)).toBe('text');
  });

  it('skips an enum declared first', () => {
    expect(
      primaryTextField({
        properties: {
          grade_level: { type: 'string', enum: ['3'] },
          student_text: { type: 'string', maxLength: 10 },
        },
      }),
    ).toBe('student_text');
  });

  it('returns undefined when nothing qualifies', () => {
    expect(primaryTextField({ properties: { n: { type: 'integer' } } })).toBeUndefined();
  });
});

describe('validateInputs — integers', () => {
  const schema: DeclaredInputSchema = {
    properties: {
      text: { type: 'string', minLength: 1 },
      count: { type: 'integer', minimum: 1, maximum: 4 },
    },
    required: ['text', 'count'],
  };
  const good = { text: 'an essay', count: 3 };

  it('accepts an integer inside the declared bounds', () => {
    expect(() => validateInputs(good, schema)).not.toThrow();
  });

  it('accepts the bounds themselves', () => {
    expect(() => validateInputs({ ...good, count: 1 }, schema)).not.toThrow();
    expect(() => validateInputs({ ...good, count: 4 }, schema)).not.toThrow();
  });

  it.each([
    ['a numeric string', '3'],
    ['a boolean', true],
    ['a float', 1.5],
  ])('rejects %s', (_label, count) => {
    expect(() => validateInputs({ ...good, count }, schema)).toThrow('count must be an integer.');
  });

  it('rejects an integer JavaScript cannot represent exactly', () => {
    const unbounded: DeclaredInputSchema = {
      properties: {
        text: { type: 'string', minLength: 1 },
        count: { type: 'integer', minimum: 1 },
      },
      required: ['text', 'count'],
    };
    // 1e21 passes Number.isInteger, but String(1e21) is "1e+21", not decimal digits.
    expect(() => validateInputs({ text: 'an essay', count: 1e21 }, unbounded)).toThrow(
      'count must be an integer.',
    );
    expect(() =>
      validateInputs({ text: 'an essay', count: Number.MAX_SAFE_INTEGER }, unbounded),
    ).not.toThrow();
  });

  it('rejects an integer under the declared minimum', () => {
    expect(() => validateInputs({ ...good, count: 0 }, schema)).toThrow(
      'count must be at least 1.',
    );
  });

  it('rejects an integer over the declared maximum', () => {
    expect(() => validateInputs({ ...good, count: 5 }, schema)).toThrow(
      'count must be at most 4.',
    );
  });
});

describe('validateInputs — arrays of objects', () => {
  const schema: DeclaredInputSchema = {
    properties: {
      passages: {
        type: 'array',
        minItems: 1,
        items: { $ref: '#/$defs/SourcePassage' },
      },
    },
    required: ['passages'],
    $defs: {
      SourcePassage: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          title: { type: 'string', minLength: 1 },
          author: { type: 'string', minLength: 1 },
          text: { type: 'string', minLength: 1 },
        },
      },
    },
  };

  it('accepts an item with only the required text', () => {
    expect(() => validateInputs({ passages: [{ text: 'A passage.' }] }, schema)).not.toThrow();
  });

  it('accepts optional title and author when they are present', () => {
    expect(() =>
      validateInputs(
        { passages: [{ title: 'A title', author: 'An author', text: 'A passage.' }] },
        schema,
      ),
    ).not.toThrow();
  });

  it('rejects a non-array', () => {
    expect(() => validateInputs({ passages: 'A passage.' }, schema)).toThrow(
      'passages must be an array.',
    );
  });

  it('rejects an empty array when minItems is 1', () => {
    expect(() => validateInputs({ passages: [] }, schema)).toThrow(
      'passages needs at least 1 item; received 0.',
    );
  });

  it('rejects more items than maxItems', () => {
    const bounded: DeclaredInputSchema = {
      ...schema,
      properties: { passages: { ...schema.properties.passages, maxItems: 1 } },
    };
    expect(() =>
      validateInputs({ passages: [{ text: 'One.' }, { text: 'Two.' }] }, bounded),
    ).toThrow('passages accepts at most 1 item; received 2.');
  });

  it('rejects an item that is not an object', () => {
    expect(() => validateInputs({ passages: ['A passage.'] }, schema)).toThrow(
      'passages[0] must be an object.',
    );
  });

  it('treats a null optional field as absent', () => {
    expect(() =>
      validateInputs({ passages: [{ title: null, text: 'A passage.' }] }, schema),
    ).not.toThrow();
  });

  it('refuses an object field that is not a string as a contract fault', () => {
    const numeric: DeclaredInputSchema = {
      ...schema,
      $defs: {
        SourcePassage: {
          type: 'object',
          required: ['text'],
          properties: { text: { type: 'integer' } },
        },
      },
    };
    expect(() => validateInputs({ passages: [{ text: 1 }] }, numeric)).toThrow(
      'passages[0].text is declared as integer; only string fields are supported.',
    );
  });

  it('refuses an array of anything but strings or objects as a contract fault', () => {
    const numbers: DeclaredInputSchema = {
      properties: { counts: { type: 'array', items: { type: 'integer' } } },
      required: ['counts'],
    };
    expect(() => validateInputs({ counts: [1] }, numbers)).toThrow(
      'counts is declared as an array of integer; only arrays of strings or objects are supported.',
    );
  });

  it('rejects a required field that exists only on the prototype', () => {
    const inherited = Object.create({ text: 'A passage.' }) as { text?: string };
    expect(() => validateInputs({ passages: [inherited] }, schema)).toThrow(
      'passages[0].text is required.',
    );
  });

  it('rejects an item missing required text', () => {
    expect(() => validateInputs({ passages: [{ title: 'Only a title' }] }, schema)).toThrow(
      'passages[0].text is required.',
    );
  });

  it('rejects a blank optional title', () => {
    expect(() => validateInputs({ passages: [{ title: '  ', text: 'A passage.' }] }, schema)).toThrow(
      /title cannot be empty/,
    );
  });

  it('rejects an unknown property on an item', () => {
    expect(() =>
      validateInputs({ passages: [{ text: 'A passage.', note: 'nope' }] }, schema),
    ).toThrow('Unknown input "passages[0].note"');
  });
});

describe('validateInputs with a root oneOf', () => {
  const EITHER: DeclaredInputSchema = {
    properties: {
      text: { type: 'string', minLength: 1 },
      resource_pdf_paths: { type: 'array', minItems: 1, maxItems: 1, items: { type: 'string', minLength: 1 } },
      image_paths: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', minLength: 1 } },
    },
    required: ['text'],
    oneOf: [{ required: ['resource_pdf_paths'] }, { required: ['image_paths'] }],
  };

  it('accepts exactly one alternative, and treats a null alternative as absent', () => {
    expect(() => validateInputs({ text: 't', resource_pdf_paths: ['a.pdf'] }, EITHER)).not.toThrow();
    expect(() => validateInputs({ text: 't', image_paths: ['a.png', 'b.png'], resource_pdf_paths: null }, EITHER)).not.toThrow();
  });

  it('refuses none, and both', () => {
    expect(() => validateInputs({ text: 't' }, EITHER)).toThrow(
      new InputValidationError('Provide exactly one of resource_pdf_paths, image_paths; received none.'),
    );
    expect(() => validateInputs({ text: 't', resource_pdf_paths: ['a.pdf'], image_paths: ['a.png'] }, EITHER)).toThrow(
      new InputValidationError('Provide exactly one of resource_pdf_paths, image_paths; received resource_pdf_paths, image_paths.'),
    );
  });

  it('checks unknown keys first, then the oneOf, then each field', () => {
    expect(() => validateInputs({ extra: 1 }, EITHER)).toThrow(/Unknown input "extra"/);
    expect(() => validateInputs({}, EITHER)).toThrow(/Provide exactly one of/);
    expect(() => validateInputs({ resource_pdf_paths: ['a.pdf'] }, EITHER)).toThrow('text is required.');
  });

  it('still bounds the chosen alternative', () => {
    expect(() => validateInputs({ text: 't', resource_pdf_paths: ['a.pdf', 'b.pdf'] }, EITHER)).toThrow(
      'resource_pdf_paths accepts at most 1 item; received 2.',
    );
    expect(() => validateInputs({ text: 't', image_paths: [] }, EITHER)).toThrow('image_paths needs at least 1 item; received 0.');
  });
});
