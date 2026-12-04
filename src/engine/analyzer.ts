import { verifyTraceBundle } from './crc32.ts';
import { parsePpsWireFrame, reducePpsSnapshots } from './ppsParser.ts';
import type {
  CounterfactualComparison,
  CyclicStormLoop,
  GraphEdge,
  GraphNode,
  ParsedPpsFrame,
  PpsAnalysisReport,
  PpsObjectContract,
  PpsTraceBundle,
  PpsTraceFrame,
  SchemaDriftFinding,
  SequenceGap,
  SubscriberStallFinding,
  TimelineBucket
} from './types.ts';

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * Tarjan's Strongly Connected Components (SCC) algorithm on a directed graph.
 * Deterministic ordering based on sorted vertex IDs.
 */
export function findStronglyConnectedComponents(
  adjacency: Map<string, Set<string>>
): string[][] {
  const vertices = Array.from(adjacency.keys()).sort();
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  function strongConnect(v: string): void {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = Array.from(adjacency.get(v) ?? []).sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component: string[] = [];
      while (stack.length > 0) {
        const w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      sccs.push(component);
    }
  }

  for (const v of vertices) {
    if (!indices.has(v)) {
      strongConnect(v);
    }
  }

  return sccs;
}

/**
 * Extracts a clean ordered elementary cycle walk inside a non-trivial SCC
 * starting from the lowest-PID process node.
 */
function extractCycleOrder(
  component: string[],
  adjacency: Map<string, Set<string>>
): string[] {
  const compSet = new Set(component);
  const start =
    component
      .filter((id) => id.startsWith('proc:'))
      .sort()[0] ?? component.slice().sort()[0];

  const path: string[] = [start];
  const visited = new Set<string>([start]);

  function dfs(curr: string): boolean {
    const nexts = Array.from(adjacency.get(curr) ?? [])
      .filter((n) => compSet.has(n))
      .sort();

    for (const n of nexts) {
      if (n === start && path.length >= 4) {
        path.push(start);
        return true;
      }
      if (!visited.has(n)) {
        visited.add(n);
        path.push(n);
        if (dfs(n)) return true;
        path.pop();
        visited.delete(n);
      }
    }
    return false;
  }

  if (dfs(start)) {
    return path;
  }
  return [...component.slice().sort(), start];
}

function detectCyclicFeedbackStorms(
  frames: PpsTraceFrame[],
  windowMs: number,
  adjacency: Map<string, Set<string>>,
  procMeta: Map<string, { pid: number; name: string }>,
  objMeta: Map<string, string>
): { storms: CyclicStormLoop[]; cycleNodeIds: Set<string>; cycleEdgeKeys: Set<string> } {
  const sccs = findStronglyConnectedComponents(adjacency);
  const storms: CyclicStormLoop[] = [];
  const cycleNodeIds = new Set<string>();
  const cycleEdgeKeys = new Set<string>();

  const windowSec = Math.max(windowMs / 1000, 0.001);

  let stormIdx = 0;
  for (const comp of sccs) {
    if (comp.length < 4) continue; // Needs >=2 procs + >=2 objs (or closed bipartite loop)
    const compProcs = comp.filter((id) => id.startsWith('proc:'));
    const compObjs = comp.filter((id) => id.startsWith('obj:'));
    if (compProcs.length < 2 || compObjs.length < 1) continue;

    const compProcPids = new Set(compProcs.map((id) => procMeta.get(id)!.pid));
    const compObjPaths = new Set(compObjs.map((id) => objMeta.get(id)!));

    // Count frames moving strictly inside the SCC
    const cycleFrames = frames.filter(
      (f) =>
        compObjPaths.has(f.objectPath) &&
        compProcPids.has(f.publisherPid) &&
        compProcPids.has(f.subscriberPid)
    );

    // Require rapid feedback amplification (at least 2 full round trips, >= 6 frames)
    const roundTrips = Math.floor(cycleFrames.length / Math.max(compObjs.length, 1));
    if (cycleFrames.length < 6 || roundTrips < 3) continue;

    // Also inspect inter-frame echo intervals to confirm reactive ping-pong storm (< 40 ms avg)
    const sortedCycle = [...cycleFrames].sort((a, b) => a.publishTsNs - b.publishTsNs);
    let echoGapsMs = 0;
    let gapCount = 0;
    for (let i = 1; i < sortedCycle.length; i++) {
      const dtMs = (sortedCycle[i].publishTsNs - sortedCycle[i - 1].publishTsNs) / 1_000_000;
      if (dtMs >= 0) {
        echoGapsMs += dtMs;
        gapCount += 1;
      }
    }
    const avgEchoGapMs = gapCount > 0 ? echoGapsMs / gapCount : 999;
    if (avgEchoGapMs > 45) continue;

    stormIdx += 1;
    const orderedIds = extractCycleOrder(comp, adjacency);

    for (const id of comp) {
      cycleNodeIds.add(id);
    }
    for (let i = 0; i < orderedIds.length - 1; i++) {
      cycleEdgeKeys.add(`${orderedIds[i]}->${orderedIds[i + 1]}`);
    }

    const humanNodes = orderedIds.map((id) => {
      if (id.startsWith('proc:')) {
        const meta = procMeta.get(id)!;
        return `${meta.name} (PID ${meta.pid})`;
      }
      return objMeta.get(id)!;
    });

    const deltaRateHz = Number((cycleFrames.length / windowSec).toFixed(1));
    const wakeupsPerSec = Math.round(deltaRateHz * 2); // write + ionotify subscriber wakeup
    const amplificationFactor = Number((cycleFrames.length / Math.max(1, compObjs.length)).toFixed(1));

    const processPids = compProcs
      .map((id) => procMeta.get(id)!)
      .sort((a, b) => a.pid - b.pid);
    const objects = compObjs.map((id) => objMeta.get(id)!).sort();

    storms.push({
      id: `storm-${stormIdx}`,
      nodes: humanNodes,
      processPids,
      objects,
      cycleFrameCount: cycleFrames.length,
      amplificationFactor,
      deltaRateHz,
      wakeupsPerSec,
      triggerChain: humanNodes.join(' -> '),
      remediation:
        'Attach transient src_pid[n] tag on control writes and drop echoed status deltas when applied_by == getpid() or setpoint delta == 0.'
    });
  }

  return { storms, cycleNodeIds, cycleEdgeKeys };
}

function detectSubscriberStalls(frames: PpsTraceFrame[]): {
  stalls: SubscriberStallFinding[];
  stalledProcIds: Set<string>;
  stalledEdgeKeys: Set<string>;
} {
  const groups = new Map<string, PpsTraceFrame[]>();
  for (const f of frames) {
    const key = `${f.objectPath}::${f.subscriberPid}`;
    const list = groups.get(key) ?? [];
    list.push(f);
    groups.set(key, list);
  }

  const stalls: SubscriberStallFinding[] = [];
  const stalledProcIds = new Set<string>();
  const stalledEdgeKeys = new Set<string>();

  for (const groupFrames of groups.values()) {
    const sorted = [...groupFrames].sort((a, b) => a.publishTsNs - b.publishTsNs);
    const first = sorted[0];

    let droppedFrames = 0;
    let enobufsCount = 0;
    let maxReadLagUs = 0;
    let totalLagUs = 0;
    let peakQueueDepth = 0;
    let queueCapacity = first.queueCapacity;
    const seqGaps: SequenceGap[] = [];

    for (let i = 0; i < sorted.length; i++) {
      const f = sorted[i];
      const lagUs = Math.max(0, (f.readTsNs - f.publishTsNs) / 1000);
      totalLagUs += lagUs;
      if (lagUs > maxReadLagUs) maxReadLagUs = lagUs;
      if (f.queueDepth > peakQueueDepth) peakQueueDepth = f.queueDepth;
      if (f.queueCapacity > queueCapacity) queueCapacity = f.queueCapacity;
      if (f.enobufs) enobufsCount += 1;

      if (i > 0) {
        const prev = sorted[i - 1];
        const diff = f.seq - prev.seq;
        if (diff > 1) {
          const missing = diff - 1;
          droppedFrames += missing;
          seqGaps.push({
            fromSeq: prev.seq,
            toSeq: f.seq,
            missing,
            frameId: f.id
          });
        }
      }
    }

    const avgReadLagUs = sorted.length > 0 ? Math.round(totalLagUs / sorted.length) : 0;
    const queueUtilizationPct =
      queueCapacity > 0 ? Math.round((peakQueueDepth / queueCapacity) * 100) : 0;

    const isCritical = droppedFrames > 0 || enobufsCount > 0;
    const isWarning = !isCritical && (queueUtilizationPct >= 80 || maxReadLagUs >= 15_000);

    if (isCritical || isWarning) {
      const recommendedPrio = Math.max(24, Math.min(48, first.subscriberPrio + 18));
      const recommendedBufferFrames = nextPowerOfTwo(
        Math.max(64, peakQueueDepth * 2 + droppedFrames * 4)
      );
      const recommendedBufferKiB = Math.max(32, recommendedBufferFrames); // ~1 KiB per delta slot

      stalledProcIds.add(`proc:${first.subscriberPid}`);
      stalledEdgeKeys.add(`obj:${first.objectPath}->proc:${first.subscriberPid}`);

      stalls.push({
        objectPath: first.objectPath,
        subscriberPid: first.subscriberPid,
        subscriberName: first.subscriberName,
        subscriberPolicy: first.subscriberPolicy,
        subscriberPrio: first.subscriberPrio,
        droppedFrames,
        seqGaps,
        enobufsCount,
        maxReadLagUs: Math.round(maxReadLagUs),
        avgReadLagUs,
        peakQueueDepth,
        queueCapacity,
        queueUtilizationPct,
        recommendedPolicy: 'SCHED_FIFO',
        recommendedPrio,
        recommendedBufferFrames,
        recommendedBufferKiB,
        severity: isCritical ? 'critical' : 'warning'
      });
    }
  }

  return { stalls, stalledProcIds, stalledEdgeKeys };
}

function detectSchemaDrifts(
  frames: PpsTraceFrame[],
  parsedFrames: Record<string, ParsedPpsFrame>,
  contracts: PpsObjectContract[]
): { drifts: SchemaDriftFinding[]; schemaObjectIds: Set<string> } {
  const contractMap = new Map<string, PpsObjectContract>();
  for (const c of contracts) {
    contractMap.set(c.objectPath, c);
  }

  const drifts: SchemaDriftFinding[] = [];
  const schemaObjectIds = new Set<string>();

  for (const frame of frames) {
    const contract = contractMap.get(frame.objectPath);
    if (!contract) continue;
    const parsed = parsedFrames[frame.id];
    if (!parsed) continue;

    for (const attr of parsed.attributes) {
      const rule = contract.attributes.find((r) => r.name === attr.name);
      if (!rule) continue;

      // 1. Check encoding / parse type mismatch
      if (attr.encoding !== rule.encoding) {
        schemaObjectIds.add(`obj:${frame.objectPath}`);
        drifts.push({
          frameId: frame.id,
          seq: frame.seq,
          objectPath: frame.objectPath,
          attrName: attr.name,
          publisherName: frame.publisherName,
          publisherPid: frame.publisherPid,
          violationType: 'type_mismatch',
          expected: `:${rule.encoding}:`,
          actual: `:${attr.encoding}:${attr.rawValue}`,
          severity: 'critical',
          remediation: `Encode ${attr.name} strictly as :${rule.encoding}: without embedded unit suffixes.`
        });
        continue;
      }

      // 2. Check numeric validity & range bounds
      if (rule.encoding === 'n') {
        if (typeof attr.parsedValue !== 'number' || !Number.isFinite(attr.parsedValue)) {
          schemaObjectIds.add(`obj:${frame.objectPath}`);
          drifts.push({
            frameId: frame.id,
            seq: frame.seq,
            objectPath: frame.objectPath,
            attrName: attr.name,
            publisherName: frame.publisherName,
            publisherPid: frame.publisherPid,
            violationType: 'type_mismatch',
            expected: 'finite number (:n:)',
            actual: attr.rawValue,
            severity: 'critical',
            remediation: `Serialize ${attr.name} as an IEEE-754 decimal literal before writing to /pps.`
          });
        } else if (
          (rule.min !== undefined && attr.parsedValue < rule.min) ||
          (rule.max !== undefined && attr.parsedValue > rule.max)
        ) {
          schemaObjectIds.add(`obj:${frame.objectPath}`);
          drifts.push({
            frameId: frame.id,
            seq: frame.seq,
            objectPath: frame.objectPath,
            attrName: attr.name,
            publisherName: frame.publisherName,
            publisherPid: frame.publisherPid,
            violationType: 'range_violation',
            expected: `[${rule.min ?? '-inf'}, ${rule.max ?? '+inf'}]`,
            actual: String(attr.parsedValue),
            severity: 'critical',
            remediation: `Clamp ${attr.name} to safety envelope [${rule.min ?? '-inf'}..${rule.max ?? '+inf'}] at publisher boundary.`
          });
        }
      }

      // 3. Check JSON syntax
      if (rule.encoding === 'json' && attr.jsonValid === false) {
        schemaObjectIds.add(`obj:${frame.objectPath}`);
        drifts.push({
          frameId: frame.id,
          seq: frame.seq,
          objectPath: frame.objectPath,
          attrName: attr.name,
          publisherName: frame.publisherName,
          publisherPid: frame.publisherPid,
          violationType: 'invalid_json',
          expected: 'valid JSON payload',
          actual: attr.rawValue,
          severity: 'critical',
          remediation: `Validate JSON serialization for ${attr.name} before issuing write() to /pps.`
        });
      }

      // 4. Check string enum allowlist
      if (
        rule.encoding === 's' &&
        rule.enumValues &&
        rule.enumValues.length > 0 &&
        !rule.enumValues.includes(attr.rawValue)
      ) {
        schemaObjectIds.add(`obj:${frame.objectPath}`);
        drifts.push({
          frameId: frame.id,
          seq: frame.seq,
          objectPath: frame.objectPath,
          attrName: attr.name,
          publisherName: frame.publisherName,
          publisherPid: frame.publisherPid,
          violationType: 'enum_violation',
          expected: rule.enumValues.join(' | '),
          actual: attr.rawValue,
          severity: 'warning',
          remediation: `Restrict ${attr.name} to contract enum values (${rule.enumValues.join(', ')}).`
        });
      }

      // 5. Check non-persistent [n] transient flag for one-shot commands
      if (rule.expectTransient && !attr.isTransient) {
        schemaObjectIds.add(`obj:${frame.objectPath}`);
        drifts.push({
          frameId: frame.id,
          seq: frame.seq,
          objectPath: frame.objectPath,
          attrName: attr.name,
          publisherName: frame.publisherName,
          publisherPid: frame.publisherPid,
          violationType: 'transient_leak',
          expected: `${attr.name}[n]:${rule.encoding}:...`,
          actual: `${attr.name}:${attr.encoding}:${attr.rawValue}`,
          severity: 'warning',
          remediation: `Add [n] non-persistent option (${attr.name}[n]:${rule.encoding}:${attr.rawValue}) so one-shot command does not replay on reboot.`
        });
      }
    }
  }

  return { drifts, schemaObjectIds };
}

function buildTimeline(
  frames: PpsTraceFrame[],
  windowMs: number,
  schemaFrameIds: Set<string>,
  cycleObjPaths: Set<string>,
  bucketCount = 10
): TimelineBucket[] {
  if (frames.length === 0) {
    return Array.from({ length: bucketCount }, (_, i) => {
      const startMs = Math.round((i * windowMs) / bucketCount);
      const endMs = Math.round(((i + 1) * windowMs) / bucketCount);
      return {
        index: i,
        labelMs: `${startMs}ms`,
        startMs,
        endMs,
        frameCount: 0,
        deltaRateHz: 0,
        peakQueueDepth: 0,
        queueCapacity: 32,
        enobufsCount: 0,
        schemaFaultCount: 0,
        cycleFrameCount: 0
      };
    });
  }

  const minTsNs = Math.min(...frames.map((f) => f.publishTsNs));
  const bucketWidthMs = Math.max(windowMs / bucketCount, 1);
  const bucketSec = bucketWidthMs / 1000;

  const buckets: TimelineBucket[] = Array.from({ length: bucketCount }, (_, i) => {
    const startMs = Math.round(i * bucketWidthMs);
    const endMs = Math.round((i + 1) * bucketWidthMs);
    return {
      index: i,
      labelMs: `${startMs}`,
      startMs,
      endMs,
      frameCount: 0,
      deltaRateHz: 0,
      peakQueueDepth: 0,
      queueCapacity: frames[0].queueCapacity,
      enobufsCount: 0,
      schemaFaultCount: 0,
      cycleFrameCount: 0
    };
  });

  for (const f of frames) {
    const offsetMs = (f.publishTsNs - minTsNs) / 1_000_000;
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor(offsetMs / bucketWidthMs)));
    const b = buckets[idx];
    b.frameCount += 1;
    if (f.queueDepth > b.peakQueueDepth) b.peakQueueDepth = f.queueDepth;
    if (f.queueCapacity > b.queueCapacity) b.queueCapacity = f.queueCapacity;
    if (f.enobufs) b.enobufsCount += 1;
    if (schemaFrameIds.has(f.id)) b.schemaFaultCount += 1;
    if (cycleObjPaths.has(f.objectPath)) b.cycleFrameCount += 1;
  }

  for (const b of buckets) {
    b.deltaRateHz = Number((b.frameCount / bucketSec).toFixed(1));
  }

  return buckets;
}

/**
 * Full deterministic analysis of a QNX 8.0 /pps trace bundle:
 *  - Verifies IEEE 802.3 CRC-32 bundle integrity
 *  - Parses every /pps wire delta frame and reduces live object snapshots
 *  - Runs Tarjan SCC cyclic feedback storm detection
 *  - Audits subscriber lag, sequence gaps, and ENOBUFS queue overflows
 *  - Checks schema contracts and [n] transient attribute discipline
 */
export function analyzePpsTrace(
  bundle: PpsTraceBundle,
  contracts: PpsObjectContract[] = []
): PpsAnalysisReport {
  const crcCheck = verifyTraceBundle(bundle);
  const frames = bundle.frames;

  const parsedFrames: Record<string, ParsedPpsFrame> = {};
  for (const f of frames) {
    parsedFrames[f.id] = parsePpsWireFrame(f.wire);
  }

  const snapshots = reducePpsSnapshots(frames, contracts);

  // Build bipartite Pub -> Object -> Sub graph
  const adjacency = new Map<string, Set<string>>();
  const procMeta = new Map<string, { pid: number; name: string }>();
  const objMeta = new Map<string, string>();
  const nodeFrameCounts = new Map<string, number>();
  const edgeStats = new Map<
    string,
    { from: string; to: string; kind: 'publish' | 'subscribe'; count: number; enobufs: boolean }
  >();

  const ensureNode = (id: string) => {
    if (!adjacency.has(id)) adjacency.set(id, new Set<string>());
  };

  for (const f of frames) {
    const pubId = `proc:${f.publisherPid}`;
    const subId = `proc:${f.subscriberPid}`;
    const objId = `obj:${f.objectPath}`;

    ensureNode(pubId);
    ensureNode(subId);
    ensureNode(objId);

    procMeta.set(pubId, { pid: f.publisherPid, name: f.publisherName });
    procMeta.set(subId, { pid: f.subscriberPid, name: f.subscriberName });
    objMeta.set(objId, f.objectPath);

    adjacency.get(pubId)!.add(objId);
    adjacency.get(objId)!.add(subId);

    nodeFrameCounts.set(pubId, (nodeFrameCounts.get(pubId) ?? 0) + 1);
    nodeFrameCounts.set(subId, (nodeFrameCounts.get(subId) ?? 0) + 1);
    nodeFrameCounts.set(objId, (nodeFrameCounts.get(objId) ?? 0) + 1);

    const pubEdgeKey = `${pubId}->${objId}`;
    const existingPub = edgeStats.get(pubEdgeKey);
    if (existingPub) {
      existingPub.count += 1;
    } else {
      edgeStats.set(pubEdgeKey, {
        from: pubId,
        to: objId,
        kind: 'publish',
        count: 1,
        enobufs: false
      });
    }

    const subEdgeKey = `${objId}->${subId}`;
    const existingSub = edgeStats.get(subEdgeKey);
    if (existingSub) {
      existingSub.count += 1;
      if (f.enobufs) existingSub.enobufs = true;
    } else {
      edgeStats.set(subEdgeKey, {
        from: objId,
        to: subId,
        kind: 'subscribe',
        count: 1,
        enobufs: f.enobufs
      });
    }
  }

  const { storms, cycleNodeIds, cycleEdgeKeys } = detectCyclicFeedbackStorms(
    frames,
    bundle.capturedWindowMs,
    adjacency,
    procMeta,
    objMeta
  );
  const { stalls, stalledProcIds, stalledEdgeKeys } = detectSubscriberStalls(frames);
  const { drifts, schemaObjectIds } = detectSchemaDrifts(frames, parsedFrames, contracts);

  const windowSec = Math.max(bundle.capturedWindowMs / 1000, 0.001);

  const nodes: GraphNode[] = [];
  for (const [id, meta] of procMeta.entries()) {
    nodes.push({
      id,
      kind: 'process',
      label: meta.name,
      sublabel: `PID ${meta.pid}`,
      pid: meta.pid,
      inCycle: cycleNodeIds.has(id),
      stalled: stalledProcIds.has(id),
      schemaError: false,
      frameCount: nodeFrameCounts.get(id) ?? 0
    });
  }
  for (const [id, path] of objMeta.entries()) {
    const shortName = path.split('/').slice(-2).join('/');
    nodes.push({
      id,
      kind: 'object',
      label: shortName,
      sublabel: path,
      objectPath: path,
      inCycle: cycleNodeIds.has(id),
      stalled: false,
      schemaError: schemaObjectIds.has(id),
      frameCount: nodeFrameCounts.get(id) ?? 0
    });
  }
  nodes.sort((a, b) => a.id.localeCompare(b.id));

  const edges: GraphEdge[] = Array.from(edgeStats.entries())
    .map(([key, e]) => ({
      id: key,
      from: e.from,
      to: e.to,
      kind: e.kind,
      frameCount: e.count,
      rateHz: Number((e.count / windowSec).toFixed(1)),
      inCycle: cycleEdgeKeys.has(key),
      stalled: stalledEdgeKeys.has(key),
      enobufs: e.enobufs
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const schemaFrameIds = new Set(drifts.map((d) => d.frameId));
  const cycleObjPaths = new Set(storms.flatMap((s) => s.objects));
  const timeline = buildTimeline(frames, bundle.capturedWindowMs, schemaFrameIds, cycleObjPaths);

  const overallDeltaRateHz = Number((frames.length / windowSec).toFixed(1));
  const estimatedWakeupsPerSec = Math.round(overallDeltaRateHz * 2);
  const peakReadLagUs =
    frames.length > 0
      ? Math.round(Math.max(...frames.map((f) => Math.max(0, (f.readTsNs - f.publishTsNs) / 1000))))
      : 0;
  const peakQueueDepth = frames.length > 0 ? Math.max(...frames.map((f) => f.queueDepth)) : 0;
  const peakQueueCapacity =
    frames.length > 0 ? Math.max(...frames.map((f) => f.queueCapacity)) : 32;
  const totalDroppedFrames = stalls.reduce((sum, s) => sum + s.droppedFrames, 0);
  const totalEnobufs = stalls.reduce((sum, s) => sum + s.enobufsCount, 0);

  const totalFaults = storms.length + stalls.length + drifts.length + (crcCheck.valid ? 0 : 1);

  let health: 'nominal' | 'degraded' | 'critical' = 'nominal';
  if (
    !crcCheck.valid ||
    storms.length > 0 ||
    stalls.some((s) => s.severity === 'critical') ||
    drifts.some((d) => d.severity === 'critical')
  ) {
    health = 'critical';
  } else if (stalls.length > 0 || drifts.length > 0) {
    health = 'degraded';
  }

  return {
    scenarioId: bundle.scenarioId,
    mode: bundle.mode,
    health,
    crcValid: crcCheck.valid,
    computedCrc32Hex: crcCheck.computedCrc32Hex,
    expectedCrc32Hex: crcCheck.expectedCrc32Hex,
    totalFrames: frames.length,
    capturedWindowMs: bundle.capturedWindowMs,
    overallDeltaRateHz,
    estimatedWakeupsPerSec,
    peakReadLagUs,
    peakQueueDepth,
    peakQueueCapacity,
    totalDroppedFrames,
    totalEnobufs,
    totalFaults,
    cyclicStorms: storms,
    subscriberStalls: stalls,
    schemaDrifts: drifts,
    snapshots,
    graph: { nodes, edges },
    timeline,
    parsedFrames
  };
}

export function compareCounterfactual(
  baseline: PpsAnalysisReport,
  mitigated: PpsAnalysisReport
): CounterfactualComparison {
  const deltaRateReductionPct =
    baseline.overallDeltaRateHz > 0
      ? Number(
          (
            ((baseline.overallDeltaRateHz - mitigated.overallDeltaRateHz) /
              baseline.overallDeltaRateHz) *
            100
          ).toFixed(1)
        )
      : 0;
  const wakeupsSavedPerSec = Math.max(
    0,
    baseline.estimatedWakeupsPerSec - mitigated.estimatedWakeupsPerSec
  );
  const droppedFramesAvoided = Math.max(
    0,
    baseline.totalDroppedFrames - mitigated.totalDroppedFrames
  );
  const enobufsEliminated = Math.max(0, baseline.totalEnobufs - mitigated.totalEnobufs);
  const cyclesBroken = Math.max(0, baseline.cyclicStorms.length - mitigated.cyclicStorms.length);
  const schemaFaultsResolved = Math.max(
    0,
    baseline.schemaDrifts.length - mitigated.schemaDrifts.length
  );

  const parts: string[] = [];
  if (cyclesBroken > 0) {
    parts.push(`${cyclesBroken} feedback loop broken (${deltaRateReductionPct}% delta-rate drop)`);
  }
  if (droppedFramesAvoided > 0) {
    parts.push(`${droppedFramesAvoided} dropped frames recovered`);
  }
  if (schemaFaultsResolved > 0) {
    parts.push(`${schemaFaultsResolved} schema/transient faults cleared`);
  }

  return {
    deltaRateReductionPct,
    wakeupsSavedPerSec,
    droppedFramesAvoided,
    enobufsEliminated,
    cyclesBroken,
    schemaFaultsResolved,
    summary:
      parts.length > 0
        ? parts.join('; ')
        : 'Baseline trace already satisfies all QNX /pps reliability invariants'
  };
}
