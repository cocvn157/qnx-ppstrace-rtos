import { useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  FileJson,
  ShieldAlert,
  Terminal
} from 'lucide-react';
import { encodeBinaryTraceBundle } from '../engine/crc32.ts';
import { QNX_TARGET_FILES } from '../engine/targetSources.ts';
import type {
  PpsAnalysisReport,
  PpsObjectContract,
  PpsTraceBundle
} from '../engine/types.ts';

interface DiagnosticsPanelProps {
  report: PpsAnalysisReport;
  bundle: PpsTraceBundle;
  contracts: PpsObjectContract[];
  applyFix: boolean;
  onJumpToFrameId: (frameId: string) => void;
}

type DiagTab = 'diagnostics' | 'snapshots' | 'cli';

function downloadBlob(data: BlobPart, filename: string, mime: string) {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function DiagnosticsPanel({
  report,
  bundle,
  contracts,
  applyFix,
  onJumpToFrameId
}: DiagnosticsPanelProps) {
  const [tab, setTab] = useState<DiagTab>('diagnostics');
  const [copiedCli, setCopiedCli] = useState(false);

  const cliCommand = `node cli/qnx-ppstrace.mjs --scenario ${report.scenarioId}${
    applyFix ? ' --mitigated' : ''
  } --verify --json`;

  const handleCopyCli = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(cliCommand);
    }
    setCopiedCli(true);
    setTimeout(() => setCopiedCli(false), 1600);
  };

  const handleExportJson = () => {
    const payload = JSON.stringify({ bundle, contracts, report }, null, 2);
    downloadBlob(
      payload,
      `qnx-ppstrace-${report.scenarioId}-${report.mode}.json`,
      'application/json'
    );
  };

  const handleExportBinary = () => {
    const bin = encodeBinaryTraceBundle(bundle);
    downloadBlob(
      bin,
      `qnx-ppstrace-${report.scenarioId}-${report.mode}.qppst`,
      'application/octet-stream'
    );
  };

  const snapshotList = Object.values(report.snapshots);

  return (
    <section className="scope-card" aria-label="Diagnostics, snapshots, and CLI export">
      <div className="scope-header">
        <div className="scope-title-wrap">
          {report.totalFaults > 0 ? (
            <ShieldAlert size={16} strokeWidth={1.5} color="#C23030" />
          ) : (
            <CheckCircle2 size={16} strokeWidth={1.5} color="#0F766E" />
          )}
          <h2 className="scope-title">Diagnostics &amp; Schema Audit</h2>
        </div>

        <div className="subtabs" role="tablist" aria-label="Inspector tabs">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'diagnostics'}
            className={`subtab ${tab === 'diagnostics' ? 'active' : ''}`}
            onClick={() => setTab('diagnostics')}
          >
            Findings ({report.totalFaults})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'snapshots'}
            className={`subtab ${tab === 'snapshots' ? 'active' : ''}`}
            onClick={() => setTab('snapshots')}
          >
            Snapshots ({snapshotList.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'cli'}
            className={`subtab ${tab === 'cli' ? 'active' : ''}`}
            onClick={() => setTab('cli')}
          >
            CLI &amp; Export
          </button>
        </div>
      </div>

      <div className="scope-body">
        {tab === 'diagnostics' && (
          <div className="diag-list" data-testid="diagnostics-list">
            {report.totalFaults === 0 && (
              <div className="diag-item nominal">
                <div className="diag-head">
                  <span className="diag-title">All QNX /pps invariants verified</span>
                  <span className="wire-note-tag tag-ok mono">0 faults · exit 0</span>
                </div>
                <p className="diag-detail">
                  No cyclic write loops, no subscriber ENOBUFS or sequence drops, and every
                  attribute matches its typed schema and [n] transient policy.
                </p>
              </div>
            )}

            {report.cyclicStorms.map((storm) => (
              <div key={storm.id} className="diag-item critical">
                <div className="diag-head">
                  <span className="diag-title">Cyclic Publisher Feedback Storm</span>
                  <span className="wire-note-tag tag-fault mono tabular">
                    {storm.deltaRateHz} Hz · {storm.amplificationFactor}x amp
                  </span>
                </div>
                <p className="diag-detail mono">{storm.triggerChain}</p>
                <p className="diag-fix">Fix: {storm.remediation}</p>
              </div>
            ))}

            {report.subscriberStalls.map((stall) => (
              <div
                key={`${stall.objectPath}-${stall.subscriberPid}`}
                className={`diag-item ${stall.severity}`}
              >
                <div className="diag-head">
                  <span className="diag-title">
                    Subscriber Stall &amp; ENOBUFS ({stall.subscriberName})
                  </span>
                  <span className="wire-note-tag tag-fault mono tabular">
                    {stall.droppedFrames} dropped · {stall.enobufsCount} ENOBUFS
                  </span>
                </div>
                <p className="diag-detail mono tabular">
                  PID {stall.subscriberPid} ({stall.subscriberPolicy} p{stall.subscriberPrio}) on{' '}
                  {stall.objectPath} · peak lag {(stall.maxReadLagUs / 1000).toFixed(1)} ms ·
                  queue {stall.peakQueueDepth}/{stall.queueCapacity}
                  {stall.seqGaps.length > 0
                    ? ` · gap seq ${stall.seqGaps[0].fromSeq}→${stall.seqGaps[0].toSeq}`
                    : ''}
                </p>
                <p className="diag-fix mono">
                  Fix: Elevate to {stall.recommendedPolicy} prio {stall.recommendedPrio} and
                  reserve {stall.recommendedBufferFrames} delta slots ({stall.recommendedBufferKiB}{' '}
                  KiB).
                </p>
                {stall.seqGaps[0] && (
                  <div>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => onJumpToFrameId(stall.seqGaps[0].frameId)}
                    >
                      Inspect gap frame
                    </button>
                  </div>
                )}
              </div>
            ))}

            {report.schemaDrifts.map((drift, idx) => (
              <div
                key={`${drift.frameId}-${drift.attrName}-${idx}`}
                className={`diag-item ${drift.severity}`}
              >
                <div className="diag-head">
                  <span className="diag-title">
                    {drift.violationType === 'transient_leak'
                      ? 'Non-Persistent [n] Leak'
                      : `Schema ${drift.violationType.replace('_', ' ')}`}{' '}
                    ({drift.attrName})
                  </span>
                  <span
                    className={`wire-note-tag mono ${
                      drift.severity === 'critical' ? 'tag-fault' : 'tag-warn'
                    }`}
                  >
                    seq #{drift.seq}
                  </span>
                </div>
                <p className="diag-detail mono">
                  {drift.objectPath} by {drift.publisherName} (PID {drift.publisherPid}): expected{' '}
                  {drift.expected}, got {drift.actual}
                </p>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <p className="diag-fix" style={{ flex: 1 }}>
                    {drift.remediation}
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => onJumpToFrameId(drift.frameId)}
                  >
                    Jump to frame
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'snapshots' && (
          <div>
            {snapshotList.map((snap) => (
              <div key={snap.objectPath} className="snap-block">
                <div className="snap-head mono">
                  <span>{snap.objectPath}</span>
                  <span className="tabular" style={{ color: '#6B7280', fontWeight: 500 }}>
                    {snap.totalFrames} deltas · {snap.transientWrites.length} [n] events
                  </span>
                </div>
                <table className="snap-table mono">
                  <thead>
                    <tr>
                      <th>Attribute</th>
                      <th>Type</th>
                      <th>Value</th>
                      <th>Persistence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.values(snap.attributes).map((attr) => (
                      <tr key={attr.name}>
                        <td>{attr.name}</td>
                        <td>:{attr.encoding}:</td>
                        <td>{attr.rawValue}</td>
                        <td>
                          {attr.pollutedTransient ? (
                            <span className="wire-note-tag tag-warn">polluted (missing [n])</span>
                          ) : (
                            <span className="wire-note-tag tag-ok">persistent</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}

        {tab === 'cli' && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
              <Terminal size={15} strokeWidth={1.5} color="#0F52BA" />
              <span className="diag-title">Host CI Gate Command</span>
            </div>
            <pre className="cli-box mono">{cliCommand}</pre>

            <div className="export-row" style={{ marginBottom: 14 }}>
              <button type="button" className="btn-secondary" onClick={handleCopyCli}>
                <Copy size={14} strokeWidth={1.5} />
                <span>{copiedCli ? 'Copied command' : 'Copy CLI command'}</span>
              </button>
              <button type="button" className="btn-secondary" onClick={handleExportJson}>
                <FileJson size={14} strokeWidth={1.5} />
                <span>Export JSON bundle</span>
              </button>
              <button type="button" className="btn-secondary" onClick={handleExportBinary}>
                <Download size={14} strokeWidth={1.5} />
                <span>Export binary .qppst</span>
              </button>
            </div>

            <div className="diag-list">
              {QNX_TARGET_FILES.map((f) => (
                <div key={f.filename} className="target-mini-item">
                  <div className="mono" style={{ fontWeight: 600, color: '#111827' }}>
                    {f.path}
                  </div>
                  <div style={{ color: '#4B5563', marginTop: 2 }}>{f.summary}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
