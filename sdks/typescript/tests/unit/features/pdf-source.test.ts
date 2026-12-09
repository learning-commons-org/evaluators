import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPdf, type PdfBounds } from '../../../src/features/pdf-source.js';

/**
 * What the shared cases in sdks/conformance/pdf cannot express: the error paths around the
 * checks. pdf-conformance.test.ts runs those cases.
 */

const BOUNDS: PdfBounds = {
  formats: ['application/pdf'],
  detect: 'signature',
  min_bytes: 64,
  max_bytes: 16 * 1024 * 1024,
  min_pages: 1,
  max_pages: 3,
};
const threePages = new Uint8Array(readFileSync(join(process.cwd(), 'tests/fixtures/pdfs/3-pages.pdf')));

describe('loadPdf', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdf-source-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, bytes: Uint8Array) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return path;
  };

  it('refuses every file when the bounds accept no PDF format', async () => {
    const path = file('three.pdf', threePages);
    await expect(loadPdf('f', path, BOUNDS)).resolves.toMatchObject({ type: 'pdf' });
    await expect(loadPdf('f', path, { ...BOUNDS, formats: [] })).rejects.toThrow(/not a readable PDF/);
  });

  it('refuses a path that is a directory or does not exist, as every attachment kind does', async () => {
    await expect(loadPdf('f', dir, BOUNDS)).rejects.toThrow(/is not a regular file/);
    await expect(loadPdf('f', join(dir, 'missing.pdf'), BOUNDS)).rejects.toThrow(/^f: could not read file/);
  });

  it('returns the exact bytes it read', async () => {
    await expect(loadPdf('f', file('w.dat', threePages), BOUNDS)).resolves.toEqual({
      type: 'pdf',
      data: threePages,
      mediaType: 'application/pdf',
    });
  });
});
