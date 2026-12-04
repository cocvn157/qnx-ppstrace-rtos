import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import { analyzePpsTrace, compareCounterfactual } from './engine/analyzer.ts';
import { SCENARIO_LIST, SCENARIOS } from './engine/scenarios.ts';
import type { ScenarioId } from './engine/types.ts';
import { TopBar } from './components/TopBar.tsx';
import { PpsGraphPanel } from './components/PpsGraphPanel.tsx';
import { RateTimelineChart } from './components/RateTimelineChart.tsx';
import { WireFrameInspector } from './components/WireFrameInspector.tsx';
import { DiagnosticsPanel } from './components/DiagnosticsPanel.tsx';
import { CodelabView } from './components/CodelabView.tsx';

function getRouteFromHash(): 'workbench' | 'codelab' {
  if (typeof window === 'undefined') return 'workbench';
  return window.location.hash.toLowerCase().startsWith('#codelab') ? 'codelab' : 'workbench';
}

export default function App() {
  const [route, setRoute] = useState<'workbench' | 'codelab'>(() => getRouteFromHash());
  const [scenarioId, setScenarioId] = useState<ScenarioId>('hvac-storm');
  const [applyFix, setApplyFix] = useState(false);
  const [selectedFrameIdx, setSelectedFrameIdx] = useState(0);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedBucketIdx, setSelectedBucketIdx] = useState<number | null>(null);

  useEffect(() => {
    const onHashChange = () => {
      setRoute(getRouteFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleRouteChange = (nextRoute: 'workbench' | 'codelab') => {
    setRoute(nextRoute);
    if (typeof window !== 'undefined') {
      const targetHash = nextRoute === 'codelab' ? '#codelab' : '#workbench';
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', targetHash);
      }
    }
  };

  const activeScenario = SCENARIOS[scenarioId];
  const activeBundle = applyFix ? activeScenario.mitigatedBundle : activeScenario.baselineBundle;

  const baselineReport = useMemo(
    () => analyzePpsTrace(activeScenario.baselineBundle, activeScenario.contracts),
    [activeScenario]
  );
  const mitigatedReport = useMemo(
    () => analyzePpsTrace(activeScenario.mitigatedBundle, activeScenario.contracts),
    [activeScenario]
  );
  const activeReport = applyFix ? mitigatedReport : baselineReport;
  const comparison = useMemo(
    () => compareCounterfactual(baselineReport, mitigatedReport),
    [baselineReport, mitigatedReport]
  );

  const handleScenarioSelect = (id: ScenarioId) => {
    setScenarioId(id);
    setApplyFix(false);
    setSelectedFrameIdx(0);
    setSelectedNodeId(null);
    setSelectedBucketIdx(null);
  };

  const handleToggleFix = () => {
    setApplyFix((prev) => !prev);
    setSelectedFrameIdx(0);
    setSelectedNodeId(null);
    setSelectedBucketIdx(null);
  };

  const handleOpenFromCodelab = (targetScenario: ScenarioId, fix = false) => {
    setScenarioId(targetScenario);
    setApplyFix(fix);
    setSelectedFrameIdx(0);
    setSelectedNodeId(null);
    setSelectedBucketIdx(null);
    handleRouteChange('workbench');
  };

  const filteredFrames = useMemo(() => {
    if (!selectedNodeId) return activeBundle.frames;
    if (selectedNodeId.startsWith('proc:')) {
      const pid = Number(selectedNodeId.slice(5));
      return activeBundle.frames.filter(
        (f) => f.publisherPid === pid || f.subscriberPid === pid
      );
    }
    if (selectedNodeId.startsWith('obj:')) {
      const objPath = selectedNodeId.slice(4);
      return activeBundle.frames.filter((f) => f.objectPath === objPath);
    }
    return activeBundle.frames;
  }, [activeBundle.frames, selectedNodeId]);

  const selectedNodeLabel = useMemo(() => {
    if (!selectedNodeId) return null;
    const node = activeReport.graph.nodes.find((n) => n.id === selectedNodeId);
    return node ? node.label : selectedNodeId;
  }, [activeReport.graph.nodes, selectedNodeId]);

  const handleJumpToFrameId = (frameId: string) => {
    setSelectedNodeId(null);
    const idx = activeBundle.frames.findIndex((f) => f.id === frameId);
    if (idx >= 0) {
      setSelectedFrameIdx(idx);
    }
  };

  const bannerClass =
    activeReport.health === 'critical'
      ? 'fault-active'
      : activeReport.health === 'degraded'
        ? 'warn-active'
        : '';

  return (
    <div className="app-shell">
      <TopBar
        route={route}
        onRouteChange={handleRouteChange}
        scenarios={SCENARIO_LIST}
        activeScenario={activeScenario}
        onScenarioSelect={handleScenarioSelect}
        report={activeReport}
        applyFix={applyFix}
        onToggleFix={handleToggleFix}
      />

      {route === 'workbench' ? (
        <main className="workbench-main">
          <div className={`counterfactual-banner ${bannerClass}`} data-testid="status-banner">
            <div className="banner-left">
              {activeReport.health === 'critical' ? (
                <ShieldAlert size={16} strokeWidth={1.5} />
              ) : activeReport.health === 'degraded' ? (
                <AlertTriangle size={16} strokeWidth={1.5} />
              ) : (
                <CheckCircle2 size={16} strokeWidth={1.5} />
              )}
              <span className="banner-text">
                <strong>{activeScenario.title}:</strong>{' '}
                {applyFix ? activeScenario.fixSummary : activeScenario.summary}
              </span>
            </div>
            <span className="banner-delta mono tabular">
              {applyFix
                ? comparison.summary
                : activeReport.totalFaults > 0
                  ? `${activeReport.totalFaults} active fault${
                      activeReport.totalFaults === 1 ? '' : 's'
                    } · counterfactual ready`
                  : '0 faults · verified stream'}
            </span>
          </div>

          <div className="workbench-grid">
            <div className="workbench-col">
              <PpsGraphPanel
                report={activeReport}
                selectedNodeId={selectedNodeId}
                onSelectNode={(id) => {
                  setSelectedNodeId(id);
                  setSelectedFrameIdx(0);
                }}
              />

              <RateTimelineChart
                report={activeReport}
                comparison={comparison}
                applyFix={applyFix}
                selectedBucketIdx={selectedBucketIdx}
                onSelectBucket={setSelectedBucketIdx}
              />
            </div>

            <div className="workbench-col">
              <WireFrameInspector
                frames={filteredFrames}
                selectedFrameIndex={selectedFrameIdx}
                onSelectFrameIndex={setSelectedFrameIdx}
                parsedFrames={activeReport.parsedFrames}
                schemaDrifts={activeReport.schemaDrifts}
                nodeFilterLabel={selectedNodeLabel}
                onClearNodeFilter={() => {
                  setSelectedNodeId(null);
                  setSelectedFrameIdx(0);
                }}
              />

              <DiagnosticsPanel
                report={activeReport}
                bundle={activeBundle}
                contracts={activeScenario.contracts}
                applyFix={applyFix}
                onJumpToFrameId={handleJumpToFrameId}
              />
            </div>
          </div>
        </main>
      ) : (
        <CodelabView onOpenInWorkbench={handleOpenFromCodelab} />
      )}
    </div>
  );
}
