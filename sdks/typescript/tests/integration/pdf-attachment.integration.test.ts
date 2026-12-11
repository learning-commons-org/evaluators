import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { createProvider } from '../../src/providers/ai-sdk-provider.js';

/**
 * A PDF attachment, sent to a real model of each provider.
 *
 * The unit wire tests show a PDF reaches the AI SDK as a `file` part with its media type;
 * these show each vendor reads that part as a document. The fixture's pages each say
 * "Page N", so a model that answers without reading the file cannot get both fields right.
 *
 * ```bash
 * RUN_INTEGRATION_TESTS=true npm run test:integration -- pdf-attachment
 * ```
 * A provider whose key is not set is skipped.
 */

const RUN_INTEGRATION = process.env.RUN_INTEGRATION_TESTS === 'true';
const TIMEOUT_MS = 2 * 60 * 1000;

const PDF = new Uint8Array(readFileSync(join(process.cwd(), 'tests/fixtures/pdfs/3-pages.pdf')));
const SCHEMA = z.object({ page_count: z.number(), page_two_text: z.string() });
const MESSAGES = [
  { role: 'system' as const, content: 'Answer in the JSON shape requested, from the attached document only.' },
  { role: 'user' as const, content: 'How many pages does the attached PDF have, and what text is on its second page?' },
];

const CASES = [
  { type: 'openai', model: 'gpt-5.5', key: 'OPENAI_API_KEY' },
  { type: 'anthropic', model: 'claude-haiku-5-5', key: 'ANTHROPIC_API_KEY' },
  { type: 'google', model: 'gemini-3.8-flash', key: 'GOOGLE_API_KEY' },
] as const;

for (const { type, model, key } of CASES) {
  const apiKey = process.env[key];
  describe.skipIf(!RUN_INTEGRATION || !apiKey)(`PDF attachment on ${type}:${model}`, () => {
    it(
      'reads the attached document',
      async () => {
        const provider = createProvider({ type, model, apiKey });
        const response = await provider.generateStructured({
          messages: MESSAGES,
          schema: SCHEMA,
          attachments: [{ type: 'pdf', data: PDF, mediaType: 'application/pdf', position: 'before_text' }],
        });
        expect(response.data.page_count).toBe(3);
        expect(response.data.page_two_text).toMatch(/Page 2/);
      },
      TIMEOUT_MS,
    );
  });
}
