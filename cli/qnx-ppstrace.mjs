#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyzePpsTrace, compareCounterfactual } from '../src/engine/analyzer.ts';
import { getScenarioPreset, SCENARIO_LIST } from '../src/engine/scenarios.ts';

function printUsage() {
  console.log(`QnxPpsTrace Host CLI — QNX 8.0 /pps Bus Diagnostics & CI Gate

Usage:
  node cli/qnx-ppstrace.mjs --scenario <id> [--mitigated] [--verify] [--json]
  node cli/qnx-ppstrace.mjs --file <trace-bundle.json> [--verify] [--json]
  node cli/qnx-ppstrace.mjs --list

Scenarios:
  hvac-storm            IVI Cockpit /pps/services/hvac Cyclic Feedback Storm
  adas-enobufs          ADAS Telemetry Subscriber Stall & ENOBUFS Delta Drop
  medical-schema-drift  Medical Monitor Schema Drift & [n] Transient Leak
  nominal-cockpit       Nominal Multi-Service Cockpit Trace (Zero Faults)

Exit codes:
  0  Clean trace (0 faults, CRC-32 verified)
  2  Fault detected (cyclic storm, ENOBUFS/stall, schema/transient drift, or CRC mismatch)
  1  Invalid arguments or unreadable file`);
}

function parseArgs(argv) {
  const opts = {
    scenario: null,
    file: null,
    mitigated: false,
    verify: false,
    json: false,
    list: false,
    help: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--list') opts.list = true;
    else if (arg === '--mitigated') opts.mitigated = true;
    else if (arg === '--verify') opts.verify = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--scenario') {
      opts.scenario = argv[++i] ?? null;
    } else if (arg.startsWith('--scenario=')) {
      opts.scenario = arg.slice('--scenario='.length);
    } else if (arg === '--file') {
      opts.file = argv[++i] ?? null;
    } else if (arg.startsWith('--file=')) {
      opts.file = arg.slice('--file='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  if (opts.list) {
    const rows = SCENARIO_LIST.map((s) => ({
      id: s.id,
      title: s.title,
      subsystem: s.subsystem
    }));
    if (opts.json) {
      console.log(JSON.stringify({ scenarios: rows }, null, 2));
    } else {
      for (const r of rows) {
        console.log(`${r.id.padEnd(22)} ${r.title}`);
      }
    }
    process.exit(0);
  }

  let bundle;
  let contracts = [];
  let counterfactual = null;

  if (opts.file) {
    try {
      const raw = JSON.parse(readFileSync(resolve(opts.file), 'utf8'));
      bundle = raw.bundle ?? raw;
      contracts = raw.contracts ?? [];
    } catch (err) {
      console.error(`Error reading trace file "${opts.file}": ${err.message}`);
      process.exit(1);
    }
  } else {
    const scenarioId = opts.scenario ?? 'hvac-storm';
    const preset = getScenarioPreset(scenarioId);
    if (!preset) {
      console.error(`Unknown scenario "${scenarioId}". Use --list to view available scenarios.`);
      process.exit(1);
    }
    bundle = opts.mitigated ? preset.mitigatedBundle : preset.baselineBundle;
    contracts = preset.contracts;

    const baseReport = analyzePpsTrace(preset.baselineBundle, contracts);
    const mitReport = analyzePpsTrace(preset.mitigatedBundle, contracts);
    counterfactual = compareCounterfactual(baseReport, mitReport);
  }

  const report = analyzePpsTrace(bundle, contracts);
  const hasFault = report.totalFaults > 0 || (opts.verify && !report.crcValid);
  const exitCode = hasFault ? 2 : 0;

  if (opts.json) {
    const output = {
      tool: 'qnx-ppstrace',
      version: '1.0.0',
      exitCode,
      verified: opts.verify ? report.crcValid : undefined,
      scenarioId: report.scenarioId,
      mode: report.mode,
      health: report.health,
      crcValid: report.crcValid,
      crc32Hex: report.computedCrc32Hex,
      metrics: {
        totalFrames: report.totalFrames,
        capturedWindowMs: report.capturedWindowMs,
        overallDeltaRateHz: report.overallDeltaRateHz,
        estimatedWakeupsPerSec: report.estimatedWakeupsPerSec,
        peakReadLagUs: report.peakReadLagUs,
        peakQueueDepth: report.peakQueueDepth,
        peakQueueCapacity: report.peakQueueCapacity,
        totalDroppedFrames: report.totalDroppedFrames,
        totalEnobufs: report.totalEnobufs,
        totalFaults: report.totalFaults
      },
      cyclicStorms: report.cyclicStorms,
      subscriberStalls: report.subscriberStalls,
      schemaDrifts: report.schemaDrifts,
      counterfactual
    };
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log(`QnxPpsTrace Report — ${report.scenarioId} (${report.mode})`);
    console.log(
      `Health: ${report.health.toUpperCase()} | CRC-32: ${report.computedCrc32Hex} (${report.crcValid ? 'VERIFIED' : 'MISMATCH'})`
    );
    console.log(
      `Frames: ${report.totalFrames} in ${report.capturedWindowMs} ms | Rate: ${report.overallDeltaRateHz} Hz | Wakeups: ${report.estimatedWakeupsPerSec}/s | Peak Lag: ${report.peakReadLagUs} us`
    );
    console.log(
      `Faults: ${report.totalFaults} (cycles=${report.cyclicStorms.length}, stalls=${report.subscriberStalls.length}, schema=${report.schemaDrifts.length})`
    );
    for (const s of report.cyclicStorms) {
      console.log(`  [CYCLE] ${s.triggerChain} (${s.deltaRateHz} Hz, ${s.amplificationFactor}x amp)`);
    }
    for (const st of report.subscriberStalls) {
      console.log(
        `  [STALL] ${st.subscriberName} (PID ${st.subscriberPid}) on ${st.objectPath}: ${st.droppedFrames} dropped, ${st.enobufsCount} ENOBUFS -> use ${st.recommendedPolicy} prio ${st.recommendedPrio} + ${st.recommendedBufferFrames} slots`
      );
    }
    for (const d of report.schemaDrifts) {
      console.log(
        `  [SCHEMA:${d.violationType}] ${d.objectPath}:${d.attrName} expected ${d.expected}, got ${d.actual}`
      );
    }
    if (counterfactual && report.mode === 'baseline' && report.totalFaults > 0) {
      console.log(`  [COUNTERFACTUAL] ${counterfactual.summary}`);
    }
  }

  process.exit(exitCode);
}

main();
