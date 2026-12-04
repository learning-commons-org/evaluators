import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchJson } from '../api';

// Shapes of what the server returns: the SDK's EvaluationResult for this evaluator.
// Typed locally so the browser bundle never imports the SDK.
interface DetailedSummaryItem {
  factor: string;
  description: string;
  effect_on_complexity_dimension: string;
}
interface ScaffoldingItem {
  scaffolding_need: string;
  suggestion: string;
}
interface UseCaseItem {
  opportunity: string;
  suggestion: string;
}
interface MeaningComplexityEvaluation {
  evaluator: string;
  result: {
    complexity_score: string;
    reasoning: string;
    details: {
      detailed_summary: DetailedSummaryItem[];
      adjustment_and_scaffolding: ScaffoldingItem[];
      recommended_use_cases: UseCaseItem[];
    };
  };
  metadata: {
    model: string;
    processingTimeMs: number;
    tokenUsage: { inputTokens: number; outputTokens: number };
  };
}

// Pre-filled so the page can be run straight away; an original short fable.
const SAMPLE_TEXT = `The fox had always crossed the river with the others, leaping from stone to stone behind the old vixen. This spring the water ran high and fast, and the stones were gone.

The others turned back toward the den. "We will wait for summer," said the vixen. "The river will be kinder then."

The young fox stayed. She watched a branch spin past, then another, and saw how the current carried each one toward the bend, where the bank reached out and caught it. When the moon rose, she walked upstream, slipped into the cold water, and let the river take her to the bend.

In the morning the others found her on the far bank, shaking herself dry. The vixen looked at her for a long time and said nothing at all.`;

const LEVEL_LABELS: Record<string, string> = {
  slightly_complex: 'Slightly complex',
  moderately_complex: 'Moderately complex',
  very_complex: 'Very complex',
  exceedingly_complex: 'Exceedingly complex',
  more_context_needed: 'More context needed',
};

export default function MeaningComplexityPage() {
  const [grades, setGrades] = useState<string[]>([]);
  const [grade, setGrade] = useState('4');
  const [text, setText] = useState(SAMPLE_TEXT);
  const [evaluating, setEvaluating] = useState(false);
  const [evaluation, setEvaluation] = useState<MeaningComplexityEvaluation | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchJson('/api/meaning-complexity')
      .then((info: { supportedGrades: string[] }) => {
        setGrades(info.supportedGrades);
        setGrade((g) => (info.supportedGrades.includes(g) ? g : info.supportedGrades[0]));
      })
      .catch((err) => setError(err.message));
  }, []);

  async function handleEvaluate() {
    setEvaluating(true);
    setError('');
    setEvaluation(null);
    try {
      setEvaluation(
        await fetchJson('/api/meaning-complexity', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, grade_level: grade }),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setEvaluating(false);
    }
  }

  const canEvaluate = text.trim().length > 0 && grades.includes(grade) && !evaluating;
  const result = evaluation?.result;

  return (
    <main>
      <Link className="back" to="/">
        ← All evaluators
      </Link>
      <h1>Meaning Complexity</h1>
      <p className="subtitle">
        Rates how complex a literary text's meaning is for a grade 4 or 5 reader: how many layers
        of meaning it carries and how directly its theme is signaled.
      </p>

      <label>
        Grade
        <select value={grade} onChange={(e) => setGrade(e.target.value)} disabled={grades.length === 0}>
          {(grades.length ? grades : [grade]).map((g) => (
            <option key={g} value={g}>
              Grade {g}
            </option>
          ))}
        </select>
      </label>

      <label>
        Literary text
        <textarea rows={12} maxLength={10000} value={text} onChange={(e) => setText(e.target.value)} />
      </label>

      <button onClick={handleEvaluate} disabled={!canEvaluate}>
        {evaluating ? 'Evaluating… (this model can take a minute)' : 'Evaluate'}
      </button>

      {error && <p className="error">{error}</p>}

      {evaluation && result && (
        <section className="result">
          <div className="verdict">
            <span className={`level level-${result.complexity_score}`}>
              {LEVEL_LABELS[result.complexity_score] ?? result.complexity_score}
            </span>
            <span className="meta">
              {evaluation.metadata.model} · {(evaluation.metadata.processingTimeMs / 1000).toFixed(1)} s ·{' '}
              {evaluation.metadata.tokenUsage.inputTokens} in / {evaluation.metadata.tokenUsage.outputTokens} out
            </span>
          </div>
          <p className="reasoning">{result.reasoning}</p>

          <DetailTable
            title="Complexity factors"
            columns={['Factor', 'In the text', 'Effect on meaning']}
            rows={result.details.detailed_summary.map((d) => [d.factor, d.description, d.effect_on_complexity_dimension])}
          />
          <DetailTable
            title="Scaffolding"
            columns={['Need', 'Suggestion']}
            rows={result.details.adjustment_and_scaffolding.map((d) => [d.scaffolding_need, d.suggestion])}
          />
          <DetailTable
            title="Recommended uses"
            columns={['Opportunity', 'Suggestion']}
            rows={result.details.recommended_use_cases.map((d) => [d.opportunity, d.suggestion])}
          />

          <details>
            <summary>Raw response</summary>
            <pre className="output">{JSON.stringify(evaluation, null, 2)}</pre>
          </details>
        </section>
      )}
    </main>
  );
}

function DetailTable({ title, columns, rows }: { title: string; columns: string[]; rows: string[][] }) {
  return (
    <>
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p className="empty">None returned.</p>
      ) : (
        <table className="detail-table">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
