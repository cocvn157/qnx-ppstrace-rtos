import { ChevronLeft, ChevronRight, FileCode2 } from 'lucide-react';
import type {
  ParsedPpsFrame,
  PpsTraceFrame,
  SchemaDriftFinding
} from '../engine/types.ts';

interface WireFrameInspectorProps {
  frames: PpsTraceFrame[];
  selectedFrameIndex: number;
  onSelectFrameIndex: (idx: number) => void;
  parsedFrames: Record<string, ParsedPpsFrame>;
  schemaDrifts: SchemaDriftFinding[];
  nodeFilterLabel: string | null;
  onClearNodeFilter: () => void;
}

export function WireFrameInspector({
  frames,
  selectedFrameIndex,
  onSelectFrameIndex,
  parsedFrames,
  schemaDrifts,
  nodeFilterLabel,
  onClearNodeFilter
}: WireFrameInspectorProps) {
  const safeIdx = Math.min(Math.max(0, selectedFrameIndex), Math.max(0, frames.length - 1));
  const activeFrame = frames[safeIdx];
  const parsed = activeFrame ? parsedFrames[activeFrame.id] : undefined;

  const driftByFrameId = new Map<string, SchemaDriftFinding[]>();
  for (const d of schemaDrifts) {
    const list = driftByFrameId.get(d.frameId) ?? [];
    list.push(d);
    driftByFrameId.set(d.frameId, list);
  }

  const activeDrifts = activeFrame ? (driftByFrameId.get(activeFrame.id) ?? []) : [];
  const lagUs = activeFrame
    ? Math.max(0, Math.round((activeFrame.readTsNs - activeFrame.publishTsNs) / 1000))
    : 0;

  // Show up to 16 clickable frame pills centered around current selection for compact cleanliness
  const maxPills = 14;
  const startPill = Math.max(0, Math.min(safeIdx - 6, frames.length - maxPills));
  const visibleSlice = frames.slice(startPill, startPill + maxPills);

  return (
    <section className="scope-card" aria-label="Raw QNX /pps wire frame inspector">
      <div className="scope-header">
        <div className="scope-title-wrap">
          <FileCode2 size={16} strokeWidth={1.5} color="#0F52BA" />
          <h2 className="scope-title">Raw QNX /pps Wire Frame Inspector</h2>
        </div>

        <div className="frame-nav-group">
          {nodeFilterLabel && (
            <button
              type="button"
              className="btn-secondary"
              onClick={onClearNodeFilter}
              title="Clear graph node filter"
            >
              Filter: {nodeFilterLabel} ×
            </button>
          )}
          <button
            type="button"
            className="btn-secondary"
            disabled={safeIdx <= 0}
            onClick={() => onSelectFrameIndex(safeIdx - 1)}
            aria-label="Previous wire frame"
          >
            <ChevronLeft size={14} strokeWidth={1.5} />
          </button>
          <span className="frame-counter mono tabular" data-testid="frame-counter">
            {frames.length > 0 ? `${safeIdx + 1} / ${frames.length}` : '0 / 0'}
          </span>
          <button
            type="button"
            className="btn-secondary"
            disabled={safeIdx >= frames.length - 1}
            onClick={() => onSelectFrameIndex(safeIdx + 1)}
            aria-label="Next wire frame"
          >
            <ChevronRight size={14} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <div className="scope-body">
        {activeFrame && parsed ? (
          <>
            <div className="frame-strip" role="listbox" aria-label="Select captured frame">
              {visibleSlice.map((f, offset) => {
                const realIdx = startPill + offset;
                const hasFault = f.enobufs || (driftByFrameId.get(f.id)?.length ?? 0) > 0;
                return (
                  <button
                    key={f.id}
                    type="button"
                    role="option"
                    aria-selected={realIdx === safeIdx}
                    className={`frame-dot-btn mono tabular ${realIdx === safeIdx ? 'active' : ''} ${
                      hasFault ? 'fault' : ''
                    }`}
                    onClick={() => onSelectFrameIndex(realIdx)}
                    title={`${f.objectPath} seq #${f.seq}`}
                  >
                    #{f.seq}
                  </button>
                );
              })}
            </div>

            <div className="frame-meta-grid">
              <div className="meta-pair">
                <span className="meta-key">Object &amp; query</span>
                <span className="meta-val mono">
                  {activeFrame.objectPath}
                  {activeFrame.queryOptions}
                </span>
              </div>
              <div className="meta-pair">
                <span className="meta-key">Route (PID)</span>
                <span className="meta-val mono">
                  {activeFrame.publisherName} ({activeFrame.publisherPid}) →{' '}
                  {activeFrame.subscriberName} ({activeFrame.subscriberPid})
                </span>
              </div>
              <div className="meta-pair">
                <span className="meta-key">Read lag &amp; policy</span>
                <span className="meta-val mono tabular">
                  {lagUs >= 1000 ? `${(lagUs / 1000).toFixed(1)} ms` : `${lagUs} us`} ·{' '}
                  {activeFrame.subscriberPolicy} p{activeFrame.subscriberPrio}
                </span>
              </div>
              <div className="meta-pair">
                <span className="meta-key">Sequence &amp; delta queue</span>
                <span className="meta-val mono tabular">
                  seq {activeFrame.seq} · queue {activeFrame.queueDepth}/
                  {activeFrame.queueCapacity}
                  {activeFrame.enobufs ? ' · ENOBUFS' : ''}
                </span>
              </div>
            </div>

            <div className="wire-code-box mono" data-testid="wire-code-box">
              {parsed.lines.map((line) => {
                const drift = activeDrifts.find((d) => d.attrName === line.name);
                const lineCls = drift
                  ? drift.severity === 'critical'
                    ? 'line-fault'
                    : 'line-warn'
                  : '';

                return (
                  <div key={`${activeFrame.id}-${line.lineNumber}`} className={`wire-line ${lineCls}`}>
                    <span className="wire-ln tabular">{line.lineNumber}</span>
                    <span>
                      {line.kind === 'object' && (
                        <span className="tok-obj">@{line.name}</span>
                      )}
                      {line.kind === 'dir_add' && (
                        <span className="tok-dir">+{line.name}</span>
                      )}
                      {line.kind === 'dir_del' && (
                        <span className="tok-del">-@{line.name}</span>
                      )}
                      {line.kind === 'attr_del' && (
                        <span className="tok-del">-{line.name}</span>
                      )}
                      {line.kind === 'attr_set' && (
                        <>
                          <span className="tok-attr">{line.name}</span>
                          {line.options.length > 0 && (
                            <span className="tok-opt">[{line.options.join('')}]</span>
                          )}
                          <span className="tok-enc">:{line.encoding}:</span>
                          <span className={`tok-val ${drift ? 'fault' : ''}`}>
                            {line.rawValue}
                          </span>
                        </>
                      )}
                      {line.kind === 'malformed' && (
                        <span className="tok-val fault">{line.raw}</span>
                      )}
                    </span>

                    {line.kind === 'attr_set' && line.isTransient && !drift && (
                      <span className="wire-note-tag tag-ok">[n] transient</span>
                    )}
                    {line.kind === 'attr_del' && (
                      <span className="wire-note-tag tag-warn">deleted</span>
                    )}
                    {line.kind === 'dir_add' && (
                      <span className="wire-note-tag tag-ok">dir +obj</span>
                    )}
                    {drift && (
                      <span
                        className={`wire-note-tag ${
                          drift.severity === 'critical' ? 'tag-fault' : 'tag-warn'
                        }`}
                      >
                        {drift.violationType.replace('_', ' ')}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <p className="diag-detail">No wire frames match the active node filter.</p>
        )}
      </div>
    </section>
  );
}
