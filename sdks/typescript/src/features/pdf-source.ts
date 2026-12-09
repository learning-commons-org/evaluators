import { InputValidationError } from '../errors.js';
import { readAttachedFile } from './file-source.js';
import type { PdfAttachment, PdfMediaType } from '../providers/base.js';

/**
 * Loading a PDF input for a document evaluator, as SDK spec §4.3 lays out.
 *
 * A contract declares an attached input as an array of local file paths, and bounds each
 * file with an `x-pdf` block on the array's items. Each path is read in the caller's
 * environment, and its bytes leave only as part of the model request. The format is taken
 * from the file's own bytes and the page count from the document itself, so a mislabelled
 * or overlong file is caught before a paid call. An encrypted PDF is refused: no model can
 * read one that needs a password, and some vendors refuse any encryption.
 */

/** The per-file bounds a contract declares in `x-pdf`, as the SDK reads them. */
export interface PdfBounds {
  formats: readonly PdfMediaType[];
  detect: 'signature';
  min_bytes: number;
  max_bytes: number;
  min_pages: number;
  max_pages: number;
}

/** What {@link inspectPdf} finds in a PDF's bytes. */
export type PdfInspection =
  | { status: 'readable'; pages: number }
  | { status: 'encrypted' }
  | { status: 'unreadable' };

/** PDF readers accept the header anywhere in the first 1024 bytes, after junk such as a BOM. */
const HEADER = Buffer.from('%PDF-', 'latin1');
const HEADER_WINDOW = 1024;
/** The trailer must end the file, within the same window: a file cut short is refused, not rebuilt. */
const STARTXREF = Buffer.from('startxref', 'latin1');
const EOF = Buffer.from('%%EOF', 'latin1');

/**
 * What a PDF's bytes hold, whatever the file is named: its page count when it is a
 * readable, unencrypted PDF with at least one page. No pages counts as unreadable.
 */
export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = buffer.indexOf(HEADER);
  if (header === -1 || header > HEADER_WINDOW - HEADER.length) return { status: 'unreadable' };
  const tail = buffer.subarray(Math.max(0, buffer.length - HEADER_WINDOW));
  const startxref = tail.indexOf(STARTXREF);
  if (startxref === -1 || tail.indexOf(EOF, startxref + STARTXREF.length) === -1) return { status: 'unreadable' };
  // Imported here so an SDK user with no PDF evaluator never loads the PDF library.
  const { PDFDocument, EncryptedPDFError } = await import('@cantoo/pdf-lib');
  try {
    const pages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
    return pages > 0 ? { status: 'readable', pages } : { status: 'unreadable' };
  } catch (error) {
    return { status: error instanceof EncryptedPDFError ? 'encrypted' : 'unreadable' };
  }
}

/**
 * Read the PDF at `path` and return it as an attachment, enforcing every bound the contract
 * declares for it.
 *
 * @param field the input's name and position, for error messages (e.g. `resource_pdf_paths[0]`)
 * @param path a local file path, absolute or relative to the working directory
 * @param bounds the contract's `x-pdf` block for this input
 * @throws {InputValidationError} if the file cannot be read, is not a readable PDF by its
 * bytes, is encrypted, or falls outside the declared size or page bounds
 */
export async function loadPdf(field: string, path: string, bounds: PdfBounds): Promise<Omit<PdfAttachment, 'position'>> {
  const data = await readAttachedFile(field, path, bounds);

  const pdf = bounds.formats.includes('application/pdf') ? await inspectPdf(data) : { status: 'unreadable' as const };
  if (pdf.status === 'unreadable') {
    throw new InputValidationError(`${field}: "${path}" is not a readable PDF, judged by its bytes, not its name.`);
  }
  if (pdf.status === 'encrypted') {
    throw new InputValidationError(
      `${field}: "${path}" is encrypted; send the PDF without a password or permission restrictions.`,
    );
  }
  if (pdf.pages < bounds.min_pages || pdf.pages > bounds.max_pages) {
    throw new InputValidationError(
      `${field}: "${path}" has ${pdf.pages} page${pdf.pages === 1 ? '' : 's'}; it must have ` +
        `${bounds.min_pages} to ${bounds.max_pages}.`,
    );
  }

  return { type: 'pdf', data, mediaType: 'application/pdf' };
}
