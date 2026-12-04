import { describe, expect, it } from 'vitest';
import {
  analyzePpsTrace,
  compareCounterfactual,
  findStronglyConnectedComponents
} from '../src/engine/analyzer.ts';
import { computeBundleCrc32 } from '../src/engine/crc32.ts';
import { SCENARIOS } from '../src/engine/scenarios.ts';
import type { PpsTraceBundle, PpsTraceFrame } from '../src/engine/types.ts';

describe('Tarjan SCC Cyclic Publisher Feedback Storm Detector', () => {
  it('returns singleton SCCs for an acyclic directed graph', () => {
    const adj = new Map<string, Set<string>>([
      ['A', new Set(['B'])],
      ['B', new Set(['C'])],
      ['C', new Set()]
    ]);
    const sccs = findStronglyConnectedComponents(adj);
    expect(sccs.every((c) => c.length === 1)).toBe(true);
    expect(sccs).toHaveLength(3);
  });

  it('finds a 4-node bipartite feedback cycle cleanly', () => {
    const adj = new Map<string, Set<string>>([
      ['proc:1', new Set(['obj:/a'])],
      ['obj:/a', new Set(['proc:2'])],
      ['proc:2', new Set(['obj:/b'])],
      ['obj:/b', new Set(['proc:1', 'proc:3'])],
      ['proc:3', new Set()]
    ]);
    const sccs = findStronglyConnectedComponents(adj);
    const big = sccs.filter((c) => c.length > 1);
    expect(big).toHaveLength(1);
    expect(new Set(big[0])).toEqual(new Set(['proc:1', 'obj:/a', 'proc:2', 'obj:/b']));
  });

  it('detects the IVI Cockpit HVAC Cyclic Feedback Storm with exact PIDs and objects', () => {
    const preset = SCENARIOS['hvac-storm'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);

    expect(report.crcValid).toBe(true);
    expect(report.health).toBe('critical');
    expect(report.cyclicStorms).toHaveLength(1);

    const storm = report.cyclicStorms[0];
    expect(storm.processPids.map((p) => p.pid)).toEqual([4102, 4118]);
    expect(storm.objects).toEqual([
      '/pps/services/hvac/control',
      '/pps/services/hvac/status'
    ]);
    expect(storm.cycleFrameCount).toBe(30);
    expect(storm.deltaRateHz).toBe(150);
    expect(storm.amplificationFactor).toBe(15);
    expect(storm.wakeupsPerSec).toBe(300);
    expect(storm.triggerChain).toContain('hvac_ui (PID 4102)');
    expect(storm.triggerChain).toContain('climate_ctl (PID 4118)');
  });

  it('marks only cycle participants as inCycle while keeping passive cluster_hud outside cycle', () => {
    const preset = SCENARIOS['hvac-storm'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const hud = report.graph.nodes.find((n) => n.pid === 4150);
    const ui = report.graph.nodes.find((n) => n.pid === 4102);
    const ctl = report.graph.nodes.find((n) => n.pid === 4118);

    expect(hud?.inCycle).toBe(false);
    expect(ui?.inCycle).toBe(true);
    expect(ctl?.inCycle).toBe(true);
  });

  it('verifies Source-PID echo guard counterfactual breaks storm with 82.4% delta-rate reduction', () => {
    const preset = SCENARIOS['hvac-storm'];
    const base = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const mit = analyzePpsTrace(preset.mitigatedBundle, preset.contracts);
    const diff = compareCounterfactual(base, mit);

    expect(mit.health).toBe('nominal');
    expect(mit.cyclicStorms).toHaveLength(0);
    expect(mit.totalFaults).toBe(0);
    expect(base.overallDeltaRateHz).toBe(170);
    expect(mit.overallDeltaRateHz).toBe(30);
    expect(diff.deltaRateReductionPct).toBe(82.4);
    expect(diff.cyclesBroken).toBe(1);
    expect(diff.wakeupsSavedPerSec).toBe(280);
  });

  it('does not falsely flag slow periodic bidirectional traffic (> 45 ms gaps) as a feedback storm', () => {
    const baseNs = 5_000_000_000;
    const frames: PpsTraceFrame[] = [];
    for (let i = 0; i < 4; i++) {
      frames.push({
        id: `slow-a-${i}`,
        seq: i + 1,
        objectPath: '/pps/app/req',
        queryOptions: '?wait,delta',
        publishTsNs: baseNs + i * 200_000_000,
        readTsNs: baseNs + i * 200_000_000 + 200_000,
        publisherPid: 1001,
        publisherName: 'svc_a',
        subscriberPid: 1002,
        subscriberName: 'svc_b',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 20,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@req\nval:n:1'
      });
      frames.push({
        id: `slow-b-${i}`,
        seq: i + 1,
        objectPath: '/pps/app/ack',
        queryOptions: '?wait,delta',
        publishTsNs: baseNs + i * 200_000_000 + 100_000_000,
        readTsNs: baseNs + i * 200_000_000 + 100_200_000,
        publisherPid: 1002,
        publisherName: 'svc_b',
        subscriberPid: 1001,
        subscriberName: 'svc_a',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 20,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@ack\nok:b:true'
      });
    }
    const bundle: PpsTraceBundle = {
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'nominal-cockpit',
      mode: 'baseline',
      capturedWindowMs: 800,
      frames,
      crc32Hex: computeBundleCrc32(frames)
    };
    const report = analyzePpsTrace(bundle);
    expect(report.cyclicStorms).toHaveLength(0);
    expect(report.health).toBe('nominal');
  });

  it('detects a 3-process ring feedback storm (A -> o1 -> B -> o2 -> C -> o3 -> A)', () => {
    const baseNs = 9_000_000_000;
    const frames: PpsTraceFrame[] = [];
    const hops = [
      { obj: '/pps/ring/ab', pub: 7001, pubN: 'svc_a', sub: 7002, subN: 'svc_b' },
      { obj: '/pps/ring/bc', pub: 7002, pubN: 'svc_b', sub: 7003, subN: 'svc_c' },
      { obj: '/pps/ring/ca', pub: 7003, pubN: 'svc_c', sub: 7001, subN: 'svc_a' }
    ];
    let t = baseNs;
    for (let round = 1; round <= 4; round++) {
      for (const hop of hops) {
        frames.push({
          id: `r-${round}-${hop.pub}`,
          seq: round,
          objectPath: hop.obj,
          queryOptions: '?wait,delta',
          publishTsNs: t,
          readTsNs: t + 120_000,
          publisherPid: hop.pub,
          publisherName: hop.pubN,
          subscriberPid: hop.sub,
          subscriberName: hop.subN,
          subscriberPolicy: 'SCHED_FIFO',
          subscriberPrio: 22,
          queueDepth: 4,
          queueCapacity: 32,
          enobufs: false,
          wire: `@ring\nstep:n:${round}`
        });
        t += 4_000_000;
      }
    }
    const bundle: PpsTraceBundle = {
      schemaVersion: '1.0.0',
      targetArch: 'x86_64',
      qnxVersion: '8.0.0',
      scenarioId: 'hvac-storm',
      mode: 'baseline',
      capturedWindowMs: 100,
      frames,
      crc32Hex: computeBundleCrc32(frames)
    };
    const report = analyzePpsTrace(bundle);
    expect(report.cyclicStorms).toHaveLength(1);
    expect(report.cyclicStorms[0].processPids.map((p) => p.pid)).toEqual([7001, 7002, 7003]);
    expect(report.cyclicStorms[0].objects).toHaveLength(3);
  });

  it('populates cycleFrameCount in timeline buckets during storm window', () => {
    const preset = SCENARIOS['hvac-storm'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const totalCycleBucketFrames = report.timeline.reduce((s, b) => s + b.cycleFrameCount, 0);
    expect(totalCycleBucketFrames).toBeGreaterThanOrEqual(30);
  });

  it('highlights cycle edges in graph output for visualization', () => {
    const preset = SCENARIOS['hvac-storm'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const cycleEdges = report.graph.edges.filter((e) => e.inCycle);
    expect(cycleEdges).toHaveLength(4);
  });

  it('produces zero cycle edges once echo guard is applied', () => {
    const preset = SCENARIOS['hvac-storm'];
    const report = analyzePpsTrace(preset.mitigatedBundle, preset.contracts);
    expect(report.graph.edges.filter((e) => e.inCycle)).toHaveLength(0);
  });
});
