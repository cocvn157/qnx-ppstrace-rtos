import { describe, expect, it } from 'vitest';
import {
  computeBundleCrc32,
  crc32Bytes,
  crc32String,
  encodeBinaryTraceBundle,
  formatCrc32Hex,
  QNX_PPS_HEADER_BYTES,
  QNX_PPS_RECORD_HEADER_BYTES,
  QNX_PPS_TRACE_MAGIC,
  verifyBinaryTraceBundle,
  verifyTraceBundle
} from '../src/engine/crc32.ts';
import { SCENARIO_LIST, SCENARIOS } from '../src/engine/scenarios.ts';

describe('IEEE 802.3 CRC-32 & QPPS Binary Trace Format', () => {
  it('matches standard IEEE 802.3 check vector ("123456789" -> 0xCBF43926)', () => {
    const crc = crc32String('123456789');
    expect(crc).toBe(0xcbf43926);
    expect(formatCrc32Hex(crc)).toBe('0xCBF43926');
  });

  it('computes 0x00000000 for empty input', () => {
    expect(crc32Bytes(new Uint8Array(0))).toBe(0);
    expect(formatCrc32Hex(0)).toBe('0x00000000');
  });

  it('supports incremental streaming updates identically to single-pass', () => {
    const part1 = crc32String('12345');
    const full = crc32String('6789', part1);
    expect(full).toBe(0xcbf43926);
  });

  it('produces deterministic CRC-32 for UTF-8 PPS wire strings', () => {
    const wire = '@control\nsetpoint_c:n:21.5\nsrc_pid[n]:n:4102\n';
    expect(crc32String(wire)).toBe(crc32String(wire));
    expect(crc32String(wire)).not.toBe(crc32String(wire.replace('21.5', '21.6')));
  });

  it('verifies all built-in baseline and mitigated scenario bundles', () => {
    for (const preset of SCENARIO_LIST) {
      const baseRes = verifyTraceBundle(preset.baselineBundle);
      const mitRes = verifyTraceBundle(preset.mitigatedBundle);
      expect(baseRes.valid).toBe(true);
      expect(mitRes.valid).toBe(true);
      expect(baseRes.computedCrc32Hex).toMatch(/^0x[0-9A-F]{8}$/);
      expect(mitRes.computedCrc32Hex).toMatch(/^0x[0-9A-F]{8}$/);
    }
  });

  it('normalizes lowercase expected crc32Hex during verification', () => {
    const bundle = {
      ...SCENARIOS['nominal-cockpit'].baselineBundle,
      crc32Hex: SCENARIOS['nominal-cockpit'].baselineBundle.crc32Hex.toLowerCase()
    };
    expect(verifyTraceBundle(bundle).valid).toBe(true);
  });

  it('detects single-character tampering inside a frame wire payload', () => {
    const orig = SCENARIOS['hvac-storm'].baselineBundle;
    const tampered = {
      ...orig,
      frames: orig.frames.map((f, i) =>
        i === 0 ? { ...f, wire: f.wire.replace('21.5', '21.9') } : f
      )
    };
    const res = verifyTraceBundle(tampered);
    expect(res.valid).toBe(false);
    expect(res.computedCrc32Hex).not.toBe(res.expectedCrc32Hex);
  });

  it('detects metadata tampering (sequence number or ENOBUFS bit)', () => {
    const orig = SCENARIOS['adas-enobufs'].baselineBundle;
    const tamperedSeq = {
      ...orig,
      frames: orig.frames.map((f, i) => (i === 1 ? { ...f, seq: f.seq + 1 } : f))
    };
    const tamperedEnobufs = {
      ...orig,
      frames: orig.frames.map((f, i) => (i === 0 ? { ...f, enobufs: !f.enobufs } : f))
    };
    expect(verifyTraceBundle(tamperedSeq).valid).toBe(false);
    expect(verifyTraceBundle(tamperedEnobufs).valid).toBe(false);
  });

  it('recomputes identical bundle CRC on cloned frames', () => {
    const orig = SCENARIOS['medical-schema-drift'].baselineBundle;
    const cloned = structuredClone(orig.frames);
    expect(computeBundleCrc32(cloned)).toBe(orig.crc32Hex);
  });

  it('encodes and verifies packed little-endian binary QPPS bundles matching qnx_pps_wire.h', () => {
    const bundle = SCENARIOS['nominal-cockpit'].baselineBundle;
    const bin = encodeBinaryTraceBundle(bundle);
    const verified = verifyBinaryTraceBundle(bin);

    expect(verified.valid).toBe(true);
    expect(verified.magic).toBe(QNX_PPS_TRACE_MAGIC);
    expect(verified.version).toBe(1);
    expect(verified.recordCount).toBe(bundle.frames.length);
    expect(verified.storedCrc32Hex).toBe(verified.computedCrc32Hex);

    const expectedWireLen = bundle.frames.reduce(
      (sum, f) => sum + new TextEncoder().encode(f.wire).length,
      0
    );
    expect(bin.length).toBe(
      QNX_PPS_HEADER_BYTES +
        bundle.frames.length * QNX_PPS_RECORD_HEADER_BYTES +
        expectedWireLen
    );
  });

  it('rejects binary QPPS bundle when a single payload byte is flipped', () => {
    const bin = encodeBinaryTraceBundle(SCENARIOS['hvac-storm'].mitigatedBundle);
    bin[bin.length - 1] ^= 0x01;
    const verified = verifyBinaryTraceBundle(bin);
    expect(verified.valid).toBe(false);
    expect(verified.storedCrc32Hex).not.toBe(verified.computedCrc32Hex);
  });

  it('rejects binary QPPS bundle with corrupted magic header', () => {
    const bin = encodeBinaryTraceBundle(SCENARIOS['hvac-storm'].mitigatedBundle);
    bin[0] = 0x00;
    expect(verifyBinaryTraceBundle(bin).valid).toBe(false);
  });

  it('rejects truncated binary buffers shorter than 24-byte header', () => {
    expect(verifyBinaryTraceBundle(new Uint8Array(12)).valid).toBe(false);
  });

  it('sets QNX_PPS_REC_ENOBUFS (0x0001) and QNX_PPS_REC_HAS_TRANSIENT (0x0004) flags in binary records', () => {
    const adasBin = encodeBinaryTraceBundle(SCENARIOS['adas-enobufs'].baselineBundle);
    const adasView = new DataView(adasBin.buffer, adasBin.byteOffset, adasBin.byteLength);
    let offset = QNX_PPS_HEADER_BYTES;
    let sawEnobufs = false;
    for (let i = 0; i < SCENARIOS['adas-enobufs'].baselineBundle.frames.length; i++) {
      const recFlags = adasView.getUint16(offset + 32, true);
      const wireLen = adasView.getUint16(offset + 34, true);
      if ((recFlags & 0x0001) !== 0) sawEnobufs = true;
      offset += QNX_PPS_RECORD_HEADER_BYTES + wireLen;
    }
    expect(sawEnobufs).toBe(true);

    const nomBin = encodeBinaryTraceBundle(SCENARIOS['nominal-cockpit'].baselineBundle);
    const nomView = new DataView(nomBin.buffer, nomBin.byteOffset, nomBin.byteLength);
    let nomOffset = QNX_PPS_HEADER_BYTES;
    let sawTransient = false;
    for (let i = 0; i < SCENARIOS['nominal-cockpit'].baselineBundle.frames.length; i++) {
      const recFlags = nomView.getUint16(nomOffset + 32, true);
      const wireLen = nomView.getUint16(nomOffset + 34, true);
      if ((recFlags & 0x0004) !== 0) sawTransient = true;
      nomOffset += QNX_PPS_RECORD_HEADER_BYTES + wireLen;
    }
    expect(sawTransient).toBe(true);
  });

  it('marks bundle flags=1 in binary header for mitigated mode and 0 for baseline mode', () => {
    const baseBin = encodeBinaryTraceBundle(SCENARIOS['hvac-storm'].baselineBundle);
    const mitBin = encodeBinaryTraceBundle(SCENARIOS['hvac-storm'].mitigatedBundle);
    expect(new DataView(baseBin.buffer).getUint16(6, true)).toBe(0);
    expect(new DataView(mitBin.buffer).getUint16(6, true)).toBe(1);
  });
});
