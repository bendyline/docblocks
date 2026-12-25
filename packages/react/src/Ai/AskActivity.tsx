import { stepLabel, stepsSummary } from '@bendyline/docblocks-engine/ai/ask-activity';
import type { AskStep } from '@bendyline/docblocks-engine/ai/ask-tools';

/**
 * What the model did to answer: each note it read and each search it ran.
 * While the turn runs it shows the latest step; afterwards it folds to a
 * line the person can open.
 */
export function AskActivity({ steps, running }: { steps: readonly AskStep[]; running: boolean }) {
  if (steps.length === 0) return null;
  const latest = steps[steps.length - 1]!;
  return (
    <details className="db-ai-ask-steps">
      <summary>
        {running ? (
          <span role="status">
            <span className="db-ai-spinner" aria-hidden="true" />
            {stepLabel(latest)}…
          </span>
        ) : (
          stepsSummary(steps)
        )}
      </summary>
      <ol>
        {steps.map((step, index) => (
          <li
            key={index}
            data-kind={step.kind}
            {...(step.kind === 'failed' ? { title: step.message } : {})}
          >
            {stepLabel(step)}
          </li>
        ))}
      </ol>
    </details>
  );
}
