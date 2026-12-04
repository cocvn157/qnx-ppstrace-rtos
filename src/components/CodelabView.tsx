import { useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink
} from 'lucide-react';
import { CODELAB_STEPS } from '../engine/codelabData.ts';
import { QNX_TARGET_FILES } from '../engine/targetSources.ts';
import type { ScenarioId } from '../engine/types.ts';

interface CodelabViewProps {
  onOpenInWorkbench: (scenarioId: ScenarioId, applyFix?: boolean) => void;
}

export function CodelabView({ onOpenInWorkbench }: CodelabViewProps) {
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const step = CODELAB_STEPS[activeStepIdx];
  const chosenOptionId = selectedAnswers[step.id];
  const chosenOption = step.check.options.find((o) => o.id === chosenOptionId);

  const completedStepIds = new Set(
    CODELAB_STEPS.filter((s) => {
      const picked = selectedAnswers[s.id];
      return s.check.options.some((o) => o.id === picked && o.correct);
    }).map((s) => s.id)
  );
  const progressPct = Math.round((completedStepIds.size / CODELAB_STEPS.length) * 100);

  const handleCopyCode = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(step.code);
    }
    setCopiedId(step.id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <main className="codelab-shell" aria-label="QNX 8.0 /pps interactive codelab">
      <aside className="codelab-rail" aria-label="Codelab curriculum steps">
        <div>
          <div className="progress-header">
            <span style={{ fontWeight: 600, color: '#111827' }}>QNX 8.0 /pps Codelab</span>
            <span className="mono tabular" data-testid="codelab-progress">
              {completedStepIds.size} / {CODELAB_STEPS.length} verified
            </span>
          </div>
          <div className="progress-track" style={{ marginTop: 8 }}>
            <div className="progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
        </div>

        <nav className="step-nav-list" aria-label="Codelab steps">
          {CODELAB_STEPS.map((s, idx) => {
            const isDone = completedStepIds.has(s.id);
            const isActive = idx === activeStepIdx;
            return (
              <button
                key={s.id}
                type="button"
                className={`step-nav-btn ${isActive ? 'active' : ''} ${isDone ? 'done' : ''}`}
                onClick={() => setActiveStepIdx(idx)}
                aria-current={isActive ? 'step' : undefined}
              >
                <span className="step-num-badge mono tabular">
                  {isDone ? <Check size={12} strokeWidth={2} /> : s.stepNumber}
                </span>
                <span className="step-nav-label">
                  <span className="step-nav-title">{s.title}</span>
                  <span className="step-nav-meta mono tabular">{s.durationMin} min</span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="target-mini-list">
          <p className="target-mini-title">QNX 8.0 C11 target sources</p>
          {QNX_TARGET_FILES.map((f) => (
            <div key={f.filename} className="target-mini-item">
              <div className="mono" style={{ fontWeight: 600, color: '#111827' }}>
                {f.path}
              </div>
              <div style={{ color: '#6B7280', marginTop: 2 }}>{f.summary}</div>
            </div>
          ))}
        </div>
      </aside>

      <article className="codelab-content" data-testid="codelab-step-content">
        <div className="codelab-step-kicker">
          <span className="mono tabular">
            Step {step.stepNumber} of {CODELAB_STEPS.length} · Estimated {step.durationMin} min
          </span>
          <button
            type="button"
            className="btn-secondary"
            onClick={() =>
              onOpenInWorkbench(step.workbenchLink.scenarioId, step.workbenchLink.applyFix)
            }
            data-testid="open-in-workbench-btn"
          >
            <ExternalLink size={14} strokeWidth={1.5} />
            <span>{step.workbenchLink.label}</span>
          </button>
        </div>

        <h2 className="codelab-step-title">{step.title}</h2>

        <p className="codelab-objective">
          <strong>Objective:</strong> {step.objective}
        </p>

        <div className="codelab-prose">
          {step.explanation.map((para, idx) => (
            <p key={idx}>{para}</p>
          ))}
        </div>

        <div className="code-card">
          <div className="code-card-head">
            <span className="mono">{step.codeTitle}</span>
            <button type="button" className="btn-secondary" onClick={handleCopyCode}>
              <Copy size={13} strokeWidth={1.5} />
              <span>{copiedId === step.id ? 'Copied' : 'Copy snippet'}</span>
            </button>
          </div>
          <pre className="mono">{step.code}</pre>
        </div>

        <div className="check-card" aria-label="Step verification check">
          <p className="check-question">Check your understanding: {step.check.question}</p>
          <div className="check-options">
            {step.check.options.map((opt) => {
              const isSelected = chosenOptionId === opt.id;
              let stateCls = '';
              if (isSelected) {
                stateCls = opt.correct ? 'selected-correct' : 'selected-wrong';
              }
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`check-option ${stateCls}`}
                  onClick={() =>
                    setSelectedAnswers((prev) => ({
                      ...prev,
                      [step.id]: opt.id
                    }))
                  }
                >
                  <span className="step-num-badge mono">{opt.id.toUpperCase()}</span>
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
          {chosenOption && (
            <p
              className={`check-feedback ${chosenOption.correct ? 'correct' : 'wrong'}`}
              data-testid="check-feedback"
            >
              {chosenOption.explanation}
            </p>
          )}
        </div>

        <div className="codelab-footer">
          <button
            type="button"
            className="btn-secondary"
            disabled={activeStepIdx === 0}
            onClick={() => setActiveStepIdx((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft size={14} strokeWidth={1.5} />
            <span>Previous step</span>
          </button>

          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              if (activeStepIdx < CODELAB_STEPS.length - 1) {
                setActiveStepIdx((i) => i + 1);
              } else {
                onOpenInWorkbench('hvac-storm', false);
              }
            }}
          >
            {activeStepIdx < CODELAB_STEPS.length - 1 ? (
              <>
                <span>Next step</span>
                <ChevronRight size={14} strokeWidth={1.5} />
              </>
            ) : (
              <>
                <span>Launch Host Workbench</span>
                <ArrowRight size={14} strokeWidth={1.5} />
              </>
            )}
          </button>
        </div>
      </article>
    </main>
  );
}
