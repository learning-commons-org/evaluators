/**
 * Generates Zod schemas from evaluator config.json + output_schema.json files.
 *
 * Each evaluator's config.json declares `output_schema.$ref` pointing to a JSON Schema.
 * This script resolves internal $refs, converts to Zod, and writes a typed TypeScript
 * file to src/schemas/{domain}/{skill}/{evaluator}.ts, derived from the evaluator id.
 *
 * Usage (through the CLI entry, scripts/generate-schema-cli.ts):
 *   tsx scripts/generate-schema-cli.ts --all                  every already-generated module
 *   tsx scripts/generate-schema-cli.ts <config.json> [...]     named contracts
 *   tsx scripts/generate-schema-cli.ts --check <...>            verify instead of write
 *
 * The --check flag exits 1 if any generated file is out of sync (for CI).
 *
 * `--all` regenerates the modules that are already generated, identified by the marker
 * this script writes into them. To convert a hand-written module, run the generator on
 * its contract by name once; it gains the marker and `--all` picks it up from then on.
 */

import { parseSchema } from 'json-schema-to-zod';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SDK_ROOT = resolve(__dirname, '..');
const SRC_SCHEMAS = join(SDK_ROOT, 'src', 'schemas');
const EVALS_ROOT = resolve(SDK_ROOT, '..', '..', 'evals');

/** The header path is committed, so it uses `/` whatever separator the OS uses. */
function sourcePath(schemaPath: string): string {
  return relative(SDK_ROOT, schemaPath).split(sep).join('/');
}

/** Written into every generated module, and the only record of which modules are generated. */
export const GENERATED_MARKER = '// GENERATED — do not edit directly.';

type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
type JsonObject = { [key: string]: JsonValue };

interface EvaluatorConfig {
  evaluator: { id: string };
  input_schema?: { $ref: string };
  output_schema: { $ref: string };
}

interface GeneratedSchema {
  slug: string;
  outPath: string;
  content: string;
}

/**
 * Recursively resolves all internal $ref nodes using the schema's $defs map.
 * Strips $defs from the output — the resolved schema is self-contained.
 *
 * Keys sitting beside a `$ref` override the definition's own. That is what carries the
 * per-field meaning: several contracts point two or more fields at one definition and
 * distinguish them by a sibling `description`, which reaches the model as the field's
 * `.describe()`. Returning the bare definition makes those fields say the same thing.
 */
export function resolveRefs(node: JsonValue, defs: Record<string, JsonObject>): JsonValue {
  if (typeof node !== 'object' || node === null) return node;
  if (Array.isArray(node)) return node.map((item) => resolveRefs(item, defs));

  if ('$ref' in node && typeof node['$ref'] === 'string') {
    const key = node['$ref'].replace('#/$defs/', '');
    const def = defs[key];
    if (!def) throw new Error(`Cannot resolve $ref "${node['$ref']}": key "${key}" not found in $defs`);
    const siblings = Object.fromEntries(
      Object.entries(node).filter(([name]) => name !== '$ref'),
    );
    return resolveRefs({ ...def, ...siblings }, defs);
  }

  const result: JsonObject = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$defs') continue;
    result[k] = resolveRefs(v, defs);
  }
  return result;
}

/**
 * Converts a kebab-case or snake_case string to PascalCase.
 * e.g. "purpose" → "Purpose", "grade-level" → "GradeLevel"
 */
export function toPascalCase(str: string): string {
  return str
    .split(/[-_]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

/**
 * The TypeScript type for one schema node.
 *
 * A `$ref` to an object `$def` uses that key as the type name (`SourcePassage`). An array
 * is that item type plus `[]`, so an attached input's file paths are `string[]`. A declared
 * `enum` becomes a literal union. An `integer` becomes `number`. Anything else is `string`.
 * Bounds are not expressible in the type system, so they are enforced at runtime: by
 * `validateInputs`, and each file's `x-image` bounds by the image loader.
 */
function inputTsType(spec: JsonObject, defs: Record<string, JsonObject>): string {
  const ref = spec['$ref'];
  if (typeof ref === 'string') {
    const key = ref.replace('#/$defs/', '');
    const def = defs[key];
    if (!def) throw new Error(`Cannot resolve $ref "${ref}": key "${key}" not found in $defs`);
    if (def['type'] === 'object') return key;
    return inputTsType(def, defs);
  }

  if (spec['type'] === 'array') {
    const items = spec['items'];
    if (typeof items !== 'object' || items === null || Array.isArray(items)) {
      throw new Error('An array input declares no items schema');
    }
    return `${inputTsType(items, defs)}[]`;
  }

  const enumValues = spec['enum'];
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    return enumValues.map((v) => JSON.stringify(v)).join(' | ');
  }
  return spec['type'] === 'integer' ? 'number' : 'string';
}

/** One property line, optional when the object does not list it in `required`. */
function renderInputProperty(
  name: string,
  spec: JsonObject,
  defs: Record<string, JsonObject>,
  optional: boolean,
): string {
  const description = typeof spec['description'] === 'string' ? spec['description'] : undefined;
  const doc = description ? `  /** ${description} */\n` : '';
  const marker = optional ? '?' : '';
  // The validator accepts an explicit null for an optional field and treats it as
  // absent. The type has to say so, or a caller cannot pass the value the runtime allows.
  const type = optional ? `${inputTsType(spec, defs)} | null` : inputTsType(spec, defs);
  return `${doc}  ${JSON.stringify(name)}${marker}: ${type};`;
}

const DEF_NAME = /^[A-Z][A-Za-z0-9]*$/;

/** A `$defs` key is emitted as an interface name, so it has to be one, and not one we emit. */
function assertDefName(name: string, className: string): void {
  if (!DEF_NAME.test(name)) {
    throw new Error(`$defs key "${name}" is not a PascalCase identifier`);
  }
  if (name === `${className}Input` || name === `${className}Result`) {
    throw new Error(`$defs key "${name}" collides with a generated declaration`);
  }
}

/**
 * Named object types declared in an input schema's `$defs`, then the input type itself.
 *
 * The `$defs` key is the interface name. A property absent from `required` — on the
 * root or on a definition — is optional. The validator treats a missing or null
 * value there as absent.
 *
 * A root `oneOf` of `{ required: [name] }` alternatives, which the validator holds to
 * exactly one present, becomes a union with one member per alternative: that property
 * required, the others `null` at most. A caller passing both, or neither, fails to compile.
 */
export function renderInputDeclarations(schema: JsonObject, className: string): string {
  const defs = (schema['$defs'] ?? {}) as Record<string, JsonObject>;
  const properties = (schema['properties'] ?? {}) as Record<string, JsonObject>;
  const required = new Set((schema['required'] ?? []) as string[]);
  const names = Object.keys(properties);

  const interfaces = Object.entries(defs)
    .filter(([, def]) => def['type'] === 'object')
    .map(([name, def]) => {
      assertDefName(name, className);
      const defRequired = new Set((def['required'] ?? []) as string[]);
      const defProps = (def['properties'] ?? {}) as Record<string, JsonObject>;
      const body = Object.entries(defProps)
        .map(([prop, spec]) => renderInputProperty(prop, spec, defs, !defRequired.has(prop)))
        .join('\n');
      return `export interface ${name} {\n${body}\n}`;
    });

  const alternatives = ((schema['oneOf'] ?? []) as JsonObject[]).map((alt) => {
    const names = alt['required'];
    if (!Array.isArray(names) || names.length !== 1 || typeof names[0] !== 'string') {
      throw new Error(`oneOf alternative ${JSON.stringify(alt)} must be { "required": [<one property>] }`);
    }
    return names[0];
  });
  const body = names
    .filter((name) => !alternatives.includes(name))
    .map((name) => renderInputProperty(name, properties[name], defs, !required.has(name)))
    .join('\n');
  if (alternatives.length === 0) {
    return [...interfaces, `export type ${className}Input = {\n${body}\n};`].join('\n\n');
  }
  const members = alternatives.map((chosen) => {
    const lines = alternatives.map((name) =>
      name === chosen ? renderInputProperty(name, properties[name], defs, false) : `  ${JSON.stringify(name)}?: null;`,
    );
    return `{\n${lines.join('\n')}\n}`;
  });
  const union = `(\n  | ${members.join('\n  | ')}\n)`;
  const input = `export type ${className}Input = ${body ? `{\n${body}\n} & ` : ''}${union};`;
  return [...interfaces, input].join('\n\n');
}

/** The input type for a contract, or `undefined` when it declares no input schema. */
function renderInputType(
  configDir: string,
  config: EvaluatorConfig,
  className: string,
): { code: string; source: string } | undefined {
  if (!config.input_schema?.$ref) return undefined;

  const schemaPath = resolve(configDir, config.input_schema.$ref);
  const schema = JSON.parse(readFileSync(schemaPath, 'utf-8')) as JsonObject;
  if (Object.keys((schema['properties'] ?? {}) as object).length === 0) return undefined;

  return {
    code: renderInputDeclarations(schema, className),
    source: sourcePath(schemaPath),
  };
}

/**
 * The top-level output properties marked `x-model-only`.
 *
 * The model must still fill them in, so they stay in the schema it is sent; the caller's
 * schema omits them. `config.schema.json` states the rule.
 */
function modelOnlyFields(schema: JsonObject): string[] {
  const properties = (schema['properties'] ?? {}) as Record<string, JsonObject>;
  return Object.keys(properties).filter((name) => properties[name]['x-model-only'] === true);
}

/**
 * Generates the content of a Zod schema TypeScript file from a config.json path.
 * Returns slug, output path, and file content.
 */
export function generateSchemaFile(configPath: string): GeneratedSchema {
  const absConfigPath = resolve(configPath);
  const configDir = dirname(absConfigPath);

  const config = JSON.parse(readFileSync(absConfigPath, 'utf-8')) as EvaluatorConfig;

  if (!config.evaluator?.id) throw new Error(`config.json missing evaluator.id: ${configPath}`);
  if (!config.output_schema?.$ref) throw new Error(`config.json missing output_schema.$ref: ${configPath}`);

  // The path comes from the whole id, matching where the evaluator's own module lives,
  // so two evaluators sharing a last segment cannot overwrite each other. The exported
  // names come from the last segment alone, which is what reads well at a call site.
  const segments = config.evaluator.id.split('.').map((part) => part.replace(/_/g, '-'));
  const slug = segments[segments.length - 1];
  const className = toPascalCase(slug);

  const schemaPath = resolve(configDir, config.output_schema.$ref);
  const rawSchema = JSON.parse(readFileSync(schemaPath, 'utf-8')) as JsonObject;

  const defs = (rawSchema['$defs'] ?? {}) as Record<string, JsonObject>;
  const resolved = resolveRefs(rawSchema, defs) as JsonObject;

  // A root `description` describes the contract, not a field the model fills in, and
  // several are notes to maintainers. Per-field descriptions are kept.
  delete resolved['description'];

  const modelOnly = modelOnlyFields(resolved);
  const zodCode = parseSchema(resolved);

  const relSchemaPath = sourcePath(schemaPath);
  const input = renderInputType(configDir, config, className);

  const content = [
    GENERATED_MARKER,
    `// Source: ${relSchemaPath}`,
    ...(input ? [`//         ${input.source}`] : []),
    `// Regenerate: npm run generate:schemas`,
    ``,
    `import { z } from 'zod';`,
    ``,
    ...(input ? [`/** What this evaluator accepts, from its input schema. */`, input.code, ``] : []),
    ...(modelOnly.length
      ? [
          `/** What the model is asked for: the output plus the working fields its contract marks \`x-model-only\`. */`,
          `// prettier-ignore`,
          `export const ${className}ResponseSchema = ${zodCode};`,
          ``,
          `/** What the caller receives: the response without its \`x-model-only\` fields. */`,
          `export const ${className}OutputSchema = ${className}ResponseSchema.omit({ ${modelOnly.map((n) => `${JSON.stringify(n)}: true`).join(', ')} });`,
        ]
      : [`// prettier-ignore`, `export const ${className}OutputSchema = ${zodCode};`]),
    ``,
    `export type ${className}Result = z.infer<typeof ${className}OutputSchema>;`,
    ``,
  ].join('\n');

  return {
    slug,
    outPath: join(SRC_SCHEMAS, ...segments) + '.ts',
    content,
  };
}

/**
 * Every evaluator contract under `evalsRoot`: each `config.json` at any depth, so both
 * `<family>/<subject>/<evaluator>/` and `<family>/<evaluator>/` (an evaluator spanning
 * subjects) are found. Directories starting with `_` (shared schemas) or `.` (editor and
 * notebook checkpoints) hold no contracts — the rule the Python generator bundles by too.
 * Sorted so console output and the order files are written stay stable across platforms,
 * whatever order the directory walk returns.
 */
export function discoverContracts(evalsRoot: string = EVALS_ROOT): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return /^[_.]/.test(entry.name) ? [] : walk(path);
      return entry.name === 'config.json' ? [path] : [];
    });
  return walk(evalsRoot).sort();
}

/**
 * The contracts whose committed module is generated. Modules still hand-written are
 * skipped: the generator's output for them differs wholesale, so including them would
 * report drift that no one can act on without converting them first. A contract the
 * generator cannot render is not one of those: that exception fails the check.
 */
export function generatedContracts(): string[] {
  return discoverContracts().filter((configPath) => {
    const { outPath } = generateSchemaFile(configPath);
    return existsSync(outPath) && readFileSync(outPath, 'utf-8').startsWith(GENERATED_MARKER);
  });
}

export function main(args: string[]): void {
  const checkMode = args.includes('--check');
  const allMode = args.includes('--all');
  const named = args.filter((a) => a !== '--check' && a !== '--all');

  if (allMode && named.length > 0) {
    console.error('Pass either --all or explicit config paths, not both.');
    process.exit(1);
  }

  const configPaths = allMode ? generatedContracts() : named;

  if (configPaths.length === 0) {
    console.error('Usage: generate-schema-cli.ts [--check] (--all | <config.json> [...])');
    process.exit(1);
  }

  let hasErrors = false;

  for (const configPath of configPaths) {
    try {
      const { slug, outPath, content } = generateSchemaFile(configPath);

      if (checkMode) {
        if (!existsSync(outPath)) {
          console.error(`✗  ${slug}: ${outPath} does not exist. Run: npm run generate:schemas`);
          hasErrors = true;
          continue;
        }
        const existing = readFileSync(outPath, 'utf-8');
        if (existing !== content) {
          console.error(`✗  ${slug}: ${outPath} is out of sync. Run: npm run generate:schemas`);
          hasErrors = true;
        } else {
          console.log(`✓  ${slug}: up to date`);
        }
      } else {
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, content, 'utf-8');
        console.log(`Generated ${outPath}`);
      }
    } catch (err) {
      console.error(`Error processing ${configPath}: ${err instanceof Error ? err.message : err}`);
      hasErrors = true;
    }
  }

  if (hasErrors) process.exit(1);
}
