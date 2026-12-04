import { BarChart3 } from 'lucide-react';
import type { CounterfactualComparison, PpsAnalysisReport } from '../engine/types.ts';

interface RateTimelineChartProps {
  report: PpsAnalysisReport;
  comparison: CounterfactualComparison;
  applyFix: boolean;
  selectedBucketIdx: number | null;
  onSelectBucket: (idx: number | null) => void;
}

export function RateTimelineChart({
  report,
  comparison,
  applyFix,
  selectedBucketIdx,
  onSelectBucket
}: RateTimelineChartProps) {
  const buckets = report.timeline;
  const maxRate = Math.max(40, ...buckets.map((b) => b.deltaRateHz));
  const maxCap = Math.max(32, ...buckets.map((b) => b.queueCapacity));

  const chartLeft = 44;
  const chartRight = 596;
  const chartTop = 18;
  const chartBottom = 128;
  const chartW = chartRight - chartLeft;
  const chartH = chartBottom - chartTop;
  const slotW = chartW / Math.max(1, buckets.length);

  const queuePoints = buckets
    .map((b, i) => {
      const cx = chartLeft + slotW * i + slotW / 2;
      const ratio = Math.min(1, b.peakQueueDepth / maxCap);
      const cy = chartBottom - ratio * chartH;
      return `${cx.toFixed(1)},${cy.toFixed(1)}`;
    })
    .join(' ');

  const activeBucket =
    selectedBucketIdx !== null && buckets[selectedBucketIdx]
      ? buckets[selectedBucketIdx]
      : null;

  return (
    <section className="scope-card" aria-label="Delta rate and queue depth timeline">
      <div className="scope-header">
        <div className="scope-title-wrap">
          <BarChart3 size={16} strokeWidth={1.5} color="#0F52BA" />
          <h2 className="scope-title">Delta Rate &amp; Queue Depth Scope</h2>
          <span className="scope-subtitle mono tabular">
            {report.capturedWindowMs} ms window
          </span>
        </div>

        <div className="graph-legend">
          <span className="legend-item">
            <span className="status-dot dot-cobalt" />
            <span>Delta rate (Hz)</span>
          </span>
          <span className="legend-item">
            <span className="status-dot dot-amber" />
            <span>Queue occupancy</span>
          </span>
          {applyFix && comparison.deltaRateReductionPct > 0 && (
            <span className="wire-note-tag tag-ok mono tabular">
              -{comparison.deltaRateReductionPct}% delta rate
            </span>
          )}
        </div>
      </div>

      <div className="scope-body">
        <svg
          className="svg-viewport"
          viewBox="0 0 640 156"
          role="img"
          aria-label="Bar chart of delta rate in hertz overlaid with queue depth occupancy line"
        >
          {/* Horizontal grid lines */}
          {[0, 0.5, 1].map((t) => {
            const y = chartBottom - t * chartH;
            const hzVal = Math.round(maxRate * t);
            const qVal = Math.round(maxCap * t);
            return (
              <g key={t}>
                <line
                  x1={chartLeft}
                  y1={y}
                  x2={chartRight}
                  y2={y}
                  stroke="#E5EBF2"
                  strokeWidth={1}
                />
                <text
                  x={chartLeft - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="#6B7280"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {hzVal}
                </text>
                <text
                  x={chartRight + 6}
                  y={y + 3}
                  textAnchor="start"
                  fontSize="10"
                  fill="#B45309"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {qVal}q
                </text>
              </g>
            );
          })}

          {/* Delta rate bars */}
          {buckets.map((b, i) => {
            const barW = Math.max(14, slotW - 14);
            const x = chartLeft + slotW * i + (slotW - barW) / 2;
            const barH = Math.max(2, (b.deltaRateHz / maxRate) * chartH);
            const y = chartBottom - barH;
            const isSelected = selectedBucketIdx === i;

            let fill = report.health === 'nominal' ? '#0F766E' : '#0F52BA';
            if (b.enobufsCount > 0 || b.cycleFrameCount > 0) {
              fill = '#C23030';
            } else if (b.schemaFaultCount > 0) {
              fill = '#B45309';
            }

            return (
              <g
                key={b.index}
                className="graph-node-interactive"
                onClick={() => onSelectBucket(isSelected ? null : i)}
              >
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx={3}
                  fill={fill}
                  fillOpacity={isSelected ? 1 : 0.78}
                  stroke={isSelected ? '#111827' : 'none'}
                  strokeWidth={isSelected ? 1.5 : 0}
                />
                <text
                  x={x + barW / 2}
                  y={chartBottom + 16}
                  textAnchor="middle"
                  fontSize="10"
                  fill="#6B7280"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {b.startMs}ms
                </text>
              </g>
            );
          })}

          {/* Queue occupancy polyline */}
          <polyline
            fill="none"
            stroke="#B45309"
            strokeWidth={2}
            points={queuePoints}
          />
          {buckets.map((b, i) => {
            const cx = chartLeft + slotW * i + slotW / 2;
            const ratio = Math.min(1, b.peakQueueDepth / maxCap);
            const cy = chartBottom - ratio * chartH;
            return (
              <circle
                key={`q-${b.index}`}
                cx={cx}
                cy={cy}
                r={b.enobufsCount > 0 ? 4.5 : 3}
                fill={b.enobufsCount > 0 ? '#C23030' : '#FFFFFF'}
                stroke={b.enobufsCount > 0 ? '#C23030' : '#B45309'}
                strokeWidth={1.75}
              />
            );
          })}
        </svg>

        <div className="graph-callout" style={{ marginTop: 8 }}>
          {activeBucket ? (
            <>
              <span className="mono tabular">
                Slice {activeBucket.startMs}–{activeBucket.endMs} ms: {activeBucket.frameCount}{' '}
                frames ({activeBucket.deltaRateHz} Hz)
              </span>
              <span className="mono tabular">
                Peak queue {activeBucket.peakQueueDepth}/{activeBucket.queueCapacity}
                {activeBucket.enobufsCount > 0 ? ` · ${activeBucket.enobufsCount} ENOBUFS` : ''}
              </span>
            </>
          ) : (
            <>
              <span className="mono tabular">
                Peak queue depth: {report.peakQueueDepth}/{report.peakQueueCapacity} slots ·
                Overall {report.overallDeltaRateHz} Hz
              </span>
              <span className="mono tabular">
                {report.totalFrames} frames captured
              </span>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
