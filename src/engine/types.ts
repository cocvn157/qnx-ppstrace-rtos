export type ScenarioId =
  | 'hvac-storm'
  | 'adas-enobufs'
  | 'medical-schema-drift'
  | 'nominal-cockpit';

export type PpsEncoding = 's' | 'n' | 'b' | 'json' | 'delete' | 'unknown';

export type PpsOptionFlag = 'n' | 'i' | 'p' | 'c';

export interface PpsQueryOptions {
  wait: boolean;
  delta: boolean;
  nopersist: boolean;
  critical: boolean;
  filter?: string;
  raw: string;
}

export interface PpsParsedLine {
  lineNumber: number;
  kind: 'object' | 'dir_add' | 'dir_del' | 'attr_set' | 'attr_del' | 'truncate' | 'malformed';
  raw: string;
  name: string;
  options: PpsOptionFlag[];
  isTransient: boolean;
  encoding: PpsEncoding;
  rawValue: string;
  parsedValue: string | number | boolean | Record<string, unknown> | unknown[] | null;
  jsonValid?: boolean;
}

export interface ParsedPpsFrame {
  objectHeader: string | null;
  lines: PpsParsedLine[];
  attributes: PpsParsedLine[];
  deletions: string[];
  directoryEvents: Array<{ op: 'add' | 'del'; objectName: string }>;
  hasTransient: boolean;
  malformedLines: PpsParsedLine[];
}

export interface PpsTraceFrame {
  id: string;
  seq: number;
  objectPath: string;
  queryOptions: string;
  publishTsNs: number;
  readTsNs: number;
  publisherPid: number;
  publisherName: string;
  subscriberPid: number;
  subscriberName: string;
  subscriberPolicy: 'SCHED_FIFO' | 'SCHED_RR' | 'SCHED_OTHER';
  subscriberPrio: number;
  queueDepth: number;
  queueCapacity: number;
  enobufs: boolean;
  wire: string;
}

export interface PpsSchemaAttributeRule {
  name: string;
  encoding: 's' | 'n' | 'b' | 'json';
  min?: number;
  max?: number;
  enumValues?: string[];
  expectTransient?: boolean;
  description: string;
}

export interface PpsObjectContract {
  objectPath: string;
  description: string;
  attributes: PpsSchemaAttributeRule[];
}

export interface PpsTraceBundle {
  schemaVersion: '1.0.0';
  targetArch: 'aarch64le' | 'x86_64';
  qnxVersion: '8.0.0';
  scenarioId: ScenarioId;
  mode: 'baseline' | 'mitigated';
  capturedWindowMs: number;
  frames: PpsTraceFrame[];
  crc32Hex: string;
}

export interface SnapshotAttributeState {
  name: string;
  encoding: PpsEncoding;
  rawValue: string;
  parsedValue: string | number | boolean | Record<string, unknown> | unknown[] | null;
  options: PpsOptionFlag[];
  persistent: boolean;
  pollutedTransient: boolean;
  lastSeq: number;
  lastPublisher: string;
}

export interface ObjectSnapshot {
  objectPath: string;
  attributes: Record<string, SnapshotAttributeState>;
  transientWrites: Array<{
    seq: number;
    attrName: string;
    rawValue: string;
    publisherName: string;
  }>;
  deletedAttributes: string[];
  directoryChildren: string[];
  totalFrames: number;
  lastSeq: number;
}

export interface CyclicStormLoop {
  id: string;
  nodes: string[];
  processPids: Array<{ pid: number; name: string }>;
  objects: string[];
  cycleFrameCount: number;
  amplificationFactor: number;
  deltaRateHz: number;
  wakeupsPerSec: number;
  triggerChain: string;
  remediation: string;
}

export interface SequenceGap {
  fromSeq: number;
  toSeq: number;
  missing: number;
  frameId: string;
}

export interface SubscriberStallFinding {
  objectPath: string;
  subscriberPid: number;
  subscriberName: string;
  subscriberPolicy: 'SCHED_FIFO' | 'SCHED_RR' | 'SCHED_OTHER';
  subscriberPrio: number;
  droppedFrames: number;
  seqGaps: SequenceGap[];
  enobufsCount: number;
  maxReadLagUs: number;
  avgReadLagUs: number;
  peakQueueDepth: number;
  queueCapacity: number;
  queueUtilizationPct: number;
  recommendedPolicy: 'SCHED_FIFO';
  recommendedPrio: number;
  recommendedBufferFrames: number;
  recommendedBufferKiB: number;
  severity: 'critical' | 'warning';
}

export interface SchemaDriftFinding {
  frameId: string;
  seq: number;
  objectPath: string;
  attrName: string;
  publisherName: string;
  publisherPid: number;
  violationType:
    | 'type_mismatch'
    | 'range_violation'
    | 'invalid_json'
    | 'transient_leak'
    | 'enum_violation';
  expected: string;
  actual: string;
  severity: 'critical' | 'warning';
  remediation: string;
}

export interface GraphNode {
  id: string;
  kind: 'process' | 'object';
  label: string;
  sublabel: string;
  pid?: number;
  objectPath?: string;
  inCycle: boolean;
  stalled: boolean;
  schemaError: boolean;
  frameCount: number;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: 'publish' | 'subscribe';
  frameCount: number;
  rateHz: number;
  inCycle: boolean;
  stalled: boolean;
  enobufs: boolean;
}

export interface TimelineBucket {
  index: number;
  labelMs: string;
  startMs: number;
  endMs: number;
  frameCount: number;
  deltaRateHz: number;
  peakQueueDepth: number;
  queueCapacity: number;
  enobufsCount: number;
  schemaFaultCount: number;
  cycleFrameCount: number;
}

export interface PpsAnalysisReport {
  scenarioId: ScenarioId;
  mode: 'baseline' | 'mitigated';
  health: 'nominal' | 'degraded' | 'critical';
  crcValid: boolean;
  computedCrc32Hex: string;
  expectedCrc32Hex: string;
  totalFrames: number;
  capturedWindowMs: number;
  overallDeltaRateHz: number;
  estimatedWakeupsPerSec: number;
  peakReadLagUs: number;
  peakQueueDepth: number;
  peakQueueCapacity: number;
  totalDroppedFrames: number;
  totalEnobufs: number;
  totalFaults: number;
  cyclicStorms: CyclicStormLoop[];
  subscriberStalls: SubscriberStallFinding[];
  schemaDrifts: SchemaDriftFinding[];
  snapshots: Record<string, ObjectSnapshot>;
  graph: {
    nodes: GraphNode[];
    edges: GraphEdge[];
  };
  timeline: TimelineBucket[];
  parsedFrames: Record<string, ParsedPpsFrame>;
}

export interface CounterfactualComparison {
  deltaRateReductionPct: number;
  wakeupsSavedPerSec: number;
  droppedFramesAvoided: number;
  enobufsEliminated: number;
  cyclesBroken: number;
  schemaFaultsResolved: number;
  summary: string;
}

export interface ScenarioPreset {
  id: ScenarioId;
  shortLabel: string;
  title: string;
  subsystem: string;
  summary: string;
  fixButtonLabel: string;
  fixSummary: string;
  contracts: PpsObjectContract[];
  baselineBundle: PpsTraceBundle;
  mitigatedBundle: PpsTraceBundle;
}
