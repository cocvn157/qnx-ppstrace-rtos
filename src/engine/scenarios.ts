import { computeBundleCrc32 } from './crc32.ts';
import type {
  PpsObjectContract,
  PpsTraceBundle,
  PpsTraceFrame,
  ScenarioId,
  ScenarioPreset
} from './types.ts';

function sealBundle(
  partial: Omit<PpsTraceBundle, 'crc32Hex'>
): PpsTraceBundle {
  return {
    ...partial,
    crc32Hex: computeBundleCrc32(partial.frames)
  };
}

// ---------------------------------------------------------------------------
// Scenario 1: IVI Cockpit /pps/services/hvac Cyclic Feedback Storm
// ---------------------------------------------------------------------------
const HVAC_CONTRACTS: PpsObjectContract[] = [
  {
    objectPath: '/pps/services/hvac/control',
    description: 'Cabin climate control setpoint commands from IVI touch UI',
    attributes: [
      { name: 'setpoint_c', encoding: 'n', min: 16, max: 30, description: 'Target cabin temperature in C' },
      { name: 'fan_mode', encoding: 's', enumValues: ['auto', 'low', 'med', 'high'], description: 'Blower speed mode' },
      { name: 'src_pid', encoding: 'n', expectTransient: true, description: 'Transient source PID echo guard' }
    ]
  },
  {
    objectPath: '/pps/services/hvac/status',
    description: 'Applied climate state published by climate_ctl daemon',
    attributes: [
      { name: 'cabin_temp_c', encoding: 'n', min: -20, max: 60, description: 'Measured cabin sensor C' },
      { name: 'target_c', encoding: 'n', min: 16, max: 30, description: 'Active controller setpoint' },
      { name: 'compressor_on', encoding: 'b', description: 'A/C clutch state' },
      { name: 'applied_by', encoding: 'n', expectTransient: true, description: 'Transient actor PID tag' }
    ]
  }
];

function buildHvacStormFrames(): PpsTraceFrame[] {
  const baseNs = 1_720_000_000_000;
  const frames: PpsTraceFrame[] = [];
  let ctrlSeq = 1;
  let statSeq = 1;

  // 15 rapid ping-pong cycles (30 storm frames over 185 ms -> ~6 ms per hop)
  for (let i = 0; i < 15; i++) {
    const tCtrl = baseNs + i * 12_200_000;
    const tempVal = (21.5 + (i % 2 === 0 ? 0.0 : 0.1)).toFixed(1);
    const deleteLine = i === 0 ? '\n-override_mode' : '';

    frames.push({
      id: `hvac-b-${frames.length + 1}`,
      seq: ctrlSeq++,
      objectPath: '/pps/services/hvac/control',
      queryOptions: '?wait,delta',
      publishTsNs: tCtrl,
      readTsNs: tCtrl + 290_000 + (i % 3) * 45_000,
      publisherPid: 4102,
      publisherName: 'hvac_ui',
      subscriberPid: 4118,
      subscriberName: 'climate_ctl',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 24,
      queueDepth: Math.min(20, 4 + i),
      queueCapacity: 32,
      enobufs: false,
      wire: `@control\nsetpoint_c:n:${tempVal}\nfan_mode:s:auto${deleteLine}`
    });

    const tStat = tCtrl + 5_800_000;
    frames.push({
      id: `hvac-b-${frames.length + 1}`,
      seq: statSeq++,
      objectPath: '/pps/services/hvac/status',
      queryOptions: '?wait,delta',
      publishTsNs: tStat,
      readTsNs: tStat + 340_000 + (i % 4) * 50_000,
      publisherPid: 4118,
      publisherName: 'climate_ctl',
      subscriberPid: 4102,
      subscriberName: 'hvac_ui',
      subscriberPolicy: 'SCHED_RR',
      subscriberPrio: 18,
      queueDepth: Math.min(22, 5 + i),
      queueCapacity: 32,
      enobufs: false,
      wire: `@status\ncabin_temp_c:n:22.4\ntarget_c:n:${tempVal}\ncompressor_on:b:true`
    });
  }

  // 4 downstream HUD listener updates experiencing inflated wakeups
  for (let j = 0; j < 4; j++) {
    const tHud = baseNs + 20_000_000 + j * 45_000_000;
    frames.push({
      id: `hvac-b-${frames.length + 1}`,
      seq: j + 1,
      objectPath: '/pps/services/hvac/status',
      queryOptions: '?wait,delta',
      publishTsNs: tHud,
      readTsNs: tHud + 410_000,
      publisherPid: 4118,
      publisherName: 'climate_ctl',
      subscriberPid: 4150,
      subscriberName: 'cluster_hud',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 22,
      queueDepth: 9 + j,
      queueCapacity: 32,
      enobufs: false,
      wire: `@status\ncabin_temp_c:n:22.4\ntarget_c:n:21.5\ncompressor_on:b:true`
    });
  }

  return frames.sort((a, b) => a.publishTsNs - b.publishTsNs);
}

function buildHvacMitigatedFrames(): PpsTraceFrame[] {
  const baseNs = 1_720_000_000_000;
  // Source-PID echo guard breaks feedback loop: 6 clean frames in 200 ms (30.0 Hz vs 170.0 Hz -> 82.4% reduction)
  return [
    {
      id: 'hvac-m-1',
      seq: 1,
      objectPath: '/pps/services/hvac/control',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 5_000_000,
      readTsNs: baseNs + 5_180_000,
      publisherPid: 4102,
      publisherName: 'hvac_ui',
      subscriberPid: 4118,
      subscriberName: 'climate_ctl',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 24,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@control\nsetpoint_c:n:21.5\nfan_mode:s:auto\nsrc_pid[n]:n:4102\n-override_mode'
    },
    {
      id: 'hvac-m-2',
      seq: 1,
      objectPath: '/pps/services/hvac/status',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 14_000_000,
      readTsNs: baseNs + 14_210_000,
      publisherPid: 4118,
      publisherName: 'climate_ctl',
      subscriberPid: 4102,
      subscriberName: 'hvac_ui',
      subscriberPolicy: 'SCHED_RR',
      subscriberPrio: 18,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@status\ncabin_temp_c:n:22.4\ntarget_c:n:21.5\ncompressor_on:b:true\napplied_by[n]:n:4102'
    },
    {
      id: 'hvac-m-3',
      seq: 1,
      objectPath: '/pps/services/hvac/status',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 15_000_000,
      readTsNs: baseNs + 15_190_000,
      publisherPid: 4118,
      publisherName: 'climate_ctl',
      subscriberPid: 4150,
      subscriberName: 'cluster_hud',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 22,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@status\ncabin_temp_c:n:22.4\ntarget_c:n:21.5\ncompressor_on:b:true\napplied_by[n]:n:4102'
    },
    {
      id: 'hvac-m-4',
      seq: 2,
      objectPath: '/pps/services/hvac/status',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 95_000_000,
      readTsNs: baseNs + 95_200_000,
      publisherPid: 4118,
      publisherName: 'climate_ctl',
      subscriberPid: 4150,
      subscriberName: 'cluster_hud',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 22,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@status\ncabin_temp_c:n:22.1\ntarget_c:n:21.5\ncompressor_on:b:true\napplied_by[n]:n:4118'
    },
    {
      id: 'hvac-m-5',
      seq: 2,
      objectPath: '/pps/services/hvac/control',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 145_000_000,
      readTsNs: baseNs + 145_175_000,
      publisherPid: 4102,
      publisherName: 'hvac_ui',
      subscriberPid: 4118,
      subscriberName: 'climate_ctl',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 24,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@control\nsetpoint_c:n:21.0\nfan_mode:s:auto\nsrc_pid[n]:n:4102'
    },
    {
      id: 'hvac-m-6',
      seq: 3,
      objectPath: '/pps/services/hvac/status',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 158_000_000,
      readTsNs: baseNs + 158_210_000,
      publisherPid: 4118,
      publisherName: 'climate_ctl',
      subscriberPid: 4150,
      subscriberName: 'cluster_hud',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 22,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@status\ncabin_temp_c:n:22.0\ntarget_c:n:21.0\ncompressor_on:b:true\napplied_by[n]:n:4102'
    }
  ];
}

// ---------------------------------------------------------------------------
// Scenario 2: ADAS Telemetry Subscriber Stall & ENOBUFS Delta Drop
// ---------------------------------------------------------------------------
const ADAS_CONTRACTS: PpsObjectContract[] = [
  {
    objectPath: '/pps/adas/radar/tracks',
    description: '50 Hz millimeter-wave radar target tracks for AEB and recorder',
    attributes: [
      { name: 'track_count', encoding: 'n', min: 0, max: 64, description: 'Active radar targets' },
      { name: 'nearest_m', encoding: 'n', min: 0.2, max: 250, description: 'Closest obstacle range in m' },
      { name: 'ttc_ms', encoding: 'n', min: 0, max: 20000, description: 'Time to collision in ms' },
      { name: 'objects', encoding: 'json', description: 'Compact JSON array of nearest track vectors' }
    ]
  }
];

function buildAdasEnobufsFrames(): PpsTraceFrame[] {
  const baseNs = 2_450_000_000_000;
  const frames: PpsTraceFrame[] = [];

  // 12 healthy AEB planner frames (seq 101..112, 20ms period = 50 Hz)
  for (let i = 0; i < 12; i++) {
    const seq = 101 + i;
    const t = baseNs + i * 20_000_000;
    const dist = (42.8 - i * 0.9).toFixed(1);
    const ttc = Math.round(3100 - i * 85);
    frames.push({
      id: `adas-b-aeb-${seq}`,
      seq,
      objectPath: '/pps/adas/radar/tracks',
      queryOptions: '?wait,delta',
      publishTsNs: t,
      readTsNs: t + 185_000 + (i % 3) * 20_000,
      publisherPid: 5210,
      publisherName: 'radar_pub',
      subscriberPid: 5220,
      subscriberName: 'aeb_planner',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 42,
      queueDepth: 1 + (i % 2),
      queueCapacity: 32,
      enobufs: false,
      wire: `@tracks\ntrack_count:n:6\nnearest_m:n:${dist}\nttc_ms:n:${ttc}\nobjects:json:[{"id":14,"rng":${dist},"vel":-11.2}]`
    });
  }

  // logger_svc (SCHED_OTHER prio 10): reads 101..104, stalls, drops 105..108 (4 frames!), hits ENOBUFS at 109, recovers 110..112
  const loggerEntries: Array<{
    seq: number;
    lagUs: number;
    qDepth: number;
    enobufs: boolean;
  }> = [
    { seq: 101, lagUs: 840, qDepth: 4, enobufs: false },
    { seq: 102, lagUs: 2_600, qDepth: 10, enobufs: false },
    { seq: 103, lagUs: 9_400, qDepth: 19, enobufs: false },
    { seq: 104, lagUs: 24_800, qDepth: 28, enobufs: false },
    // seq 105, 106, 107, 108 dropped due to ?delta queue overflow (ENOBUFS)
    { seq: 109, lagUs: 64_200, qDepth: 32, enobufs: true },
    { seq: 110, lagUs: 38_500, qDepth: 32, enobufs: true },
    { seq: 111, lagUs: 16_900, qDepth: 21, enobufs: false },
    { seq: 112, lagUs: 7_200, qDepth: 12, enobufs: false }
  ];

  for (const entry of loggerEntries) {
    const idx = entry.seq - 101;
    const t = baseNs + idx * 20_000_000;
    const dist = (42.8 - idx * 0.9).toFixed(1);
    const ttc = Math.round(3100 - idx * 85);
    frames.push({
      id: `adas-b-log-${entry.seq}`,
      seq: entry.seq,
      objectPath: '/pps/adas/radar/tracks',
      queryOptions: '?wait,delta',
      publishTsNs: t,
      readTsNs: t + entry.lagUs * 1000,
      publisherPid: 5210,
      publisherName: 'radar_pub',
      subscriberPid: 5288,
      subscriberName: 'logger_svc',
      subscriberPolicy: 'SCHED_OTHER',
      subscriberPrio: 10,
      queueDepth: entry.qDepth,
      queueCapacity: 32,
      enobufs: entry.enobufs,
      wire: `@tracks\ntrack_count:n:6\nnearest_m:n:${dist}\nttc_ms:n:${ttc}\nobjects:json:[{"id":14,"rng":${dist},"vel":-11.2}]`
    });
  }

  return frames.sort((a, b) => a.publishTsNs - b.publishTsNs);
}

function buildAdasMitigatedFrames(): PpsTraceFrame[] {
  const baseNs = 2_450_000_000_000;
  const frames: PpsTraceFrame[] = [];

  for (let i = 0; i < 12; i++) {
    const seq = 101 + i;
    const t = baseNs + i * 20_000_000;
    const dist = (42.8 - i * 0.9).toFixed(1);
    const ttc = Math.round(3100 - i * 85);
    const wire = `@tracks\ntrack_count:n:6\nnearest_m:n:${dist}\nttc_ms:n:${ttc}\nobjects:json:[{"id":14,"rng":${dist},"vel":-11.2}]`;

    frames.push({
      id: `adas-m-aeb-${seq}`,
      seq,
      objectPath: '/pps/adas/radar/tracks',
      queryOptions: '?wait,delta',
      publishTsNs: t,
      readTsNs: t + 180_000,
      publisherPid: 5210,
      publisherName: 'radar_pub',
      subscriberPid: 5220,
      subscriberName: 'aeb_planner',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 42,
      queueDepth: 1,
      queueCapacity: 64,
      enobufs: false,
      wire
    });

    frames.push({
      id: `adas-m-log-${seq}`,
      seq,
      objectPath: '/pps/adas/radar/tracks',
      queryOptions: '?wait,delta',
      publishTsNs: t,
      readTsNs: t + 390_000 + (i % 3) * 35_000,
      publisherPid: 5210,
      publisherName: 'radar_pub',
      subscriberPid: 5288,
      subscriberName: 'logger_svc',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 28,
      queueDepth: 2 + (i % 3),
      queueCapacity: 64,
      enobufs: false,
      wire
    });
  }

  return frames.sort((a, b) => a.publishTsNs - b.publishTsNs);
}

// ---------------------------------------------------------------------------
// Scenario 3: Medical Monitor Schema Drift & [n] Transient Leak
// ---------------------------------------------------------------------------
const MEDICAL_CONTRACTS: PpsObjectContract[] = [
  {
    objectPath: '/pps/med/pump/cmd',
    description: 'Infusion pump command channel requiring strict numeric types and [n] non-persistent commands',
    attributes: [
      { name: 'bolus_rate_ml_hr', encoding: 'n', min: 0, max: 120, description: 'Infusion rate in mL/hr' },
      { name: 'cmd_prime', encoding: 's', enumValues: ['start', 'stop', 'purge'], expectTransient: true, description: 'One-shot prime trigger (must use [n])' },
      { name: 'alarm_ack', encoding: 'b', expectTransient: true, description: 'One-shot alarm silence trigger (must use [n])' }
    ]
  },
  {
    objectPath: '/pps/med/vitals/spo2',
    description: 'Bedside SpO2 pulse oximeter stream',
    attributes: [
      { name: 'spo2_pct', encoding: 'n', min: 50, max: 100, description: 'Oxygen saturation percentage' },
      { name: 'waveform', encoding: 'json', description: 'Plethysmograph waveform samples' }
    ]
  }
];

function buildMedicalBaselineFrames(): PpsTraceFrame[] {
  const baseNs = 3_110_000_000_000;
  return [
    {
      id: 'med-b-1',
      seq: 1,
      objectPath: '/pps/med/vitals/spo2',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 10_000_000,
      readTsNs: baseNs + 10_240_000,
      publisherPid: 6355,
      publisherName: 'sensor_hub',
      subscriberPid: 6380,
      subscriberName: 'patient_mon',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 34,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@spo2\nspo2_pct:n:98\nwaveform:json:{"samples":[97,98,98,97]}'
    },
    {
      id: 'med-b-2',
      seq: 1,
      objectPath: '/pps/med/pump/cmd',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 48_000_000,
      readTsNs: baseNs + 48_310_000,
      publisherPid: 6310,
      publisherName: 'infusion_ui',
      subscriberPid: 6340,
      subscriberName: 'pump_ctrl',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 40,
      queueDepth: 2,
      queueCapacity: 32,
      enobufs: false,
      // Type mismatch: string "5.0ml" written to :n: dosage attribute + missing [n] on cmd_prime!
      wire: '@cmd\nbolus_rate_ml_hr:s:5.0ml\ncmd_prime:s:start'
    },
    {
      id: 'med-b-3',
      seq: 2,
      objectPath: '/pps/med/pump/cmd',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 112_000_000,
      readTsNs: baseNs + 112_270_000,
      publisherPid: 6310,
      publisherName: 'infusion_ui',
      subscriberPid: 6340,
      subscriberName: 'pump_ctrl',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 40,
      queueDepth: 2,
      queueCapacity: 32,
      enobufs: false,
      // Out-of-range dosage (145 > 120) + missing [n] on alarm_ack
      wire: '@cmd\nbolus_rate_ml_hr:n:145.0\nalarm_ack:b:true'
    },
    {
      id: 'med-b-4',
      seq: 2,
      objectPath: '/pps/med/vitals/spo2',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 165_000_000,
      readTsNs: baseNs + 165_260_000,
      publisherPid: 6355,
      publisherName: 'sensor_hub',
      subscriberPid: 6380,
      subscriberName: 'patient_mon',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 34,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      // Malformed JSON truncation
      wire: '@spo2\nspo2_pct:n:97\nwaveform:json:{"samples":[97,97,'
    },
    {
      id: 'med-b-5',
      seq: 3,
      objectPath: '/pps/med/vitals/spo2',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 220_000_000,
      readTsNs: baseNs + 220_230_000,
      publisherPid: 6355,
      publisherName: 'sensor_hub',
      subscriberPid: 6380,
      subscriberName: 'patient_mon',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 34,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@spo2\nspo2_pct:n:98\nwaveform:json:{"samples":[98,98,99,98]}'
    }
  ];
}

function buildMedicalMitigatedFrames(): PpsTraceFrame[] {
  const baseNs = 3_110_000_000_000;
  return [
    {
      id: 'med-m-1',
      seq: 1,
      objectPath: '/pps/med/vitals/spo2',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 10_000_000,
      readTsNs: baseNs + 10_210_000,
      publisherPid: 6355,
      publisherName: 'sensor_hub',
      subscriberPid: 6380,
      subscriberName: 'patient_mon',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 34,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@spo2\nspo2_pct:n:98\nwaveform:json:{"samples":[97,98,98,97]}'
    },
    {
      id: 'med-m-2',
      seq: 1,
      objectPath: '/pps/med/pump/cmd',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 48_000_000,
      readTsNs: baseNs + 48_240_000,
      publisherPid: 6310,
      publisherName: 'infusion_ui',
      subscriberPid: 6340,
      subscriberName: 'pump_ctrl',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 40,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@cmd\nbolus_rate_ml_hr:n:5.0\ncmd_prime[n]:s:start'
    },
    {
      id: 'med-m-3',
      seq: 2,
      objectPath: '/pps/med/pump/cmd',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 112_000_000,
      readTsNs: baseNs + 112_220_000,
      publisherPid: 6310,
      publisherName: 'infusion_ui',
      subscriberPid: 6340,
      subscriberName: 'pump_ctrl',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 40,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@cmd\nbolus_rate_ml_hr:n:110.0\nalarm_ack[n]:b:true'
    },
    {
      id: 'med-m-4',
      seq: 2,
      objectPath: '/pps/med/vitals/spo2',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 165_000_000,
      readTsNs: baseNs + 165_210_000,
      publisherPid: 6355,
      publisherName: 'sensor_hub',
      subscriberPid: 6380,
      subscriberName: 'patient_mon',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 34,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@spo2\nspo2_pct:n:97\nwaveform:json:{"samples":[97,97,98,97]}'
    },
    {
      id: 'med-m-5',
      seq: 3,
      objectPath: '/pps/med/vitals/spo2',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 220_000_000,
      readTsNs: baseNs + 220_200_000,
      publisherPid: 6355,
      publisherName: 'sensor_hub',
      subscriberPid: 6380,
      subscriberName: 'patient_mon',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 34,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@spo2\nspo2_pct:n:98\nwaveform:json:{"samples":[98,98,99,98]}'
    }
  ];
}

// ---------------------------------------------------------------------------
// Scenario 4: Nominal Multi-Service Cockpit Trace (Zero Faults, Verified CRC-32)
// ---------------------------------------------------------------------------
const NOMINAL_CONTRACTS: PpsObjectContract[] = [
  {
    objectPath: '/pps/cockpit/speed',
    description: 'Vehicle speed and gear state from CAN gateway',
    attributes: [
      { name: 'kph', encoding: 'n', min: 0, max: 260, description: 'Speed in km/h' },
      { name: 'gear', encoding: 's', enumValues: ['P', 'R', 'N', 'D'], description: 'Transmission gear' }
    ]
  },
  {
    objectPath: '/pps/cockpit/nav',
    description: 'Turn-by-turn navigation cues',
    attributes: [
      { name: 'next_turn', encoding: 'json', description: 'Maneuver JSON object' },
      { name: 'recalc_ping', encoding: 'b', expectTransient: true, description: 'Transient route recalc event' }
    ]
  },
  {
    objectPath: '/pps/cockpit/audio',
    description: 'Cabin audio volume and routing',
    attributes: [
      { name: 'volume', encoding: 'n', min: 0, max: 100, description: 'Master volume level' },
      { name: 'vol_step', encoding: 'n', min: -10, max: 10, expectTransient: true, description: 'Transient knob detent step' },
      { name: 'source', encoding: 's', enumValues: ['radio', 'media', 'nav_prompt'], description: 'Active audio bus' }
    ]
  }
];

function buildNominalCockpitFrames(): PpsTraceFrame[] {
  const baseNs = 4_800_000_000_000;
  return [
    {
      id: 'nom-1',
      seq: 1,
      objectPath: '/pps/cockpit/speed',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 12_000_000,
      readTsNs: baseNs + 12_195_000,
      publisherPid: 3104,
      publisherName: 'can_gateway',
      subscriberPid: 3205,
      subscriberName: 'hmi_shell',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 28,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@speed\nkph:n:64.5\ngear:s:D'
    },
    {
      id: 'nom-2',
      seq: 1,
      objectPath: '/pps/cockpit/nav',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 54_000_000,
      readTsNs: baseNs + 54_240_000,
      publisherPid: 3142,
      publisherName: 'nav_engine',
      subscriberPid: 3205,
      subscriberName: 'hmi_shell',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 28,
      queueDepth: 2,
      queueCapacity: 32,
      enobufs: false,
      wire: '@.all\n+lane_hint\n@nav\nnext_turn:json:{"dir":"right","dist_m":240}\nrecalc_ping[n]:b:false'
    },
    {
      id: 'nom-3',
      seq: 1,
      objectPath: '/pps/cockpit/audio',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 98_000_000,
      readTsNs: baseNs + 98_210_000,
      publisherPid: 3188,
      publisherName: 'audio_mgr',
      subscriberPid: 3205,
      subscriberName: 'hmi_shell',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 28,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@audio\nvolume:n:42\nvol_step[n]:n:1\nsource:s:nav_prompt\n-muted_source'
    },
    {
      id: 'nom-4',
      seq: 2,
      objectPath: '/pps/cockpit/speed',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 142_000_000,
      readTsNs: baseNs + 142_185_000,
      publisherPid: 3104,
      publisherName: 'can_gateway',
      subscriberPid: 3205,
      subscriberName: 'hmi_shell',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 28,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@speed\nkph:n:66.0\ngear:s:D'
    },
    {
      id: 'nom-5',
      seq: 2,
      objectPath: '/pps/cockpit/audio',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 195_000_000,
      readTsNs: baseNs + 195_205_000,
      publisherPid: 3188,
      publisherName: 'audio_mgr',
      subscriberPid: 3205,
      subscriberName: 'hmi_shell',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 28,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@audio\nvolume:n:43\nsource:s:media'
    },
    {
      id: 'nom-6',
      seq: 3,
      objectPath: '/pps/cockpit/speed',
      queryOptions: '?wait,delta',
      publishTsNs: baseNs + 236_000_000,
      readTsNs: baseNs + 236_190_000,
      publisherPid: 3104,
      publisherName: 'can_gateway',
      subscriberPid: 3205,
      subscriberName: 'hmi_shell',
      subscriberPolicy: 'SCHED_FIFO',
      subscriberPrio: 28,
      queueDepth: 1,
      queueCapacity: 32,
      enobufs: false,
      wire: '@speed\nkph:n:67.2\ngear:s:D'
    }
  ];
}

export const SCENARIOS: Record<ScenarioId, ScenarioPreset> = {
  'hvac-storm': {
    id: 'hvac-storm',
    shortLabel: 'IVI HVAC Storm',
    title: 'IVI Cockpit /pps/services/hvac Cyclic Feedback Storm',
    subsystem: 'Automotive Cockpit · /pps/services/hvac',
    summary:
      'hvac_ui echoes climate_ctl status back into control, amplifying 1 tap to 170 Hz (340 wakeups/s).',
    fixButtonLabel: 'Apply Source-PID Echo Guard',
    fixSummary:
      'Tag control writes with transient src_pid[n] and ignore status echoes matching getpid(), cutting bus delta rate by 82.4%.',
    contracts: HVAC_CONTRACTS,
    baselineBundle: sealBundle({
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'hvac-storm',
      mode: 'baseline',
      capturedWindowMs: 200,
      frames: buildHvacStormFrames()
    }),
    mitigatedBundle: sealBundle({
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'hvac-storm',
      mode: 'mitigated',
      capturedWindowMs: 200,
      frames: buildHvacMitigatedFrames()
    })
  },
  'adas-enobufs': {
    id: 'adas-enobufs',
    shortLabel: 'ADAS ENOBUFS Stall',
    title: 'ADAS Telemetry Subscriber Stall & ENOBUFS Delta Drop',
    subsystem: 'ADAS Perception · /pps/adas/radar/tracks',
    summary:
      'Low-priority logger_svc (SCHED_OTHER prio 10) stalls behind background I/O, overflowing its 32-slot ?delta queue with ENOBUFS and dropping 4 consecutive radar frames.',
    fixButtonLabel: 'Apply SCHED_FIFO + 64-Slot Ring',
    fixSummary:
      'Promote logger_svc to SCHED_FIFO prio 28 and expand ?delta queue headroom to 64 slots, eliminating all 4 dropped frames and ENOBUFS events.',
    contracts: ADAS_CONTRACTS,
    baselineBundle: sealBundle({
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'adas-enobufs',
      mode: 'baseline',
      capturedWindowMs: 300,
      frames: buildAdasEnobufsFrames()
    }),
    mitigatedBundle: sealBundle({
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'adas-enobufs',
      mode: 'mitigated',
      capturedWindowMs: 300,
      frames: buildAdasMitigatedFrames()
    })
  },
  'medical-schema-drift': {
    id: 'medical-schema-drift',
    shortLabel: 'Medical Schema Drift',
    title: 'Medical Monitor Schema Drift & [n] Transient Leak',
    subsystem: 'Clinical Telemetry · /pps/med/pump & spo2',
    summary:
      'infusion_ui writes string units ("5.0ml") to numeric :n: dosage, exceeds [0..120] limits, truncates SpO2 JSON, and persists one-shot commands without [n].',
    fixButtonLabel: 'Apply Schema Guard + [n] Flag',
    fixSummary:
      'Enforce typed :n: range checks, complete JSON serialization, and [n] non-persistent flags on one-shot pump commands.',
    contracts: MEDICAL_CONTRACTS,
    baselineBundle: sealBundle({
      schemaVersion: '1.0.0',
      targetArch: 'x86_64',
      qnxVersion: '8.0.0',
      scenarioId: 'medical-schema-drift',
      mode: 'baseline',
      capturedWindowMs: 250,
      frames: buildMedicalBaselineFrames()
    }),
    mitigatedBundle: sealBundle({
      schemaVersion: '1.0.0',
      targetArch: 'x86_64',
      qnxVersion: '8.0.0',
      scenarioId: 'medical-schema-drift',
      mode: 'mitigated',
      capturedWindowMs: 250,
      frames: buildMedicalMitigatedFrames()
    })
  },
  'nominal-cockpit': {
    id: 'nominal-cockpit',
    shortLabel: 'Nominal Cockpit',
    title: 'Nominal Multi-Service Cockpit Trace (Zero Faults)',
    subsystem: 'Digital Cluster · /pps/cockpit/*',
    summary:
      'Clean acyclic multi-service PPS bus with verified IEEE CRC-32, sub-300 us subscriber lag, strict typed contracts, and proper [n] transient events.',
    fixButtonLabel: 'Baseline Already Verified',
    fixSummary:
      'Zero cyclic storms, zero ENOBUFS drops, and zero schema or [n] persistence faults detected.',
    contracts: NOMINAL_CONTRACTS,
    baselineBundle: sealBundle({
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'nominal-cockpit',
      mode: 'baseline',
      capturedWindowMs: 250,
      frames: buildNominalCockpitFrames()
    }),
    mitigatedBundle: sealBundle({
      schemaVersion: '1.0.0',
      targetArch: 'aarch64le',
      qnxVersion: '8.0.0',
      scenarioId: 'nominal-cockpit',
      mode: 'mitigated',
      capturedWindowMs: 250,
      frames: buildNominalCockpitFrames()
    })
  }
};

export const SCENARIO_LIST: ScenarioPreset[] = [
  SCENARIOS['hvac-storm'],
  SCENARIOS['adas-enobufs'],
  SCENARIOS['medical-schema-drift'],
  SCENARIOS['nominal-cockpit']
];

export function getScenarioPreset(id: string): ScenarioPreset | undefined {
  return SCENARIOS[id as ScenarioId];
}
