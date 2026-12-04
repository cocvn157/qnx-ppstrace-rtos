import { Network } from 'lucide-react';
import type { GraphEdge, GraphNode, PpsAnalysisReport } from '../engine/types.ts';

interface PpsGraphPanelProps {
  report: PpsAnalysisReport;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
}

interface PositionedNode {
  node: GraphNode;
  x: number;
  y: number;
  w: number;
  h: number;
}

function computeLayout(nodes: GraphNode[], edges: GraphEdge[]): Map<string, PositionedNode> {
  const pubSet = new Set(edges.filter((e) => e.kind === 'publish').map((e) => e.from));
  const subSet = new Set(edges.filter((e) => e.kind === 'subscribe').map((e) => e.to));

  const procNodes = nodes.filter((n) => n.kind === 'process');
  const objNodes = nodes.filter((n) => n.kind === 'object');

  const leftProcs: GraphNode[] = [];
  const rightProcs: GraphNode[] = [];
  let dualToggle = 0;

  for (const p of procNodes) {
    const isPub = pubSet.has(p.id);
    const isSub = subSet.has(p.id);
    if (isPub && !isSub) {
      leftProcs.push(p);
    } else if (!isPub && isSub) {
      rightProcs.push(p);
    } else {
      // Bidirectional publisher+subscriber (e.g. feedback loop peers): place on opposite columns
      if (dualToggle % 2 === 0) leftProcs.push(p);
      else rightProcs.push(p);
      dualToggle += 1;
    }
  }

  const map = new Map<string, PositionedNode>();

  const placeColumn = (list: GraphNode[], cx: number, w: number, h: number) => {
    const topPad = 52;
    const bottomPad = 192;
    const span = bottomPad - topPad;
    list.forEach((node, idx) => {
      const y =
        list.length === 1
          ? (topPad + bottomPad) / 2
          : topPad + (span * idx) / (list.length - 1);
      map.set(node.id, { node, x: cx, y, w, h });
    });
  };

  placeColumn(leftProcs, 94, 152, 44);
  placeColumn(objNodes, 320, 174, 44);
  placeColumn(rightProcs, 546, 152, 44);

  return map;
}

function edgePath(src: PositionedNode, dst: PositionedNode, isReverse: boolean): {
  d: string;
  labelX: number;
  labelY: number;
} {
  const goingRight = dst.x > src.x;
  const startX = goingRight ? src.x + src.w / 2 : src.x - src.w / 2;
  const endX = goingRight ? dst.x - dst.w / 2 : dst.x + dst.w / 2;
  const startY = src.y + (isReverse ? 10 : -8);
  const endY = dst.y + (isReverse ? 10 : -8);

  const midX = (startX + endX) / 2;
  const arcOffset = isReverse ? 16 : -14;
  const ctrlY = (startY + endY) / 2 + arcOffset;

  const d = `M ${startX.toFixed(1)} ${startY.toFixed(1)} Q ${midX.toFixed(1)} ${ctrlY.toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}`;
  const labelX = midX;
  const labelY = 0.25 * startY + 0.5 * ctrlY + 0.25 * endY + (isReverse ? 11 : -7);
  return { d, labelX, labelY };
}

export function PpsGraphPanel({ report, selectedNodeId, onSelectNode }: PpsGraphPanelProps) {
  const layout = computeLayout(report.graph.nodes, report.graph.edges);
  const primaryStorm = report.cyclicStorms[0];
  const primaryStall = report.subscriberStalls[0];

  return (
    <section className="scope-card" aria-label="PPS Pub/Sub dependency graph">
      <div className="scope-header">
        <div className="scope-title-wrap">
          <Network size={16} strokeWidth={1.5} color="#0F52BA" />
          <h2 className="scope-title">PPS Pub/Sub Dependency Graph</h2>
        </div>
        <div className="graph-legend">
          <span className="legend-item">
            <span className="status-dot dot-cobalt" />
            <span>Nominal link</span>
          </span>
          <span className="legend-item">
            <span className="status-dot dot-vermilion" />
            <span>Cyclic storm / ENOBUFS</span>
          </span>
          <span className="legend-item">
            <span className="status-dot dot-amber" />
            <span>Schema / Stall warning</span>
          </span>
        </div>
      </div>

      <div className="scope-body">
        <svg
          className="svg-viewport"
          viewBox="0 0 640 226"
          role="img"
          aria-label="Directed QNX /pps publisher, object, and subscriber dependency topology"
        >
          <defs>
            <marker
              id="arrow-cobalt"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#0F52BA" />
            </marker>
            <marker
              id="arrow-vermilion"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#C23030" />
            </marker>
            <marker
              id="arrow-amber"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#B45309" />
            </marker>
            <marker
              id="arrow-emerald"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#0F766E" />
            </marker>
          </defs>

          {/* Subtle column guide labels */}
          <text x="94" y="15" textAnchor="middle" fontSize="11" fill="#6B7280">
            Publishers / peers
          </text>
          <text x="320" y="15" textAnchor="middle" fontSize="11" fill="#6B7280">
            /pps objects
          </text>
          <text x="546" y="15" textAnchor="middle" fontSize="11" fill="#6B7280">
            Subscribers / peers
          </text>

          <line x1="204" y1="22" x2="204" y2="218" stroke="#E5EBF2" strokeDasharray="3 3" />
          <line x1="436" y1="22" x2="436" y2="218" stroke="#E5EBF2" strokeDasharray="3 3" />

          {/* Edges */}
          {report.graph.edges.map((edge) => {
            const src = layout.get(edge.from);
            const dst = layout.get(edge.to);
            if (!src || !dst) return null;

            const isReverse = dst.x < src.x;
            const { d, labelX, labelY } = edgePath(src, dst, isReverse);

            let stroke = report.health === 'nominal' ? '#0F766E' : '#0F52BA';
            let marker = report.health === 'nominal' ? 'url(#arrow-emerald)' : 'url(#arrow-cobalt)';
            let strokeWidth = 1.75;

            if (edge.inCycle || edge.enobufs) {
              stroke = '#C23030';
              marker = 'url(#arrow-vermilion)';
              strokeWidth = 2.4;
            } else if (edge.stalled) {
              stroke = '#B45309';
              marker = 'url(#arrow-amber)';
              strokeWidth = 2.2;
            }

            const rateLabel = edge.enobufs
              ? `${edge.rateHz} Hz · ENOBUFS`
              : `${edge.rateHz} Hz`;

            return (
              <g key={edge.id}>
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeDasharray={edge.stalled && !edge.enobufs ? '5 3' : undefined}
                  markerEnd={marker}
                />
                <rect
                  x={labelX - (edge.enobufs ? 48 : 26)}
                  y={labelY - 9}
                  width={edge.enobufs ? 96 : 52}
                  height={14}
                  rx={3}
                  fill="#FFFFFF"
                  fillOpacity="0.92"
                />
                <text
                  x={labelX}
                  y={labelY + 1}
                  textAnchor="middle"
                  fontSize="10"
                  fontFamily="IBM Plex Mono, monospace"
                  fontWeight={edge.inCycle || edge.enobufs ? 600 : 500}
                  fill={stroke}
                >
                  {rateLabel}
                </text>
              </g>
            );
          })}

          {/* Nodes */}
          {Array.from(layout.values()).map(({ node, x, y, w, h }) => {
            const isSelected = selectedNodeId === node.id;
            let stroke = '#C2CEDD';
            let fill = '#FFFFFF';
            let badgeColor = '#0F52BA';

            if (node.inCycle) {
              stroke = '#C23030';
              fill = '#FEF6F6';
              badgeColor = '#C23030';
            } else if (node.stalled) {
              stroke = '#B45309';
              fill = '#FFF9F0';
              badgeColor = '#B45309';
            } else if (node.schemaError) {
              stroke = '#B45309';
              fill = '#FFF9F0';
              badgeColor = '#B45309';
            } else if (node.kind === 'object') {
              stroke = report.health === 'nominal' ? '#0F766E' : '#0F52BA';
              fill = '#F8FAFC';
              badgeColor = report.health === 'nominal' ? '#0F766E' : '#0F52BA';
            }

            if (isSelected) {
              stroke = '#0F52BA';
            }

            return (
              <g
                key={node.id}
                className="graph-node-interactive"
                onClick={() => onSelectNode(isSelected ? null : node.id)}
                role="button"
                tabIndex={0}
                aria-label={`${node.label} ${node.sublabel}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectNode(isSelected ? null : node.id);
                  }
                }}
              >
                <rect
                  x={x - w / 2}
                  y={y - h / 2}
                  width={w}
                  height={h}
                  rx={node.kind === 'object' ? 6 : 10}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isSelected || node.inCycle || node.stalled ? 2 : 1.25}
                />
                <circle cx={x - w / 2 + 12} cy={y - 6} r={3.5} fill={badgeColor} />
                <text
                  x={x - w / 2 + 22}
                  y={y - 2}
                  fontSize="12"
                  fontWeight="600"
                  fill="#111827"
                  fontFamily={node.kind === 'object' ? 'IBM Plex Mono, monospace' : 'IBM Plex Sans, sans-serif'}
                >
                  {node.label.length > 20 ? `${node.label.slice(0, 19)}…` : node.label}
                </text>
                <text
                  x={x - w / 2 + 22}
                  y={y + 14}
                  fontSize="10.5"
                  fill="#6B7280"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {node.sublabel.length > 22
                    ? `…${node.sublabel.slice(-21)}`
                    : node.sublabel}
                </text>
              </g>
            );
          })}
        </svg>

        {primaryStorm ? (
          <div className="graph-callout cycle">
            <span className="mono">
              Tarjan SCC loop: {primaryStorm.triggerChain}
            </span>
            <span className="mono tabular" style={{ fontWeight: 600 }}>
              {primaryStorm.amplificationFactor}x amp · {primaryStorm.wakeupsPerSec} wakeups/s
            </span>
          </div>
        ) : primaryStall ? (
          <div className="graph-callout stall">
            <span className="mono">
              Stall on {primaryStall.subscriberName} (PID {primaryStall.subscriberPid}):{' '}
              {primaryStall.droppedFrames} dropped frames, {primaryStall.enobufsCount} ENOBUFS
            </span>
            <span className="mono tabular" style={{ fontWeight: 600 }}>
              Queue {primaryStall.peakQueueDepth}/{primaryStall.queueCapacity}
            </span>
          </div>
        ) : (
          <div className="graph-callout">
            <span>
              {selectedNodeId
                ? `Filtering wire frames by node ${selectedNodeId} (click node again to clear)`
                : 'Acyclic /pps bus topology verified · Click any process or object node to filter frames'}
            </span>
            <span className="mono tabular">
              {report.graph.nodes.length} nodes · {report.graph.edges.length} links
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
