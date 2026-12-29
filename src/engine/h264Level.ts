import { H264_TV_TARGET_LEVEL } from './types';

export interface H264AvcCInfo {
  profileIdc: number;
  profileCompatibility: number;
  levelIdc: number;
  nalLengthSize: number;
}

/**
 * Parse header metadata from an ISO 14496-15 AVCDecoderConfigurationRecord (`avcC`).
 */
export function parseAvcC(avcC: Uint8Array): H264AvcCInfo | null {
  if (avcC.length < 7 || avcC[0] !== 1) {
    return null;
  }
  return {
    profileIdc: avcC[1],
    profileCompatibility: avcC[2],
    levelIdc: avcC[3],
    nalLengthSize: (avcC[4] & 0x03) + 1,
  };
}

/**
 * Format an H.264 level_idc integer (e.g. 41 -> "4.1", 42 -> "4.2", 31 -> "3.1").
 */
export function formatH264Level(levelIdc: number): string {
  const major = Math.floor(levelIdc / 10);
  const minor = levelIdc % 10;
  return `${major}.${minor}`;
}

/**
 * Format an H.264 profile_idc integer to a human-readable profile name.
 */
export function formatH264Profile(profileIdc: number): string {
  switch (profileIdc) {
    case 66:
      return 'Baseline';
    case 77:
      return 'Main';
    case 88:
      return 'Extended';
    case 100:
      return 'High';
    case 110:
      return 'High 10';
    case 122:
      return 'High 4:2:2';
    case 244:
      return 'High 4:4:4';
    default:
      return `Profile ${profileIdc}`;
  }
}

/**
 * Patch `level_idc` inside a single raw H.264 SPS NALU (starting with NAL header byte, type 7).
 * Properly handles RBSP emulation prevention bytes (`0x00 0x00 0x03`) so we locate the exact
 * 3rd RBSP byte (`level_idc` sits at RBSP index 2 after `profile_idc` and `constraint_set_flags`).
 * Returns a new Uint8Array if modified, or the original array if unchanged.
 */
export function patchSpsNaluLevel(
  nalu: Uint8Array,
  targetLevelIdc: number = H264_TV_TARGET_LEVEL,
): Uint8Array {
  if (nalu.length < 4) return nalu;
  const nalUnitType = nalu[0] & 0x1f;
  if (nalUnitType !== 7) return nalu;

  // Map RBSP byte indices (after 1-byte NAL header) to raw NALU byte offsets,
  // skipping emulation prevention bytes (0x03 preceded by 0x00 0x00).
  let rbspIdx = 0;
  let zeros = 0;
  let levelOffset = -1;

  for (let i = 1; i < nalu.length; i++) {
    const b = nalu[i];
    if (zeros >= 2 && b === 0x03) {
      zeros = 0;
      continue; // Emulation prevention byte
    }
    if (rbspIdx === 2) {
      levelOffset = i;
      break;
    }
    rbspIdx++;
    zeros = b === 0x00 ? zeros + 1 : 0;
  }

  if (levelOffset === -1 || nalu[levelOffset] <= targetLevelIdc) {
    return nalu;
  }

  // Note: targetLevelIdc (e.g. 41 = 0x29) is never 0x00..0x03, so replacing it
  // cannot create or break an emulation prevention sequence (0x00 0x00 0x00..0x03).
  const patched = new Uint8Array(nalu);
  patched[levelOffset] = targetLevelIdc;
  return patched;
}

/**
 * Losslessly patch `level_idc` in an `AVCDecoderConfigurationRecord` (`avcC`),
 * updating both the `avcC[3]` header byte and every SPS NALU stored inside `avcC`.
 * Returns a new Uint8Array if patched, or the original if already <= targetLevelIdc.
 */
export function patchAvcCLevel(
  avcC: Uint8Array,
  targetLevelIdc: number = H264_TV_TARGET_LEVEL,
): { data: Uint8Array; patched: boolean } {
  const info = parseAvcC(avcC);
  if (!info || info.levelIdc <= targetLevelIdc) {
    return { data: avcC, patched: false };
  }

  const out = new Uint8Array(avcC);
  let didPatch = false;

  if (out[3] > targetLevelIdc) {
    out[3] = targetLevelIdc;
    didPatch = true;
  }

  const numSps = out[5] & 0x1f;
  let offset = 6;
  for (let i = 0; i < numSps; i++) {
    if (offset + 2 > out.length) break;
    const spsLen = (out[offset] << 8) | out[offset + 1];
    offset += 2;
    if (offset + spsLen > out.length) break;

    const spsSlice = out.subarray(offset, offset + spsLen);
    const patchedSps = patchSpsNaluLevel(spsSlice, targetLevelIdc);
    if (patchedSps !== spsSlice) {
      out.set(patchedSps, offset);
      didPatch = true;
    }
    offset += spsLen;
  }

  return { data: didPatch ? out : avcC, patched: didPatch };
}

/**
 * Losslessly patch any inline SPS NALUs (type 7) inside a length-prefixed (AVCC format)
 * H.264 encoded video packet. Returns the original buffer if no SPS needed patching.
 */
export function patchAvccPacketSpsLevel(
  packetData: Uint8Array,
  nalLengthSize: number,
  targetLevelIdc: number = H264_TV_TARGET_LEVEL,
): Uint8Array {
  if (nalLengthSize < 1 || nalLengthSize > 4 || packetData.length <= nalLengthSize) {
    return packetData;
  }

  let offset = 0;
  let out: Uint8Array | null = null;

  while (offset + nalLengthSize <= packetData.length) {
    let nalLen = 0;
    for (let i = 0; i < nalLengthSize; i++) {
      nalLen = (nalLen << 8) | packetData[offset + i];
    }
    offset += nalLengthSize;
    if (nalLen <= 0 || offset + nalLen > packetData.length) {
      break;
    }

    const nalHeader = packetData[offset];
    if ((nalHeader & 0x1f) === 7) {
      const spsSlice = packetData.subarray(offset, offset + nalLen);
      const patchedSps = patchSpsNaluLevel(spsSlice, targetLevelIdc);
      if (patchedSps !== spsSlice) {
        if (!out) {
          out = new Uint8Array(packetData);
        }
        out.set(patchedSps, offset);
      }
    }

    offset += nalLen;
  }

  return out ?? packetData;
}
