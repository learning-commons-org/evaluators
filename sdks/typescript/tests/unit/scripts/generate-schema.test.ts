import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveRefs,
  toPascalCase,
  generateSchemaFile,
  discoverContracts,
  generatedContracts,
  renderInputDeclarations,
  GENERATED_MARKER,
} from '../../../scripts/generate-schema.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SDK_ROOT = resolve(__dirname, '../../..');
const PURPOSE_CONFIG = resolve(__dirname, '../../../../../evals/text-complexity/ela-reading/purpose-clarity/config.json');
const SCRIPT_PATH = resolve(SDK_ROOT, 'scripts/generate-schema-cli.ts');

const toPosix = (p: string) => p.split(sep).join('/');

// Through node rather than the .bin shim: on Windows the shim is a .cmd, which spawnSync
// refuses to run without a shell.
const runScript = (args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', SCRIPT_PATH, ...args], {
    cwd: SDK_ROOT,
    encoding: 'utf-8',
  });

// --- resolveRefs ---

describe('resolveRefs', () => {
  it('returns primitives unchanged', () => {
    expect(resolveRefs('hello', {})).toBe('hello');
    expect(resolveRefs(42, {})).toBe(42);
    expect(resolveRefs(null, {})).toBe(null);
  });

  it('inlines a simple $ref', () => {
    const defs = { Foo: { type: 'string' } };
    expect(resolveRefs({ $ref: '#/$defs/Foo' }, defs)).toEqual({ type: 'string' });
  });

  it('resolves nested $refs recursively', () => {
    const defs = {
      Item: { type: 'object', properties: { value: { type: 'string' } } },
    };
    const result = resolveRefs({ type: 'array', items: { $ref: '#/$defs/Item' } }, defs);
    expect(result).toEqual({
      type: 'array',
      items: { type: 'object', properties: { value: { type: 'string' } } },
    });
  });

  it('strips $defs from resolved output', () => {
    const schema = {
      type: 'object',
      properties: { name: { type: 'string' } },
      $defs: { Foo: { type: 'string' } },
    };
    const result = resolveRefs(schema, schema.$defs as Record<string, { type: string }>);
    expect(result).not.toHaveProperty('$defs');
    expect(result).toHaveProperty('properties');
  });

  it('resolves arrays element-wise', () => {
    const defs = { Str: { type: 'string' } };
    const result = resolveRefs([{ $ref: '#/$defs/Str' }, { type: 'number' }], defs);
    expect(result).toEqual([{ type: 'string' }, { type: 'number' }]);
  });

  it('lets keys beside a $ref override the definition', () => {
    // Several contracts point two fields at one definition and tell them apart with a
    // sibling `description`, which becomes that field's `.describe()`. Returning the bare
    // definition made those fields say the same thing to the model.
    const defs = { Band: { type: 'string', description: 'shared' } };

    const result = resolveRefs({ $ref: '#/$defs/Band', description: 'this field only' }, defs);

    expect(result).toEqual({ type: 'string', description: 'this field only' });
  });

  it('keeps definition keys the sibling does not override', () => {
    const defs = { Band: { type: 'string', enum: ['a', 'b'], description: 'shared' } };

    const result = resolveRefs({ $ref: '#/$defs/Band', description: 'mine' }, defs);

    expect(result).toEqual({ type: 'string', enum: ['a', 'b'], description: 'mine' });
  });

  it('throws on an unknown $ref key, naming the ref', () => {
    expect(() => resolveRefs({ $ref: '#/$defs/Missing' }, {})).toThrow('#/$defs/Missing');
  });

  it('leaves a non-string $ref alone rather than resolving it', () => {
    const node = { $ref: 42, type: 'string' };

    expect(resolveRefs(node, {})).toEqual(node);
  });
});

// --- toPascalCase ---

describe('toPascalCase', () => {
  it('capitalises a single word', () => {
    expect(toPascalCase('purpose')).toBe('Purpose');
  });

  it('converts kebab-case', () => {
    expect(toPascalCase('grade-level')).toBe('GradeLevel');
  });

  it('converts snake_case', () => {
    expect(toPascalCase('sentence_structure')).toBe('SentenceStructure');
  });

  it('handles already-capitalised input', () => {
    expect(toPascalCase('Purpose')).toBe('Purpose');
  });
});

// --- generateSchemaFile ---

describe('generateSchemaFile', () => {
  it('derives slug as the last id segment, in the file naming convention', () => {
    const { slug } = generateSchemaFile(PURPOSE_CONFIG);
    expect(slug).toBe('purpose-clarity');
  });

  it('writes output under the SDK src/schemas root, at the derived path', () => {
    const { outPath } = generateSchemaFile(PURPOSE_CONFIG);

    expect(outPath).toBe(
      join(SDK_ROOT, 'src/schemas/text-complexity/ela-reading/purpose-clarity.ts'),
    );
  });

  it('generates a file identical to the committed one', () => {
    // The whole file, not a substring: the header, the blank lines and the
    // `// prettier-ignore` that keeps lint off the one long generated line all matter,
    // and this is the assertion CI's --check makes.
    const { outPath, content } = generateSchemaFile(PURPOSE_CONFIG);

    expect(content).toBe(readFileSync(outPath, 'utf-8'));
  });

  it('includes the GENERATED header', () => {
    const { content } = generateSchemaFile(PURPOSE_CONFIG);
    expect(content).toContain('GENERATED — do not edit directly.');
    expect(content).toContain('output_schema.json');
    expect(content).toContain('npm run generate:schemas');
  });

  it('exports PurposeClarityOutputSchema and PurposeClarityResult', () => {
    const { content } = generateSchemaFile(PURPOSE_CONFIG);
    expect(content).toContain('export const PurposeClarityOutputSchema');
    expect(content).toContain('export type PurposeClarityResult');
    expect(content).not.toContain('export type PurposeClarityComplexityLevel');
  });

  it('generates all 5 Purpose complexity levels', () => {
    const { content } = generateSchemaFile(PURPOSE_CONFIG);
    for (const level of [
      'slightly_complex',
      'moderately_complex',
      'very_complex',
      'exceedingly_complex',
      'more_context_needed',
    ]) {
      expect(content).toContain(level);
    }
  });

  it('generates details sub-fields from output_schema.json $defs', () => {
    const { content } = generateSchemaFile(PURPOSE_CONFIG);
    expect(content).toContain('detailed_summary');
    expect(content).toContain('adjustment_and_scaffolding');
    expect(content).toContain('recommended_use_cases');
    // $refs should be resolved — z.any() would mean $ref resolution failed
    expect(content).not.toContain('z.any()');
  });

  it('generates .strict() for objects with additionalProperties: false', () => {
    const { content } = generateSchemaFile(PURPOSE_CONFIG);
    expect(content).toContain('.strict()');
  });

  it('throws on a non-existent config path', () => {
    expect(() => generateSchemaFile('/nonexistent/config.json')).toThrow();
  });

  it.each([
    ['evaluator.id', { output_schema: { $ref: 'output_schema.json' } }],
    ['output_schema.$ref', { evaluator: { id: 'a.b.c' } }],
  ])('names %s when the config omits it', (missing, config) => {
    const path = join(tmpdir(), `generate-schema-${missing}.json`);
    writeFileSync(path, JSON.stringify(config), 'utf-8');

    expect(() => generateSchemaFile(path)).toThrow(missing);
  });

  it('types a top-level property omitted from required as optional', () => {
    // Graphics Complexity ships figure_labels this way. A missing or null value is absent.
    const dir = mkdtempSync(join(tmpdir(), 'optional-input-'));
    const outputSchema = resolve(
      __dirname,
      '../../../../../evals/text-complexity/ela-reading/purpose-clarity/output_schema.json',
    );
    writeFileSync(
      join(dir, 'input_schema.json'),
      JSON.stringify({
        type: 'object',
        properties: {
          text: { type: 'string' },
          figure_labels: { type: 'string', description: 'Optional labels.' },
        },
        required: ['text'],
      }),
    );
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        evaluator: { id: 'graphics.ela.widget' },
        input_schema: { $ref: 'input_schema.json' },
        output_schema: { $ref: relative(dir, outputSchema) },
      }),
    );

    const { content } = generateSchemaFile(join(dir, 'config.json'));

    expect(content).toContain('"text": string;');
    expect(content).toContain('/** Optional labels. */');
    expect(content).toContain('"figure_labels"?: string | null;');
  });

  it('output is deterministic across multiple calls', () => {
    const first = generateSchemaFile(PURPOSE_CONFIG).content;
    const second = generateSchemaFile(PURPOSE_CONFIG).content;
    expect(first).toBe(second);
  });
});

// --- input declarations ---

describe('renderInputDeclarations', () => {
  it('throws when a $defs key is not a PascalCase identifier', () => {
    expect(() =>
      renderInputDeclarations(
        {
          $defs: { 'source-passage': { type: 'object', properties: {} } },
          properties: {},
          required: [],
        },
        'Example',
      ),
    ).toThrow('source-passage');
  });

  it('types a top-level property omitted from required as optional', () => {
    // Graphics Complexity ships figure_labels this way. A missing or null value is absent.
    const code = renderInputDeclarations(
      {
        type: 'object',
        required: ['text'],
        properties: {
          text: { type: 'string' },
          figure_labels: { type: 'string', description: 'Optional labels.' },
        },
      },
      'Example',
    );

    expect(code).toContain('"text": string;');
    expect(code).toContain('"figure_labels"?: string | null;');
  });

  it('types a root oneOf as a union with one member per alternative', () => {
    const code = renderInputDeclarations(
      {
        type: 'object',
        required: ['subject'],
        oneOf: [{ required: ['resource_pdf_paths'] }, { required: ['image_paths'] }],
        properties: {
          subject: { type: 'string', enum: ['math', 'ela'] },
          resource_pdf_paths: { type: 'array', items: { type: 'string' }, description: 'One PDF.' },
          image_paths: { type: 'array', items: { type: 'string' } },
        },
      },
      'Example',
    );

    expect(code).toBe(
      [
        'export type ExampleInput = {',
        '  "subject": "math" | "ela";',
        '} & (',
        '  | {',
        '  /** One PDF. */',
        '  "resource_pdf_paths": string[];',
        '  "image_paths"?: null;',
        '}',
        '  | {',
        '  "resource_pdf_paths"?: null;',
        '  "image_paths": string[];',
        '}',
        ');',
      ].join('\n'),
    );
  });

  it('throws on a oneOf alternative that does not name exactly one property', () => {
    expect(() =>
      renderInputDeclarations(
        { properties: { a: { type: 'string' }, b: { type: 'string' } }, oneOf: [{ required: ['a', 'b'] }, { required: ['b'] }] },
        'Example',
      ),
    ).toThrow('must be { "required": [<one property>] }');
  });

  it.each(['ExampleInput', 'ExampleResult'])('throws when a $defs key collides with %s', (name) => {
    expect(() =>
      renderInputDeclarations(
        {
          $defs: { [name]: { type: 'object', properties: {} } },
          properties: {},
          required: [],
        },
        'Example',
      ),
    ).toThrow(name);
  });
});

// --- main() CLI behavior ---

describe('main() CLI', () => {
  it('exits 1 with usage message when no args given', () => {
    const result = runScript([]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage');
  });

  it('--check exits 0 when the committed file matches the contract', () => {
    const result = runScript(['--check', PURPOSE_CONFIG]);
    expect(result.status).toBe(0);
  });

  it('--check exits 1 when schema file does not exist', () => {
    const result = runScript(['--check', '/nonexistent/config.json']);
    expect(result.status).toBe(1);
  });
});

// --- against the real contracts ---
//
// Each defect below was invisible in synthetic fixtures: the generated schema stayed
// structurally valid and simply said less to the model.

describe('generateSchemaFile against real contracts', () => {
  const contract = (dir: string) => resolve(SDK_ROOT, '..', '..', 'evals', dir, 'config.json');

  it('keeps each grade band field distinguishable', () => {
    // Both fields $ref one GradeBand definition. With the siblings dropped they reach
    // the model with identical text, and they are the whole output.
    const { content } = generateSchemaFile(
      contract('text-complexity/ela-reading/grade-level-appropriateness'),
    );

    expect(content).toContain('Target grade band for the text at independent reading.');
    expect(content).toContain('A second grade band that could read and comprehend the text');
  });

  it('keeps every per-feature rubric line in a feedback contract', () => {
    // Each key_features property $refs one KeyFeatureAssessment and carries its own
    // criterion; dropping siblings replaces all of them with the shared sentence.
    const { content } = generateSchemaFile(contract('feedback/ela-writing/tone-appropriateness'));

    expect(content).toContain('Whether the language is neutral and professional');
    expect(content).toContain('Whether the feedback targets the work');
    expect(content).toContain('Whether any praise matches the actual quality of the work');
  });

  it('does not send the contract-level description to the model', () => {
    const { content } = generateSchemaFile(
      contract('text-complexity/ela-reading/vocabulary-complexity'),
    );

    expect(content).not.toContain('Final evaluator output for');
  });

  it('derives the path from the whole id, not the last segment', () => {
    const { outPath } = generateSchemaFile(
      contract('academic-standards-alignment/mathematics/math-standards-alignment'),
    );

    expect(toPosix(outPath)).toContain(
      'schemas/academic-standards-alignment/mathematics/math-standards-alignment.ts',
    );
  });

  it('names the export from the last segment, which is what a call site reads', () => {
    const { content } = generateSchemaFile(
      contract('text-complexity/ela-reading/purpose-clarity'),
    );

    expect(content).toContain('export const PurposeClarityOutputSchema');
  });

  it('types an integer input as number and leaves strings as strings', () => {
    const code = renderInputDeclarations(
      {
        type: 'object',
        required: ['text', 'source_count'],
        properties: {
          text: { type: 'string' },
          source_count: { type: 'integer' },
        },
      },
      'Widget',
    );

    expect(code).toContain('"text": string;');
    expect(code).toContain('"source_count": number;');
  });

  it('types Critical Thinking passages as a named object array', () => {
    const { content } = generateSchemaFile(
      contract('durable-skills/ela-writing/critical-thinking'),
    );

    expect(content).toContain('export interface SourcePassage {');
    expect(content).toContain('"title"?: string | null;');
    expect(content).toContain('"author"?: string | null;');
    expect(content).toContain('"text": string;');
    expect(content).toContain('"source_passages": SourcePassage[];');
    expect(content).toContain('"assignment_text": string;');
    expect(content).toContain('"essay_text": string;');
    expect(content).not.toContain('"source_count"');
    expect(content).not.toContain('"sources": string;');
  });

  it('names an input $def and types an array of it', () => {
    const code = renderInputDeclarations(
      {
        type: 'object',
        required: ['note', 'passages'],
        properties: {
          note: { type: 'string' },
          passages: {
            type: 'array',
            items: { $ref: '#/$defs/SourcePassage' },
          },
        },
        $defs: {
          SourcePassage: {
            type: 'object',
            required: ['text'],
            properties: {
              title: { type: 'string', description: 'Optional heading.' },
              author: { type: 'string' },
              text: { type: 'string' },
            },
          },
        },
      },
      'Widget',
    );

    expect(code).toContain('export interface SourcePassage {');
    expect(code).toContain('"title"?: string | null;');
    expect(code).toContain('"author"?: string | null;');
    expect(code).toContain('"text": string;');
    expect(code).toContain('"passages": SourcePassage[];');
    expect(code).toContain('"note": string;');
  });

  it('types an input absent from required as optional, and only that one', () => {
    const { content } = generateSchemaFile(contract('graphics/ela/graphics-complexity'));

    expect(content).toContain('"figure_labels"?: string | null;');
    expect(content).toContain('"text": string;');
    expect(content).toContain('"image_paths": string[];');
  });

  it('sends x-model-only fields to the model and omits them from what the caller receives', async () => {
    const { GraphicsComplexityResponseSchema, GraphicsComplexityOutputSchema } = await import(
      '../../../src/schemas/graphics/ela/graphics-complexity.js'
    );
    const modelOnly = ['graphics', 'joint_reading', 'aggregation_rule'];

    expect(Object.keys(GraphicsComplexityResponseSchema.shape)).toEqual(expect.arrayContaining(modelOnly));
    expect(Object.keys(GraphicsComplexityOutputSchema.shape).sort()).toEqual(['complexity_score', 'details', 'reasoning']);
  });

  it('emits a single OutputSchema when nothing is x-model-only', () => {
    const { content } = generateSchemaFile(contract('graphics/math/graphics-accuracy'));

    expect(content).not.toContain('ResponseSchema');
  });
});

// --- discovery ---
//
// `--all` replaces a hand-maintained list of contracts, so what it finds is worth
// pinning: a contract it silently skips is a file CI stops checking.

describe('discovery', () => {
  const REPO_ROOT = resolve(SDK_ROOT, '../..');

  it('finds every contract in the repo, and only contracts', () => {
    // Compared against an independent walk rather than a count: the wrong set of paths
    // with the right length would otherwise pass. A contract is any directory under evals/
    // holding a config.json: evals/<family>/<subject>/<evaluator>/, or
    // evals/<family>/<evaluator>/ for one spanning subjects. Directories starting with `_`
    // (shared schemas) or `.` hold none, the rule the Python generator bundles by too.
    const contractsUnder = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !/^[_.]/.test(entry.name))
        .flatMap((entry) => {
          const child = join(dir, entry.name);
          const config = join(child, 'config.json');
          return [...(existsSync(config) ? [config] : []), ...contractsUnder(child)];
        });
    const expected = contractsUnder(join(REPO_ROOT, 'evals')).sort();

    expect(discoverContracts()).toEqual(expected);
  });

  it('finds contracts with or without a subject directory, and skips _ and . directories', () => {
    // A multi-subject evaluator sits at <family>/<evaluator>/. Shared and checkpoint
    // directories hold no contracts even when a config.json lands in one, and only a file
    // named exactly config.json is a contract.
    const root = mkdtempSync(join(tmpdir(), 'discover-contracts-'));
    const write = (...segments: string[]) => {
      const path = join(root, ...segments);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '{}');
      return path;
    };
    const twoLevel = write('family', 'evaluator', 'config.json');
    const threeLevel = write('family', 'subject', 'evaluator', 'config.json');
    write('_shared', 'x', 'config.json');
    write('family', '.ipynb_checkpoints', 'config.json');
    write('family', 'other', 'my-config.json');

    expect(discoverContracts(root)).toEqual([twoLevel, threeLevel].sort());
  });

  it('selects exactly the modules carrying the generated marker', () => {
    // The marker is the only record of which modules are generated. If this drifts,
    // --all either skips a generated file or reports drift nobody can act on.
    const selected = generatedContracts().map((configPath) =>
      readFileSync(generateSchemaFile(configPath).outPath, 'utf-8'),
    );

    expect(selected.length).toBeGreaterThan(0);
    expect(selected.every((content) => content.startsWith(GENERATED_MARKER))).toBe(true);
  });

  it('skips every contract whose module is hand-written', () => {
    const generated = new Set(generatedContracts());
    const skipped = discoverContracts().filter((p) => !generated.has(p));

    for (const configPath of skipped) {
      let outPath: string;
      try {
        ({ outPath } = generateSchemaFile(configPath));
      } catch {
        continue;
      }
      if (!existsSync(outPath)) continue;
      expect(readFileSync(outPath, 'utf-8').startsWith(GENERATED_MARKER)).toBe(false);
    }
  });

  it('writes the marker it discovers by', () => {
    const { content } = generateSchemaFile(PURPOSE_CONFIG);

    expect(content.startsWith(GENERATED_MARKER)).toBe(true);
  });

  it('marks every generated module as generated in .gitattributes', () => {
    // Two lists that must agree: git reads .gitattributes statically, so it cannot be
    // derived. This makes a missing entry fail instead of quietly showing in diffs.
    const attributes = readFileSync(resolve(REPO_ROOT, '.gitattributes'), 'utf-8');
    const marked = new Set(
      attributes
        .split('\n')
        .filter((line) => line.includes('src/schemas/') && line.includes('linguist-generated=true'))
        .map((line) => line.split(' ')[0]),
    );

    const expected = generatedContracts().map((configPath) =>
      toPosix(relative(REPO_ROOT, generateSchemaFile(configPath).outPath)),
    );

    expect([...marked].sort()).toEqual([...expected].sort());
  });
});
