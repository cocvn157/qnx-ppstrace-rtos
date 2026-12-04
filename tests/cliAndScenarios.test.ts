import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzePpsTrace } from '../src/engine/analyzer.ts';
import { CODELAB_STEPS } from '../src/engine/codelabData.ts';
import { getScenarioPreset, SCENARIO_LIST, SCENARIOS } from '../src/engine/scenarios.ts';

const ROOT = resolve(process.cwd());
const CLI_PATH = resolve(ROOT, 'cli', 'qnx-ppstrace.mjs');

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: ROOT,
    encoding: 'utf8'
  });
}

describe('Host CLI, Built-in Scenarios, Codelab & QNX 8.0 C11 Target Integrity', () => {
  it('validates nominal-cockpit scenario has zero faults, verified CRC-32, dir add & attr delete', () => {
    const preset = SCENARIOS['nominal-cockpit'];
    const report = analyzePpsTrace(preset.baselineBundle, preset.contracts);
    expect(report.health).toBe('nominal');
    expect(report.totalFaults).toBe(0);
    expect(report.crcValid).toBe(true);
    expect(report.snapshots['/pps/cockpit/nav'].directoryChildren).toContain('lane_hint');
    expect(report.snapshots['/pps/cockpit/audio'].deletedAttributes).toContain('muted_source');
  });

  it('produces 10 timeline buckets for every built-in scenario', () => {
    for (const preset of SCENARIO_LIST) {
      const rep = analyzePpsTrace(preset.baselineBundle, preset.contracts);
      expect(rep.timeline).toHaveLength(10);
    }
  });

  it('CLI returns exit 2 and valid JSON with 82.4% counterfactual on hvac-storm baseline', () => {
    const res = runCli(['--scenario', 'hvac-storm', '--verify', '--json']);
    expect(res.status).toBe(2);
    const json = JSON.parse(res.stdout);
    expect(json.health).toBe('critical');
    expect(json.crcValid).toBe(true);
    expect(json.cyclicStorms).toHaveLength(1);
    expect(json.counterfactual.deltaRateReductionPct).toBe(82.4);
  });

  it('CLI returns exit 0 on hvac-storm --mitigated', () => {
    const res = runCli(['--scenario', 'hvac-storm', '--mitigated', '--verify', '--json']);
    expect(res.status).toBe(0);
    const json = JSON.parse(res.stdout);
    expect(json.health).toBe('nominal');
    expect(json.metrics.totalFaults).toBe(0);
  });

  it('CLI returns exit 2 with 4 dropped frames on adas-enobufs baseline and exit 0 when mitigated', () => {
    const failRes = runCli(['--scenario', 'adas-enobufs', '--verify', '--json']);
    expect(failRes.status).toBe(2);
    expect(JSON.parse(failRes.stdout).metrics.totalDroppedFrames).toBe(4);

    const passRes = runCli(['--scenario', 'adas-enobufs', '--mitigated', '--verify', '--json']);
    expect(passRes.status).toBe(0);
    expect(JSON.parse(passRes.stdout).metrics.totalDroppedFrames).toBe(0);
  });

  it('CLI returns exit 2 with 5 schema faults on medical-schema-drift and exit 0 when mitigated', () => {
    const failRes = runCli(['--scenario', 'medical-schema-drift', '--verify', '--json']);
    expect(failRes.status).toBe(2);
    expect(JSON.parse(failRes.stdout).schemaDrifts).toHaveLength(5);

    const passRes = runCli([
      '--scenario',
      'medical-schema-drift',
      '--mitigated',
      '--verify',
      '--json'
    ]);
    expect(passRes.status).toBe(0);
    expect(JSON.parse(passRes.stdout).schemaDrifts).toHaveLength(0);
  });

  it('CLI returns exit 0 on nominal-cockpit', () => {
    const res = runCli(['--scenario', 'nominal-cockpit', '--verify', '--json']);
    expect(res.status).toBe(0);
    const json = JSON.parse(res.stdout);
    expect(json.health).toBe('nominal');
    expect(json.crcValid).toBe(true);
  });

  it('CLI --list --json enumerates all 4 built-in scenarios', () => {
    const res = runCli(['--list', '--json']);
    expect(res.status).toBe(0);
    const json = JSON.parse(res.stdout);
    expect(json.scenarios).toHaveLength(4);
  });

  it('CLI --file --verify catches tampered external JSON trace bundle and returns exit 2', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qnx-ppstrace-cli-'));
    try {
      const tamperedPath = join(dir, 'tampered.json');
      const payload = {
        bundle: {
          ...SCENARIOS['nominal-cockpit'].baselineBundle,
          crc32Hex: '0x00000001'
        },
        contracts: SCENARIOS['nominal-cockpit'].contracts
      };
      writeFileSync(tamperedPath, JSON.stringify(payload), 'utf8');
      const res = runCli(['--file', tamperedPath, '--verify', '--json']);
      expect(res.status).toBe(2);
      const json = JSON.parse(res.stdout);
      expect(json.crcValid).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI returns exit 1 for unknown scenario or unknown flag', () => {
    expect(runCli(['--scenario', 'nonexistent']).status).toBe(1);
    expect(runCli(['--unknown-flag']).status).toBe(1);
  });

  it('CLI --help exits 0 with usage documentation and --file clean bundle exits 0', () => {
    const helpRes = runCli(['--help']);
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('QnxPpsTrace Host CLI');

    const dir = mkdtempSync(join(tmpdir(), 'qnx-ppstrace-ok-'));
    try {
      const okPath = join(dir, 'nominal.json');
      writeFileSync(
        okPath,
        JSON.stringify({
          bundle: SCENARIOS['nominal-cockpit'].baselineBundle,
          contracts: SCENARIOS['nominal-cockpit'].contracts
        }),
        'utf8'
      );
      const res = runCli(['--file', okPath, '--verify', '--json']);
      expect(res.status).toBe(0);
      expect(JSON.parse(res.stdout).crcValid).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates all 6 interactive Codelab steps have valid deep links and exactly 1 correct option', () => {
    expect(CODELAB_STEPS).toHaveLength(6);
    CODELAB_STEPS.forEach((step, idx) => {
      expect(step.stepNumber).toBe(idx + 1);
      expect(step.code.length).toBeGreaterThan(20);
      expect(getScenarioPreset(step.workbenchLink.scenarioId)).toBeDefined();
      const correctCount = step.check.options.filter((o) => o.correct).length;
      expect(correctCount).toBe(1);
    });
  });

  it('verifies authentic QNX 8.0 C11 target source files exist with required APIs & Makefile targets', () => {
    const headerPath = resolve(ROOT, 'qnx-target', 'qnx_pps_wire.h');
    const cPath = resolve(ROOT, 'qnx-target', 'pps_trace_probe.c');
    const makePath = resolve(ROOT, 'qnx-target', 'Makefile');

    expect(existsSync(headerPath)).toBe(true);
    expect(existsSync(cPath)).toBe(true);
    expect(existsSync(makePath)).toBe(true);

    const headerSrc = readFileSync(headerPath, 'utf8');
    const cSrc = readFileSync(cPath, 'utf8');
    const makeSrc = readFileSync(makePath, 'utf8');

    expect(headerSrc).toContain('0x51505053u');
    expect(headerSrc).toContain('QNX_PPS_OPT_NONPERSIST');
    expect(headerSrc).toContain('QNX_PPS_REC_ENOBUFS');

    expect(cSrc).toContain('<sys/neutrino.h>');
    expect(cSrc).toContain('<sys/pps.h>');
    expect(cSrc).toContain('ionotify(');
    expect(cSrc).toContain('ClockCycles()');
    expect(cSrc).toContain('O_RDONLY | O_NONBLOCK');
    expect(cSrc).not.toContain('malloc(');

    expect(makeSrc).toContain('Vgcc_ntoaarch64le');
    expect(makeSrc).toContain('Vgcc_ntox86_64');
    expect(makeSrc).toContain('-DQNX_HOST_SIM');
  });
});
