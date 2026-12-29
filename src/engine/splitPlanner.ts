import {
  FAT32_MAX_BYTES,
  H264_TV_TARGET_LEVEL,
  MAX_PARTS,
  MIN_PARTS,
  type MediaInspectionResult,
  type PartBoundary,
  type PartSizeEstimate,
  type SplitOptions,
} from './types';

const MUX_OVERHEAD_RATIO = 1.004; // ~0.4% MP4 container & moov overhead

/**
 * Clamp requested part count to the hard [1, 100] limits.
 */
export function clampPartCount(value: number): number {
  if (!Number.isFinite(value)) return MIN_PARTS;
  return Math.min(MAX_PARTS, Math.max(MIN_PARTS, Math.floor(value)));
}

/**
 * Estimate total output size, approximate size per part, and FAT32 safety
 * given the inspected file and the user's current track/part/TV selections.
 */
export function computeSplitEstimate(
  media: MediaInspectionResult,
  options: SplitOptions,
): PartSizeEstimate {
  const partCount = clampPartCount(options.partCount);
  const selectedSet = new Set(options.selectedAudioTrackIds);

  const videoBytes = media.videoTrack ? media.videoTrack.estimatedBytes : 0;
  let audioBytes = 0;
  for (const track of media.audioTracks) {
    if (selectedSet.has(track.id)) {
      audioBytes += track.estimatedBytes;
    }
  }

  // Fallback when track byte estimates are missing: scale proportionally by fileSize.
  let rawSelectedBytes = videoBytes + audioBytes;
  if (rawSelectedBytes <= 0 && media.fileSize > 0) {
    rawSelectedBytes = media.fileSize;
  }

  const totalEstimatedBytes = Math.round(rawSelectedBytes * MUX_OVERHEAD_RATIO);
  const approxBytesPerPart = Math.ceil(totalEstimatedBytes / partCount);
  const approxDurationPerPartSec =
    media.durationSec > 0 ? media.durationSec / partCount : 0;

  // Leave a small 2% safety buffer below FAT32 4 GiB limit for VBR variance across parts.
  const fat32SafePerPart = Math.floor(FAT32_MAX_BYTES * 0.96);
  const recommendedPartsForFat32 = clampPartCount(
    Math.max(1, Math.ceil(totalEstimatedBytes / fat32SafePerPart)),
  );

  const exceedsFat32 = approxBytesPerPart > FAT32_MAX_BYTES;
  const willPatchH264Level = Boolean(
    options.tvFriendly &&
      media.videoTrack &&
      media.videoTrack.h264LevelIdc !== null &&
      media.videoTrack.h264LevelIdc > H264_TV_TARGET_LEVEL,
  );

  return {
    partCount,
    totalEstimatedBytes,
    approxBytesPerPart,
    approxDurationPerPartSec,
    exceedsFat32,
    recommendedPartsForFat32,
    willPatchH264Level,
  };
}

/**
 * Strip file extension and build clean, sortable output names for 1..100 parts.
 */
export function buildPartFileName(
  sourceFileName: string,
  partIndex: number,
  totalParts: number,
  tvFriendly: boolean,
): string {
  const baseName = sourceFileName.replace(/\.[^.]+$/, '') || 'video';
  if (totalParts <= 1) {
    return `${baseName}${tvFriendly ? '_tv' : '_remux'}.mp4`;
  }
  const padWidth = totalParts >= 100 ? 3 : totalParts >= 10 ? 2 : 1;
  const padded = String(partIndex).padStart(padWidth, '0');
  return `${baseName}_part${padded}.mp4`;
}

/**
 * Given sorted keyframe timestamps (or uniform target points for audio-only files)
 * and total media duration, compute non-overlapping, gap-free split boundaries.
 *
 * Guarantees:
 * - Part 1 starts at 0.
 * - Each subsequent part starts at the keyframe nearest to the ideal equal cut point
 *   that is strictly greater than the previous cut point and strictly less than duration.
 * - Deduplicates identical keyframes so we never produce empty parts (even if a short
 *   clip has fewer keyframes than the requested part count).
 */
export function buildKeyframeBoundaries(
  sourceFileName: string,
  durationSec: number,
  requestedParts: number,
  resolveKeyframeAt: (targetSec: number) => number | null,
  tvFriendly: boolean,
): PartBoundary[] {
  const clampedParts = clampPartCount(requestedParts);
  const safeDuration = Math.max(0, durationSec);

  if (clampedParts === 1 || safeDuration <= 0) {
    return [
      {
        partIndex: 1,
        totalParts: 1,
        startSec: 0,
        endSec: safeDuration,
        fileName: buildPartFileName(sourceFileName, 1, 1, tvFriendly),
      },
    ];
  }

  const cutPoints: number[] = [0];
  const minGapSec = 0.05;

  for (let i = 1; i < clampedParts; i++) {
    const targetSec = (safeDuration * i) / clampedParts;
    const kf = resolveKeyframeAt(targetSec);
    if (kf === null) continue;

    const prev = cutPoints[cutPoints.length - 1];
    if (kf > prev + minGapSec && kf < safeDuration - minGapSec) {
      cutPoints.push(kf);
    }
  }

  cutPoints.push(safeDuration);

  const actualParts = cutPoints.length - 1;
  const boundaries: PartBoundary[] = [];
  for (let i = 0; i < actualParts; i++) {
    const partIndex = i + 1;
    boundaries.push({
      partIndex,
      totalParts: actualParts,
      startSec: cutPoints[i],
      endSec: cutPoints[i + 1],
      fileName: buildPartFileName(sourceFileName, partIndex, actualParts, tvFriendly),
    });
  }

  return boundaries;
}
