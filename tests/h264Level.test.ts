import { describe, expect, it } from 'vitest';
import {
  formatH264Level,
  formatH264Profile,
  parseAvcC,
  patchAvcCLevel,
  patchAvccPacketSpsLevel,
  patchSpsNaluLevel,
} from '../src/engine/h264Level';

function makeSampleAvcC(profileIdc: number, compat: number, levelIdc: number): Uint8Array {
  // Build a minimal valid AVCDecoderConfigurationRecord with 1 SPS and 1 PPS
  const sps = new Uint8Array([0x67, profileIdc, compat, levelIdc, 0xac, 0xd9, 0x40]);
  const pps = new Uint8Array([0x68, 0xee, 0x3c, 0x80]);

  const out = new Uint8Array(6 + 2 + sps.length + 1 + 2 + pps.length);
  out[0] = 1; // configurationVersion
  out[1] = profileIdc;
  out[2] = compat;
  out[3] = levelIdc;
  out[4] = 0xff; // 4-byte NAL length size (3 + 1 = 4)
  out[5] = 0xe1; // 1 SPS
  out[6] = (sps.length >> 8) & 0xff;
  out[7] = sps.length & 0xff;
  out.set(sps, 8);
  const ppsOff = 8 + sps.length;
  out[ppsOff] = 1; // 1 PPS
  out[ppsOff + 1] = (pps.length >> 8) & 0xff;
  out[ppsOff + 2] = pps.length & 0xff;
  out.set(pps, ppsOff + 3);
  return out;
}

describe('h264Level', () => {
  it('parses avcC header fields accurately', () => {
    const avcC = makeSampleAvcC(100, 0x00, 42);
    const info = parseAvcC(avcC);
    expect(info).toEqual({
      profileIdc: 100,
      profileCompatibility: 0,
      levelIdc: 42,
      nalLengthSize: 4,
    });
    expect(formatH264Profile(100)).toBe('High');
    expect(formatH264Level(42)).toBe('4.2');
    expect(formatH264Level(41)).toBe('4.1');
  });

  it('patches avcC level_idc from 4.2 (42) down to 4.1 (41) in header and SPS', () => {
    const avcC = makeSampleAvcC(100, 0x00, 42);
    const { data, patched } = patchAvcCLevel(avcC, 41);
    expect(patched).toBe(true);
    expect(data[3]).toBe(41);
    // SPS starts at offset 8: [0x67, profile, compat, level]
    expect(data[11]).toBe(41);
    // Original buffer must remain untouched (pure function)
    expect(avcC[3]).toBe(42);
    expect(avcC[11]).toBe(42);
  });

  it('does not modify avcC when level is already <= 4.1', () => {
    const avcC = makeSampleAvcC(100, 0x00, 41);
    const { data, patched } = patchAvcCLevel(avcC, 41);
    expect(patched).toBe(false);
    expect(data).toBe(avcC);
  });

  it('handles RBSP emulation prevention bytes (0x00 0x00 0x03) inside SPS NALU', () => {
    // Artificial SPS with profile=0x00, compat=0x00, emulation byte 0x03, level=0x33 (5.1)
    const spsWithEpb = new Uint8Array([0x67, 0x00, 0x00, 0x03, 0x33, 0xaa]);
    const patched = patchSpsNaluLevel(spsWithEpb, 41);
    expect(patched[3]).toBe(0x03); // emulation prevention byte preserved
    expect(patched[4]).toBe(41); // true RBSP index 2 patched
  });

  it('patches inline SPS NALUs inside length-prefixed AVCC packets and leaves IDR/SEI intact', () => {
    // Packet with 4-byte length prefix: SEI (type 6) + SPS (type 7, level 51) + IDR (type 5)
    const sei = new Uint8Array([0x06, 0x05, 0x01, 0xaa]);
    const sps = new Uint8Array([0x67, 0x64, 0x00, 51, 0xac, 0xd9]);
    const idr = new Uint8Array([0x65, 0x88, 0x84, 0x00, 0x33]);

    const totalLen = 4 + sei.length + 4 + sps.length + 4 + idr.length;
    const pkt = new Uint8Array(totalLen);
    const view = new DataView(pkt.buffer);
    let off = 0;
    for (const nalu of [sei, sps, idr]) {
      view.setUint32(off, nalu.length);
      off += 4;
      pkt.set(nalu, off);
      off += nalu.length;
    }

    const patched = patchAvccPacketSpsLevel(pkt, 4, 41);
    expect(patched).not.toBe(pkt);
    // SPS level byte offset = (4 + 4) + 4 + 3 = 15
    expect(patched[15]).toBe(41);
    // IDR data untouched
    const idrStart = 4 + sei.length + 4 + sps.length + 4;
    expect(patched.subarray(idrStart)).toEqual(idr);
  });
});
