import {
  Activity,
  BookOpen,
  CheckCircle2,
  GitBranch,
  RotateCcw,
  ShieldCheck,
  ShieldAlert,
  Wrench
} from 'lucide-react';
import type { PpsAnalysisReport, ScenarioId, ScenarioPreset } from '../engine/types.ts';

interface TopBarProps {
  route: 'workbench' | 'codelab';
  onRouteChange: (route: 'workbench' | 'codelab') => void;
  scenarios: ScenarioPreset[];
  activeScenario: ScenarioPreset;
  onScenarioSelect: (id: ScenarioId) => void;
  report: PpsAnalysisReport;
  applyFix: boolean;
  onToggleFix: () => void;
}

export function TopBar({
  route,
  onRouteChange,
  scenarios,
  activeScenario,
  onScenarioSelect,
  report,
  applyFix,
  onToggleFix
}: TopBarProps) {
  const isNominalOnly = activeScenario.id === 'nominal-cockpit';

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand-group">
          <span className="brand-mark" aria-hidden="true">
            <GitBranch size={16} strokeWidth={1.75} />
          </span>
          <div>
            <h1 className="brand-title">QnxPpsTrace</h1>
          </div>
          <span className="brand-meta mono">QNX 8.0 /pps Bus Inspector</span>
        </div>

        <nav className="route-tabs" aria-label="Workspace navigation">
          <button
            type="button"
            className={`route-tab ${route === 'workbench' ? 'active' : ''}`}
            onClick={() => onRouteChange('workbench')}
            aria-current={route === 'workbench' ? 'page' : undefined}
          >
            <Activity size={15} strokeWidth={1.5} />
            <span>Host Workbench</span>
          </button>
          <button
            type="button"
            className={`route-tab ${route === 'codelab' ? 'active' : ''}`}
            onClick={() => onRouteChange('codelab')}
            aria-current={route === 'codelab' ? 'page' : undefined}
          >
            <BookOpen size={15} strokeWidth={1.5} />
            <span>Interactive Codelab</span>
          </button>
        </nav>

        <div className="topbar-actions">
          <span
            className={`crc-pill mono tabular ${report.crcValid ? '' : 'invalid'}`}
            title={`IEEE 802.3 CRC-32: ${report.computedCrc32Hex}`}
          >
            {report.crcValid ? (
              <ShieldCheck size={14} strokeWidth={1.5} />
            ) : (
              <ShieldAlert size={14} strokeWidth={1.5} />
            )}
            <span>{report.crcValid ? 'CRC-32 Verified' : 'CRC-32 Mismatch'}</span>
            <span>{report.computedCrc32Hex}</span>
          </span>

          {route === 'workbench' && (
            <button
              type="button"
              className={`btn-primary ${applyFix ? 'applied' : ''}`}
              disabled={isNominalOnly}
              onClick={onToggleFix}
              data-testid="toggle-fix-btn"
            >
              {isNominalOnly ? (
                <>
                  <CheckCircle2 size={15} strokeWidth={1.5} />
                  <span>Verified clean</span>
                </>
              ) : applyFix ? (
                <>
                  <RotateCcw size={15} strokeWidth={1.5} />
                  <span>Revert to baseline</span>
                </>
              ) : (
                <>
                  <Wrench size={15} strokeWidth={1.5} />
                  <span>{activeScenario.fixButtonLabel}</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {route === 'workbench' && (
        <div className="scenario-bar">
          <div className="scenario-bar-inner">
            <div className="scenario-pills" role="tablist" aria-label="QNX trace scenarios">
              {scenarios.map((s) => {
                const dotClass =
                  s.id === 'nominal-cockpit'
                    ? 'dot-emerald'
                    : s.id === 'medical-schema-drift'
                      ? 'dot-amber'
                      : 'dot-vermilion';
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={s.id === activeScenario.id}
                    className={`scenario-pill ${s.id === activeScenario.id ? 'active' : ''}`}
                    onClick={() => onScenarioSelect(s.id)}
                  >
                    <span className={`status-dot ${dotClass}`} aria-hidden="true" />
                    <span>{s.shortLabel}</span>
                  </button>
                );
              })}
            </div>

            <div className="kpi-strip tabular" aria-label="Trace telemetry summary">
              <div className="kpi-item">
                <span className="kpi-label">Delta rate</span>
                <span
                  className={`kpi-value mono ${
                    report.cyclicStorms.length > 0 ? 'critical' : 'nominal'
                  }`}
                >
                  {report.overallDeltaRateHz.toFixed(1)} Hz
                </span>
              </div>
              <div className="kpi-item">
                <span className="kpi-label">Wakeups</span>
                <span className="kpi-value mono">{report.estimatedWakeupsPerSec}/s</span>
              </div>
              <div className="kpi-item">
                <span className="kpi-label">Peak lag</span>
                <span
                  className={`kpi-value mono ${
                    report.peakReadLagUs >= 15000 ? 'warning' : ''
                  }`}
                >
                  {report.peakReadLagUs >= 1000
                    ? `${(report.peakReadLagUs / 1000).toFixed(1)} ms`
                    : `${report.peakReadLagUs} us`}
                </span>
              </div>
              <div className="kpi-item">
                <span className="kpi-label">Drops</span>
                <span
                  className={`kpi-value mono ${
                    report.totalDroppedFrames > 0 ? 'critical' : ''
                  }`}
                >
                  {report.totalDroppedFrames}
                </span>
              </div>
              <div className="kpi-item">
                <span className="kpi-label">Faults</span>
                <span
                  className={`kpi-value mono ${
                    report.health === 'critical'
                      ? 'critical'
                      : report.health === 'degraded'
                        ? 'warning'
                        : 'nominal'
                  }`}
                  data-testid="kpi-fault-count"
                >
                  {report.totalFaults}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
