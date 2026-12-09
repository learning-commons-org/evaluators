import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspectPdf, loadPdf, type PdfBounds } from '../../../src/features/pdf-source.js';
import { InputValidationError } from '../../../src/errors.js';

/**
 * The cross-SDK PDF cases (SDK spec §4.3): every file accepted with the page count the
 * manifest gives, or refused with exactly its message. The Python SDK runs the same cases.
 */

const ROOT = join(process.cwd(), '../conformance/pdf');
const manifest = JSON.parse(readFileSync(join(ROOT, 'cases.json'), 'utf8')) as {
  field: string;
  bounds: PdfBounds;
  cases: { file: string; why: string; pages?: number; error?: string }[];
};

describe('PDF conformance', () => {
  for (const { file, why, pages, error } of manifest.cases) {
    const path = join(ROOT, 'files', file);
    it(`${file}: ${why}`, async () => {
      const loading = loadPdf(manifest.field, path, manifest.bounds);
      if (error === undefined) {
        await expect(loading).resolves.toEqual({ type: 'pdf', data: new Uint8Array(readFileSync(path)), mediaType: 'application/pdf' });
        await expect(inspectPdf(readFileSync(path))).resolves.toEqual({ status: 'readable', pages });
      } else {
        const message = error.replaceAll('{field}', manifest.field).replaceAll('{path}', path);
        await expect(loading).rejects.toThrow(new InputValidationError(message));
      }
    });
  }
});
