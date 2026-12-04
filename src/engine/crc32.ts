import type { PpsTraceBundle, PpsTraceFrame } from './types.ts';

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

const textEncoder = new TextEncoder();

export const QNX_PPS_TRACE_MAGIC = 0x51505053; // 'QPPS'
export const QNX_PPS_TRACE_VERSION = 1;
export const QNX_PPS_HEADER_BYTES = 24;
export const QNX_PPS_RECORD_HEADER_BYTES = 36;

/** Standard IEEE 802.3 CRC-32 ("123456789" -> 0xCBF43926). */
export function crc32Bytes(data: Uint8Array, initialCrc = 0): number {
  let crc = (~initialCrc) >>> 0;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (~crc) >>> 0;
}

export function crc32String(input: string, initialCrc = 0): number {
  return crc32Bytes(textEncoder.encode(input), initialCrc);
}

export function formatCrc32Hex(crc: number): string {
  return `0x${(crc >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

/** Deterministic canonical byte stream across trace frames for CRC-32 sealing. */
export function canonicalizeFrames(frames: PpsTraceFrame[]): string {
  return frames
    .map(
      (f) =>
        `${f.seq}|${f.objectPath}|${f.queryOptions}|${f.publishTsNs}|${f.readTsNs}|` +
        `${f.publisherPid}|${f.subscriberPid}|${f.queueDepth}/${f.queueCapacity}|` +
        `${f.enobufs ? 1 : 0}|${f.wire}`
    )
    .join('\n---\n');
}

export function computeBundleCrc32(frames: PpsTraceFrame[]): string {
  return formatCrc32Hex(crc32String(canonicalizeFrames(frames)));
}

export function verifyTraceBundle(bundle: PpsTraceBundle): {
  valid: boolean;
  computedCrc32Hex: string;
  expectedCrc32Hex: string;
} {
  const computedCrc32Hex = computeBundleCrc32(bundle.frames);
  const expectedCrc32Hex = bundle.crc32Hex.toUpperCase().replace(/^0X/, '0x');
  return {
    valid: computedCrc32Hex === expectedCrc32Hex,
    computedCrc32Hex,
    expectedCrc32Hex
  };
}

/**
 * Encodes a PpsTraceBundle into the packed little-endian binary format defined
 * in qnx-target/qnx_pps_wire.h (24-byte header + N * (36-byte record + wire)).
 */
export function encodeBinaryTraceBundle(bundle: PpsTraceBundle): Uint8Array<ArrayBuffer> {
  const encodedPayloads = bundle.frames.map((f) => textEncoder.encode(f.wire));
  const payloadRegionSize = encodedPayloads.reduce(
    (sum, bytes) => sum + QNX_PPS_RECORD_HEADER_BYTES + bytes.length,
    0
  );
  const totalBytes = QNX_PPS_HEADER_BYTES + payloadRegionSize;
  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  let offset = QNX_PPS_HEADER_BYTES;
  for (let i = 0; i < bundle.frames.length; i++) {
    const f = bundle.frames[i];
    const wireBytes = encodedPayloads[i];
    let recFlags = 0;
    if (f.enobufs) recFlags |= 0x0001;
    if (f.wire.includes('[n]:')) recFlags |= 0x0004;

    view.setUint32(offset + 0, f.seq >>> 0, true);
    view.setBigUint64(offset + 4, BigInt(Math.max(0, Math.trunc(f.publishTsNs))), true);
    view.setBigUint64(offset + 12, BigInt(Math.max(0, Math.trunc(f.readTsNs))), true);
    view.setUint32(offset + 20, f.publisherPid >>> 0, true);
    view.setUint32(offset + 24, f.subscriberPid >>> 0, true);
    view.setUint16(offset + 28, f.queueDepth & 0xffff, true);
    view.setUint16(offset + 30, f.queueCapacity & 0xffff, true);
    view.setUint16(offset + 32, recFlags & 0xffff, true);
    view.setUint16(offset + 34, wireBytes.length & 0xffff, true);

    u8.set(wireBytes, offset + QNX_PPS_RECORD_HEADER_BYTES);
    offset += QNX_PPS_RECORD_HEADER_BYTES + wireBytes.length;
  }

  const payloadCrc = crc32Bytes(u8.subarray(QNX_PPS_HEADER_BYTES));

  view.setUint32(0, QNX_PPS_TRACE_MAGIC, true);
  view.setUint16(4, QNX_PPS_TRACE_VERSION, true);
  view.setUint16(6, bundle.mode === 'mitigated' ? 1 : 0, true);
  view.setUint32(8, bundle.frames.length >>> 0, true);
  view.setUint32(12, 1_000_000, true); // 1 GHz monotonic ns reference
  view.setUint32(16, payloadCrc >>> 0, true);
  view.setUint32(20, 0, true);

  return u8;
}

export function verifyBinaryTraceBundle(bytes: Uint8Array): {
  valid: boolean;
  magic: number;
  version: number;
  recordCount: number;
  storedCrc32Hex: string;
  computedCrc32Hex: string;
} {
  if (bytes.length < QNX_PPS_HEADER_BYTES) {
    return {
      valid: false,
      magic: 0,
      version: 0,
      recordCount: 0,
      storedCrc32Hex: '0x00000000',
      computedCrc32Hex: '0x00000000'
    };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint16(4, true);
  const recordCount = view.getUint32(8, true);
  const storedCrc = view.getUint32(16, true);
  const computedCrc = crc32Bytes(bytes.subarray(QNX_PPS_HEADER_BYTES));

  return {
    valid:
      magic === QNX_PPS_TRACE_MAGIC &&
      version === QNX_PPS_TRACE_VERSION &&
      storedCrc === computedCrc,
    magic,
    version,
    recordCount,
    storedCrc32Hex: formatCrc32Hex(storedCrc),
    computedCrc32Hex: formatCrc32Hex(computedCrc)
  };
}
