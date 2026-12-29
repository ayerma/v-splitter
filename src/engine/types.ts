export const MAX_PARTS = 100;
export const MIN_PARTS = 1;
export const FAT32_MAX_BYTES = 4_294_967_295; // 2^32 - 1 (~4.00 GiB)
export const H264_TV_TARGET_LEVEL = 41; // Level 4.1

export interface VideoTrackInfo {
  id: number;
  codec: string | null;
  codecString: string | null;
  width: number;
  height: number;
  fps: number | null;
  bitrate: number | null;
  estimatedBytes: number;
  packetCount: number | null;
  h264ProfileIdc: number | null;
  h264LevelIdc: number | null;
  language: string;
  name: string | null;
}

export interface AudioTrackInfo {
  id: number;
  index: number; // 1-based user-facing index
  codec: string | null;
  codecString: string | null;
  channels: number;
  sampleRate: number;
  bitrate: number | null;
  estimatedBytes: number;
  packetCount: number | null;
  language: string;
  name: string | null;
  isDefault: boolean;
}

export interface MediaInspectionResult {
  fileName: string;
  fileSize: number;
  durationSec: number;
  containerFormat: string;
  videoTrack: VideoTrackInfo | null;
  audioTracks: AudioTrackInfo[];
  extraTrackCount: number; // chapters, subtitles, data tracks stripped in TV mode
}

export interface SplitOptions {
  partCount: number; // Clamped to [1, 100]
  selectedAudioTrackIds: number[];
  tvFriendly: boolean;
}

export interface PartSizeEstimate {
  partCount: number;
  totalEstimatedBytes: number;
  approxBytesPerPart: number;
  approxDurationPerPartSec: number;
  exceedsFat32: boolean;
  recommendedPartsForFat32: number;
  willPatchH264Level: boolean;
}

export interface PartBoundary {
  partIndex: number; // 1-based
  totalParts: number;
  startSec: number;
  endSec: number;
  fileName: string;
}

export interface SplitProgress {
  phase: 'preparing' | 'processing' | 'finalizing' | 'done' | 'cancelled';
  currentPart: number;
  totalParts: number;
  partProgress: number; // 0..1
  overallProgress: number; // 0..1
  bytesWritten: number;
  speedBytesPerSec: number;
  currentFileName: string;
  message?: string;
}

export interface CompletedPartInfo {
  partIndex: number;
  fileName: string;
  sizeBytes: number;
  durationSec: number;
}

export interface SplitResult {
  parts: CompletedPartInfo[];
  totalBytesWritten: number;
  elapsedMs: number;
  actualPartCount: number;
  requestedPartCount: number;
  notice?: string;
}

export type OutputMode = 'directory' | 'single-file' | 'download';

export type WorkerRequest =
  | { type: 'inspect'; file: File }
  | {
      type: 'split';
      file: File;
      options: SplitOptions;
      outputMode: OutputMode;
      directoryHandle?: FileSystemDirectoryHandle;
      fileHandle?: FileSystemFileHandle;
    }
  | { type: 'cancel' };

export type WorkerResponse =
  | { type: 'inspected'; result: MediaInspectionResult }
  | { type: 'progress'; progress: SplitProgress }
  | { type: 'download-part'; partIndex: number; fileName: string; buffer: ArrayBuffer; durationSec: number }
  | { type: 'completed'; result: SplitResult }
  | { type: 'cancelled' }
  | { type: 'error'; message: string };
