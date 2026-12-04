import { describe, expect, it } from 'vitest';
import { analyzePpsTrace, compareCounterfactual } from '../src/engine/analyzer.ts';
import { computeBundleCrc32 } from '../src/engine/crc32.ts';
import { SCENARIOS } from '../src/engine/scenarios.ts';
import type { PpsObjectContract, PpsTraceBundle, PpsTraceFrame } from '../src/engine/types.ts';

describe('Subscriber ENOBUFS Stall & Schema/Transient [n] Drift Diagnostics', () => {
  it('detects ADAS logger_svc ENOBUFS overflow and 4 dropped sequence frames (104 -> 109)', () => {
    const preset = SCENARIOS['adas-enobufs'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);

    expect(report.health).toBe('critical');
    expect(report.subscriberStalls).toHaveLength(1);
    const stall = report.subscriberStalls[0];
    expect(stall.subscriberName).toBe('logger_svc');
    expect(stall.subscriberPid).toBe(5288);
    expect(stall.subscriberPolicy).toBe('SCHED_OTHER');
    expect(stall.droppedFrames).toBe(4);
    expect(stall.enobufsCount).toBe(2);
    expect(stall.seqGaps).toHaveLength(1);
    expect(stall.seqGaps[0]).toMatchObject({ fromSeq: 104, toSeq: 109, missing: 4 });
    expect(stall.peakQueueDepth).toBe(32);
    expect(stall.queueUtilizationPct).toBe(100);
    expect(stall.maxReadLagUs).toBe(64200);
    expect(stall.recommendedPolicy).toBe('SCHED_FIFO');
    expect(stall.recommendedPrio).toBe(28);
    expect(stall.recommendedBufferFrames).toBeGreaterThanOrEqual(64);
  });

  it('keeps high-priority aeb_planner unflagged in ADAS baseline trace', () => {
    const preset = SCENARIOS['adas-enobufs'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const aebNode = report.graph.nodes.find((n) => n.pid === 5220);
    const logNode = report.graph.nodes.find((n) => n.pid === 5288);
    expect(aebNode?.stalled).toBe(false);
    expect(logNode?.stalled).toBe(true);
  });

  it('resolves all ADAS drops and ENOBUFS in mitigated SCHED_FIFO + 64-slot bundle', () => {
    const preset = SCENARIOS['adas-enobufs'];
    const base = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const mit = analyzePpsTrace(preset.mitigatedBundle, preset.contracts);
    const diff = compareCounterfactual(base, mit);

    expect(mit.health).toBe('nominal');
    expect(mit.subscriberStalls).toHaveLength(0);
    expect(mit.totalDroppedFrames).toBe(0);
    expect(mit.totalEnobufs).toBe(0);
    expect(diff.droppedFramesAvoided).toBe(4);
    expect(diff.enobufsEliminated).toBe(2);
  });

  it('raises warning severity on high queue pressure (>= 80%) even before ENOBUFS drops occur', () => {
    const frames: PpsTraceFrame[] = [
      {
        id: 'w1',
        seq: 1,
        objectPath: '/pps/sensor/imu',
        queryOptions: '?wait,delta',
        publishTsNs: 10_000_000,
        readTsNs: 28_000_000, // 18 ms lag
        publisherPid: 801,
        publisherName: 'imu_pub',
        subscriberPid: 802,
        subscriberName: 'slow_sub',
        subscriberPolicy: 'SCHED_OTHER',
        subscriberPrio: 12,
        queueDepth: 27,
        queueCapacity: 32,
        enobufs: false,
        wire: '@imu\nyaw:n:0.12'
      }
    ];
    const bundle: PpsTraceBundle = {
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'adas-enobufs',
      mode: 'baseline',
      capturedWindowMs: 100,
      frames,
      crc32Hex: computeBundleCrc32(frames)
    };
    const report = analyzePpsTrace(bundle);
    expect(report.health).toBe('degraded');
    expect(report.subscriberStalls).toHaveLength(1);
    expect(report.subscriberStalls[0].severity).toBe('warning');
    expect(report.subscriberStalls[0].droppedFrames).toBe(0);
  });

  it('detects all 5 schema drift and [n] transient leak faults in Medical Monitor baseline', () => {
    const preset = SCENARIOS['medical-schema-drift'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);

    expect(report.health).toBe('critical');
    expect(report.schemaDrifts).toHaveLength(5);

    const types = report.schemaDrifts.map((d) => d.violationType).sort();
    expect(types).toEqual([
      'invalid_json',
      'range_violation',
      'transient_leak',
      'transient_leak',
      'type_mismatch'
    ]);

    const typeMismatch = report.schemaDrifts.find((d) => d.violationType === 'type_mismatch');
    expect(typeMismatch?.attrName).toBe('bolus_rate_ml_hr');
    expect(typeMismatch?.actual).toBe(':s:5.0ml');

    const rangeErr = report.schemaDrifts.find((d) => d.violationType === 'range_violation');
    expect(rangeErr?.actual).toBe('145');

    const leaks = report.schemaDrifts.filter((d) => d.violationType === 'transient_leak');
    expect(leaks.map((l) => l.attrName).sort()).toEqual(['alarm_ack', 'cmd_prime']);
  });

  it('marks polluted persistent command attributes in Medical Monitor snapshot reducer', () => {
    const preset = SCENARIOS['medical-schema-drift'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const pumpSnap = report.snapshots['/pps/med/pump/cmd'];
    expect(pumpSnap.attributes.cmd_prime.pollutedTransient).toBe(true);
    expect(pumpSnap.attributes.alarm_ack.pollutedTransient).toBe(true);
  });

  it('eliminates every Medical Monitor schema fault and persistent pollution in mitigated bundle', () => {
    const preset = SCENARIOS['medical-schema-drift'];
    const base = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const mit = analyzePpsTrace(preset.mitigatedBundle, preset.contracts);
    const diff = compareCounterfactual(base, mit);

    expect(mit.health).toBe('nominal');
    expect(mit.schemaDrifts).toHaveLength(0);
    expect(mit.snapshots['/pps/med/pump/cmd'].attributes.cmd_prime).toBeUndefined();
    expect(mit.snapshots['/pps/med/pump/cmd'].transientWrites).toHaveLength(2);
    expect(diff.schemaFaultsResolved).toBe(5);
  });

  it('catches enum_violation when string attribute is outside allowed enumValues', () => {
    const contracts: PpsObjectContract[] = [
      {
        objectPath: '/pps/cockpit/gear',
        description: 'Gear selector',
        attributes: [
          {
            name: 'gear',
            encoding: 's',
            enumValues: ['P', 'R', 'N', 'D'],
            description: 'Valid gear state'
          }
        ]
      }
    ];
    const frames: PpsTraceFrame[] = [
      {
        id: 'e1',
        seq: 1,
        objectPath: '/pps/cockpit/gear',
        queryOptions: '?wait,delta',
        publishTsNs: 1_000_000,
        readTsNs: 1_100_000,
        publisherPid: 901,
        publisherName: 'can',
        subscriberPid: 902,
        subscriberName: 'cluster',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 30,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@gear\ngear:s:SPORT_INVALID'
      }
    ];
    const bundle: PpsTraceBundle = {
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'medical-schema-drift',
      mode: 'baseline',
      capturedWindowMs: 100,
      frames,
      crc32Hex: computeBundleCrc32(frames)
    };
    const report = analyzePpsTrace(bundle, contracts);
    expect(report.health).toBe('degraded');
    expect(report.schemaDrifts).toHaveLength(1);
    expect(report.schemaDrifts[0].violationType).toBe('enum_violation');
  });

  it('flags non-finite numeric :n: literal as critical type_mismatch', () => {
    const contracts: PpsObjectContract[] = [
      {
        objectPath: '/pps/sensor/temp',
        description: 'Temp',
        attributes: [{ name: 'celsius', encoding: 'n', min: -40, max: 120, description: 'C' }]
      }
    ];
    const frames: PpsTraceFrame[] = [
      {
        id: 'n1',
        seq: 1,
        objectPath: '/pps/sensor/temp',
        queryOptions: '?wait,delta',
        publishTsNs: 1_000_000,
        readTsNs: 1_100_000,
        publisherPid: 1,
        publisherName: 'pub',
        subscriberPid: 2,
        subscriberName: 'sub',
        subscriberPolicy: 'SCHED_FIFO',
        subscriberPrio: 20,
        queueDepth: 1,
        queueCapacity: 32,
        enobufs: false,
        wire: '@temp\ncelsius:n:NaN'
      }
    ];
    const bundle: PpsTraceBundle = {
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'medical-schema-drift',
      mode: 'baseline',
      capturedWindowMs: 100,
      frames,
      crc32Hex: computeBundleCrc32(frames)
    };
    const report = analyzePpsTrace(bundle, contracts);
    expect(report.schemaDrifts[0].violationType).toBe('type_mismatch');
    expect(report.schemaDrifts[0].severity).toBe('critical');
  });

  it('marks health critical and increments totalFaults if bundle CRC-32 is tampered', () => {
    const tampered = {
      ...SCENARIOS['nominal-cockpit'].baselineBundle,
      crc32Hex: '0xDEADBEEF'
    };
    const report = analyzePpsTrace(tampered, SCENARIOS['nominal-cockpit'].contracts);
    expect(report.crcValid).toBe(false);
    expect(report.health).toBe('critical');
    expect(report.totalFaults).toBe(1);
  });

  it('accumulates multiple non-contiguous sequence gaps for a stalled subscriber', () => {
    const frames: PpsTraceFrame[] = [1, 4, 8].map((seq, i) => ({
      id: `gap-${seq}`,
      seq,
      objectPath: '/pps/adas/lidar',
      queryOptions: '?wait,delta',
      publishTsNs: 10_000_000 + i * 20_000_000,
      readTsNs: 10_500_000 + i * 20_000_000,
      publisherPid: 400,
      publisherName: 'lidar_pub',
      subscriberPid: 401,
      subscriberName: 'rec_svc',
      subscriberPolicy: 'SCHED_OTHER',
      subscriberPrio: 10,
      queueDepth: 32,
      queueCapacity: 32,
      enobufs: i > 0,
      wire: `@lidar\npts:n:${seq * 100}`
    }));
    const bundle: PpsTraceBundle = {
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'adas-enobufs',
      mode: 'baseline',
      capturedWindowMs: 100,
      frames,
      crc32Hex: computeBundleCrc32(frames)
    };
    const report = analyzePpsTrace(bundle);
    expect(report.subscriberStalls).toHaveLength(1);
    expect(report.subscriberStalls[0].seqGaps).toHaveLength(2);
    expect(report.subscriberStalls[0].droppedFrames).toBe(5);
  });

  it('handles empty zero-frame trace bundles gracefully without NaN or exceptions', () => {
    const bundle: PpsTraceBundle = {
      schemaVersion: '1.0.0',
      targetArch: 'x86_64',
      qnxVersion: '8.0.0',
      scenarioId: 'nominal-cockpit',
      mode: 'baseline',
      capturedWindowMs: 200,
      frames: [],
      crc32Hex: computeBundleCrc32([])
    };
    const report = analyzePpsTrace(bundle);
    expect(report.crcValid).toBe(true);
    expect(report.health).toBe('nominal');
    expect(report.overallDeltaRateHz).toBe(0);
    expect(report.timeline).toHaveLength(10);
  });

  it('reports zero delta reduction when comparing already-nominal counterfactual', () => {
    const preset = SCENARIOS['nominal-cockpit'];
    const base = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    const mit = analyzePpsTrace(preset.mitigatedBundle, preset.contracts);
    const diff = compareCounterfactual(base, mit);
    expect(diff.deltaRateReductionPct).toBe(0);
    expect(diff.cyclesBroken).toBe(0);
    expect(diff.droppedFramesAvoided).toBe(0);
    expect(diff.schemaFaultsResolved).toBe(0);
    expect(diff.summary).toContain('already satisfies');
  });
});
