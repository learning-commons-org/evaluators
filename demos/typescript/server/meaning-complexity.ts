import type { Express, Request, Response } from 'express';
import {
  InputValidationError,
  MeaningComplexityEvaluator,
  type MeaningComplexityInput,
} from '@learning-commons/evaluators';

const MAX_TEXT_LENGTH = 10_000;

// Registers the Meaning Complexity API routes. Without GOOGLE_API_KEY the routes
// still mount but return 503, so the rest of the demo runs without it.
export function registerMeaningComplexity(app: Express): void {
  const { metadata } = MeaningComplexityEvaluator;
  const grades = [...metadata.supportedGrades];

  // The page reads the grades from here rather than hard-coding them, so they
  // follow the SDK's contract.
  app.get('/api/meaning-complexity', (_req, res) => {
    res.json({ name: metadata.name, description: metadata.description, supportedGrades: grades });
  });

  const { GOOGLE_API_KEY } = process.env;
  if (!GOOGLE_API_KEY) {
    const message = 'Meaning Complexity is disabled: set GOOGLE_API_KEY in .env';
    console.warn(`⚠︎  ${message}`);
    app.post('/api/meaning-complexity', (_req: Request, res: Response) =>
      res.status(503).json({ error: message }),
    );
    return;
  }

  const evaluator = new MeaningComplexityEvaluator({ googleApiKey: GOOGLE_API_KEY });

  app.post('/api/meaning-complexity', async (req, res) => {
    const { text, grade_level } = req.body ?? {};
    if (
      typeof text !== 'string' ||
      text.trim().length === 0 ||
      text.length > MAX_TEXT_LENGTH ||
      typeof grade_level !== 'string' ||
      !grades.includes(grade_level)
    ) {
      res.status(400).json({
        error: `text (non-empty, ≤${MAX_TEXT_LENGTH} chars) and grade_level (one of ${grades.join(', ')}) are required`,
      });
      return;
    }
    try {
      // grade_level was checked against the supported grades above.
      const input = { text, grade_level } as MeaningComplexityInput;
      res.json(await evaluator.evaluate(input));
    } catch (err) {
      const status = err instanceof InputValidationError ? 400 : 500;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
