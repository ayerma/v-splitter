import { describe, expect, it } from 'vitest';
import {
  buildKeyframeBoundaries,
  buildPartFileName,
  clampPartCount,
  computeSplitEstimate,
} from '../src/engine/splitPlanner';
import { FAT32_MAX_BYTES, MAX_PARTS, type MediaInspectionResult } from '../src/engine/types';

function makeMedia(overrides: Partial<MediaInspectionResult> = {}): MediaInspectionResult {
  return {
    fileName: '720.mp4',
    fileSize: 7_396_606_114,
    durationSec: 7201.5,
    containerFormat: 'MP4',
    videoTrack: {
      id: 1,
      codec: 'avc',
      codecString: 'avc1.64002a',
      width: 1280,
      height: 720,
      fps: 23.98,
      bitrate: 2_700_000,
      estimatedBytes: 2_430_000_000,
      packetCount: 172661,
      h264ProfileIdc: 100,
      h264LevelIdc: 42,
      language: 'eng',
      name: null,
    },
    audioTracks: [
      {
        id: 2,
        index: 1,
        codec: 'aac',
        codecString: 'mp4a.40.2',
        channels: 2,
        sampleRate: 48000,
        bitrate: 192_000,
        estimatedBytes: 172_800_000,
        packetCount: null,
        language: 'rus',
        name: 'Dub [CPIG / BD CEE]',
        isDefault: true,
      },
      {
        id: 3,
        index: 2,
        codec: 'aac',
        codecString: 'mp4a.40.2',
        channels: 2,
        sampleRate: 48000,
        bitrate: 192_000,
        estimatedBytes: 172_800_000,
        packetCount: null,
        language: 'eng',
        name: 'Original',
        isDefault: false,
      },
    ],
    extraTrackCount: 1,
    ...overrides,
  };
}

describe('splitPlanner', () => {
  it('enforces hard part count limit [1, 100]', () => {
    expect(clampPartCount(0)).toBe(1);
    expect(clampPartCount(-5)).toBe(1);
    expect(clampPartCount(1)).toBe(1);
    expect(clampPartCount(2.9)).toBe(2);
    expect(clampPartCount(100)).toBe(MAX_PARTS);
    expect(clampPartCount(101)).toBe(MAX_PARTS);
    expect(clampPartCount(9999)).toBe(MAX_PARTS);
    expect(clampPartCount(Number.NaN)).toBe(1);
  });

  it('estimates output size accurately when keeping 1 track vs multiple tracks and flags FAT32', () => {
    const media = makeMedia();
    const singleTrackEst = computeSplitEstimate(media, {
      partCount: 1,
      selectedAudioTrackIds: [2],
      tvFriendly: true,
    });

    // ~2.43 GB + 0.17 GB = ~2.61 GB -> fits FAT32 in 1 part!
    expect(singleTrackEst.exceedsFat32).toBe(false);
    expect(singleTrackEst.recommendedPartsForFat32).toBe(1);
    expect(singleTrackEst.willPatchH264Level).toBe(true);
    expect(singleTrackEst.approxBytesPerPart).toBeGreaterThan(2_500_000_000);
    expect(singleTrackEst.approxBytesPerPart).toBeLessThan(2_750_000_000);

    // Huge 9 GB single-part video should flag FAT32 and recommend 3 parts
    const hugeMedia = makeMedia({
      videoTrack: {
        ...makeMedia().videoTrack!,
        estimatedBytes: 9_000_000_000,
        h264LevelIdc: 41,
      },
    });
    const hugeEst = computeSplitEstimate(hugeMedia, {
      partCount: 1,
      selectedAudioTrackIds: [2],
      tvFriendly: true,
    });
    expect(hugeEst.exceedsFat32).toBe(true);
    expect(hugeEst.approxBytesPerPart).toBeGreaterThan(FAT32_MAX_BYTES);
    expect(hugeEst.recommendedPartsForFat32).toBe(3);
    expect(hugeEst.willPatchH264Level).toBe(false);
  });

  it('builds zero-padded sortable filenames for 1, 2, 12, and 100 parts', () => {
    expect(buildPartFileName('movie.mp4', 1, 1, true)).toBe('movie_tv.mp4');
    expect(buildPartFileName('movie.mp4', 1, 1, false)).toBe('movie_remux.mp4');
    expect(buildPartFileName('movie.mp4', 1, 2, true)).toBe('movie_part1.mp4');
    expect(buildPartFileName('movie.mp4', 2, 12, true)).toBe('movie_part02.mp4');
    expect(buildPartFileName('movie.mkv', 7, 100, true)).toBe('movie_part007.mp4');
  });

  it('aligns split boundaries to keyframes and deduplicates when keyframes < requested parts', () => {
    // Keyframes every 10 seconds in a 30s clip
    const kfs = [0, 10, 20];
    const nearestKf = (t: number) =>
      kfs.reduce((best, k) => (Math.abs(k - t) < Math.abs(best - t) ? k : best), kfs[0]);

    const twoParts = buildKeyframeBoundaries('clip.mp4', 30, 2, nearestKf, true);
    expect(twoParts).toHaveLength(2);
    expect(twoParts[0]).toMatchObject({ startSec: 0, endSec: 10, fileName: 'clip_part1.mp4' });
    expect(twoParts[1]).toMatchObject({ startSec: 10, endSec: 30, fileName: 'clip_part2.mp4' });

    // Request 10 parts on a video with only 3 keyframes -> collapses cleanly to 3 non-empty parts
    const clampedParts = buildKeyframeBoundaries('clip.mp4', 30, 10, nearestKf, true);
    expect(clampedParts).toHaveLength(3);
    expect(clampedParts.map((p) => [p.startSec, p.endSec])).toEqual([
      [0, 10],
      [10, 20],
      [20, 30],
    ]);
  });
});
