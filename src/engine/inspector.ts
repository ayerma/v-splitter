import {
  BlobSource,
  Input,
  MP4,
  QTFF,
  type InputAudioTrack,
  type InputVideoTrack,
  type Source,
} from 'mediabunny';
import { parseAvcC } from './h264Level';
import type {
  AudioTrackInfo,
  MediaInspectionResult,
  VideoTrackInfo,
} from './types';

function toUint8Array(buf: AllowSharedBufferSource | undefined): Uint8Array | null {
  if (!buf) return null;
  if (buf instanceof Uint8Array) return buf;
  if (ArrayBuffer.isView(buf)) {
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(buf);
}

/**
 * Inspect an MP4 / M4V / MOV source via streaming metadata reads (no full-file RAM load).
 */
export async function inspectMediaSource(
  source: Source,
  fileName: string,
  fileSize: number,
): Promise<MediaInspectionResult> {
  const input = new Input({
    source,
    formats: [MP4, QTFF],
  });

  try {
    const format = await input.getFormat();
    const allTracks = await input.getTracks();
    const videoTracks = await input.getVideoTracks();
    const audioTracks = await input.getAudioTracks();

    const metaDuration = await input.getDurationFromMetadata();
    let durationSec = metaDuration ?? 0;
    if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) {
      durationSec = await input.computeDuration();
    }

    const primaryVideo = await input.getPrimaryVideoTrack();
    const videoInfo = primaryVideo
      ? await buildVideoTrackInfo(primaryVideo, durationSec)
      : null;

    const audioInfos: AudioTrackInfo[] = [];
    for (let i = 0; i < audioTracks.length; i++) {
      audioInfos.push(await buildAudioTrackInfo(audioTracks[i], i + 1, durationSec));
    }

    // If track bitrates were missing in metadata, estimate from total fileSize proportionally.
    normalizeEstimatedBytes(videoInfo, audioInfos, fileSize);

    const extraTrackCount = Math.max(
      0,
      allTracks.length - (primaryVideo ? 1 : 0) - audioTracks.length,
    );

    // Note: if there were secondary video tracks, they count in extraTrackCount too.
    void videoTracks;

    return {
      fileName,
      fileSize,
      durationSec,
      containerFormat: format.name,
      videoTrack: videoInfo,
      audioTracks: audioInfos,
      extraTrackCount,
    };
  } finally {
    input.dispose();
  }
}

/**
 * Convenience wrapper for browser `File` / `Blob` objects.
 */
export async function inspectMediaFile(file: File): Promise<MediaInspectionResult> {
  const source = new BlobSource(file);
  return inspectMediaSource(source, file.name, file.size);
}

async function buildVideoTrackInfo(
  track: InputVideoTrack,
  durationSec: number,
): Promise<VideoTrackInfo> {
  const [
    codec,
    codecString,
    width,
    height,
    language,
    name,
    avgBitrate,
    peakBitrate,
    decoderConfig,
    stats,
  ] = await Promise.all([
    track.getCodec(),
    track.getCodecParameterString(),
    track.getDisplayWidth(),
    track.getDisplayHeight(),
    track.getLanguageCode(),
    track.getName(),
    track.getAverageBitrate(),
    track.getBitrate(),
    track.getDecoderConfig(),
    track.computePacketStats(128).catch(() => null),
  ]);

  const bitrate =
    avgBitrate ??
    (stats && Number.isFinite(stats.averageBitrate) && stats.averageBitrate > 0
      ? Math.round(stats.averageBitrate)
      : peakBitrate);

  const fps =
    stats && Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 0
      ? Number(stats.averagePacketRate.toFixed(2))
      : null;

  let h264ProfileIdc: number | null = null;
  let h264LevelIdc: number | null = null;
  if (codec === 'avc' && decoderConfig?.description) {
    const avcC = toUint8Array(decoderConfig.description);
    if (avcC) {
      const parsed = parseAvcC(avcC);
      if (parsed) {
        h264ProfileIdc = parsed.profileIdc;
        h264LevelIdc = parsed.levelIdc;
      }
    }
  }

  const estimatedBytes =
    bitrate && durationSec > 0 ? Math.round((bitrate / 8) * durationSec) : 0;

  return {
    id: track.id,
    codec,
    codecString,
    width,
    height,
    fps,
    bitrate: bitrate ?? null,
    estimatedBytes,
    packetCount: fps && durationSec > 0 ? Math.ceil(fps * durationSec) : null,
    h264ProfileIdc,
    h264LevelIdc,
    language,
    name,
  };
}

async function buildAudioTrackInfo(
  track: InputAudioTrack,
  index: number,
  durationSec: number,
): Promise<AudioTrackInfo> {
  const [
    codec,
    codecString,
    channels,
    sampleRate,
    language,
    name,
    disposition,
    avgBitrate,
    peakBitrate,
  ] = await Promise.all([
    track.getCodec(),
    track.getCodecParameterString(),
    track.getNumberOfChannels(),
    track.getSampleRate(),
    track.getLanguageCode(),
    track.getName(),
    track.getDisposition(),
    track.getAverageBitrate(),
    track.getBitrate(),
  ]);

  let bitrate = avgBitrate ?? peakBitrate;
  if (!bitrate) {
    const stats = await track.computePacketStats(64).catch(() => null);
    if (stats && Number.isFinite(stats.averageBitrate) && stats.averageBitrate > 0) {
      bitrate = Math.round(stats.averageBitrate);
    }
  }

  const estimatedBytes =
    bitrate && durationSec > 0 ? Math.round((bitrate / 8) * durationSec) : 0;

  return {
    id: track.id,
    index,
    codec,
    codecString,
    channels,
    sampleRate,
    bitrate: bitrate ?? null,
    estimatedBytes,
    packetCount: null,
    language,
    name,
    isDefault: Boolean(disposition.default),
  };
}

function normalizeEstimatedBytes(
  video: VideoTrackInfo | null,
  audios: AudioTrackInfo[],
  fileSize: number,
): void {
  if (fileSize <= 0) return;

  const totalEst =
    (video?.estimatedBytes ?? 0) +
    audios.reduce((sum, a) => sum + a.estimatedBytes, 0);

  if (totalEst <= 0) {
    // No bitrate info at all: rough split (75% video, 25% audio if both exist)
    if (video && audios.length > 0) {
      video.estimatedBytes = Math.round(fileSize * 0.75);
      const perAudio = Math.round((fileSize * 0.25) / audios.length);
      for (const a of audios) a.estimatedBytes = perAudio;
    } else if (video) {
      video.estimatedBytes = fileSize;
    } else if (audios.length > 0) {
      const perAudio = Math.round(fileSize / audios.length);
      for (const a of audios) a.estimatedBytes = perAudio;
    }
    return;
  }

  // Gently calibrate track byte estimates to match actual container media size (~99.4% of fileSize)
  // so the sum of all tracks aligns accurately with the real file size.
  const mediaBudget = fileSize * 0.994;
  const scale = mediaBudget / totalEst;
  if (scale > 0.5 && scale < 2.0) {
    if (video) {
      video.estimatedBytes = Math.round(video.estimatedBytes * scale);
    }
    for (const a of audios) {
      a.estimatedBytes = Math.round(a.estimatedBytes * scale);
    }
  }
}
