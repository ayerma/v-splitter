import {
  BlobSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  type EncodedPacket,
  type Source,
  type Target,
} from 'mediabunny';
import {
  parseAvcC,
  patchAvcCLevel,
  patchAvccPacketSpsLevel,
} from './h264Level';
import { buildKeyframeBoundaries, clampPartCount } from './splitPlanner';
import {
  H264_TV_TARGET_LEVEL,
  type CompletedPartInfo,
  type PartBoundary,
  type SplitOptions,
  type SplitProgress,
  type SplitResult,
} from './types';

export interface PartOutputHandle {
  target: Target;
  supportsReserveFastStart: boolean;
  commit: (durationSec: number) => Promise<{ sizeBytes: number }>;
  abort: () => Promise<void>;
}

export type PartOutputFactory = (
  boundary: PartBoundary,
) => Promise<PartOutputHandle>;

export interface RemuxCallbacks {
  onProgress?: (progress: SplitProgress) => void;
  signal?: AbortSignal;
}

function toUint8Array(buf: AllowSharedBufferSource | undefined): Uint8Array | null {
  if (!buf) return null;
  if (buf instanceof Uint8Array) return buf;
  if (ArrayBuffer.isView(buf)) {
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(buf);
}

function patchAvcCodecString(codec: string, targetLevelIdc: number): string {
  // Replace level hex pair in avc1.PPCCLL / avc3.PPCCLL (e.g. avc1.64002a -> avc1.640029)
  return codec.replace(
    /^(avc[13]\.[0-9a-fA-F]{4})([0-9a-fA-F]{2})$/,
    (_match, prefix: string, levelHex: string) => {
      const current = Number.parseInt(levelHex, 16);
      if (Number.isNaN(current) || current <= targetLevelIdc) {
        return `${prefix}${levelHex}`;
      }
      const nextHex = targetLevelIdc.toString(16).padStart(2, '0');
      return `${prefix}${nextHex}`;
    },
  );
}

interface ActiveTrackPump {
  kind: 'video' | 'audio';
  iterator: AsyncGenerator<EncodedPacket, void, unknown>;
  nextPacket: EncodedPacket | null;
  firstSent: boolean;
  addPacket: (packet: EncodedPacket, isFirst: boolean) => Promise<void>;
  close: () => void;
}

/**
 * Losslessly split and/or remux an MP4/MOV source using streaming packet I/O.
 * Uses O(1) memory with interleaved packet pumping and optional TV-friendly mode
 * (faststart moov at front, strip extra data/chapter tracks, H.264 Level <= 4.1 patch).
 */
export async function remuxAndSplitSource(
  source: Source,
  sourceFileName: string,
  options: SplitOptions,
  createPartOutput: PartOutputFactory,
  callbacks: RemuxCallbacks = {},
): Promise<SplitResult> {
  const startedAt = performance.now();
  const { onProgress, signal } = callbacks;
  const requestedPartCount = clampPartCount(options.partCount);

  const checkAborted = () => {
    if (signal?.aborted) {
      throw new DOMException('Operation cancelled by user', 'AbortError');
    }
  };

  onProgress?.({
    phase: 'preparing',
    currentPart: 0,
    totalParts: requestedPartCount,
    partProgress: 0,
    overallProgress: 0,
    bytesWritten: 0,
    speedBytesPerSec: 0,
    currentFileName: sourceFileName,
    message: 'Analyzing keyframes and track layout…',
  });

  const input = new Input({
    source,
    formats: [MP4, QTFF],
  });

  try {
    checkAborted();

    const videoTrack = await input.getPrimaryVideoTrack();
    const allAudioTracks = await input.getAudioTracks();
    const selectedIdSet = new Set(options.selectedAudioTrackIds);
    const selectedAudioTracks = allAudioTracks.filter((t) => selectedIdSet.has(t.id));

    if (!videoTrack && selectedAudioTracks.length === 0) {
      throw new Error(
        'No video track found and no audio tracks selected. Select at least one audio track.',
      );
    }

    const metaDuration = await input.getDurationFromMetadata();
    const durationSec =
      metaDuration && Number.isFinite(metaDuration) && metaDuration > 0
        ? metaDuration
        : await input.computeDuration();

    // Prepare video decoder config & H.264 Level <= 4.1 patching state
    const videoSink = videoTrack ? new EncodedPacketSink(videoTrack) : null;
    const videoCodec = videoTrack ? await videoTrack.getCodec() : null;
    const rawVideoConfig = videoTrack ? await videoTrack.getDecoderConfig() : null;
    const videoTransform = videoTrack ? await videoTrack.getTransformationMatrix() : undefined;
    const videoLanguage = videoTrack ? await videoTrack.getLanguageCode() : undefined;
    const videoName = videoTrack ? await videoTrack.getName() : undefined;
    const videoStats = videoTrack
      ? await videoTrack.computePacketStats(128).catch(() => null)
      : null;

    let patchedVideoConfig: VideoDecoderConfig | null = rawVideoConfig
      ? { ...rawVideoConfig }
      : null;
    let h264NalLengthSize = 0;
    let shouldPatchH264Packets = false;

    if (
      options.tvFriendly &&
      videoCodec === 'avc' &&
      rawVideoConfig?.description
    ) {
      const avcC = toUint8Array(rawVideoConfig.description);
      if (avcC) {
        const parsed = parseAvcC(avcC);
        if (parsed && parsed.levelIdc > H264_TV_TARGET_LEVEL) {
          const { data: patchedAvcC, patched } = patchAvcCLevel(
            avcC,
            H264_TV_TARGET_LEVEL,
          );
          if (patched && patchedVideoConfig) {
            patchedVideoConfig.description = patchedAvcC;
            patchedVideoConfig.codec = patchAvcCodecString(
              patchedVideoConfig.codec,
              H264_TV_TARGET_LEVEL,
            );
            h264NalLengthSize = parsed.nalLengthSize;
            shouldPatchH264Packets = true;
          }
        }
      }
    }

    // Prepare audio track metadata & sinks
    const audioContexts = await Promise.all(
      selectedAudioTracks.map(async (track) => {
        const [codec, decoderConfig, language, name, disposition, sampleRate, stats] =
          await Promise.all([
            track.getCodec(),
            track.getDecoderConfig(),
            track.getLanguageCode(),
            track.getName(),
            track.getDisposition(),
            track.getSampleRate(),
            track.computePacketStats(64).catch(() => null),
          ]);
        return {
          track,
          sink: new EncodedPacketSink(track),
          codec,
          decoderConfig,
          language,
          name,
          disposition,
          sampleRate,
          packetRate:
            stats && Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 0
              ? stats.averagePacketRate
              : Math.max(50, sampleRate / 512),
        };
      }),
    );

    // Resolve keyframe-aligned cut points using metadataOnly (zero media reads!)
    const keyframeMap = new Map<number, EncodedPacket>();
    const targetToKeyframeTime = new Map<number, number | null>();

    if (requestedPartCount > 1 && videoSink) {
      for (let i = 1; i < requestedPartCount; i++) {
        checkAborted();
        const targetSec = (durationSec * i) / requestedPartCount;
        // Find the keyframe at or immediately before targetSec, AND the next keyframe after it,
        // and pick whichever is closer to targetSec (as long as it's strictly inside (0, durationSec)).
        const prevKf = await videoSink.getKeyPacket(targetSec, { metadataOnly: true });
        const nextKf = prevKf
          ? await videoSink.getNextKeyPacket(prevKf, { metadataOnly: true })
          : await videoSink.getFirstKeyPacket({ metadataOnly: true });

        let chosen: EncodedPacket | null = null;
        if (prevKf && nextKf) {
          const dPrev = Math.abs(targetSec - prevKf.timestamp);
          const dNext = Math.abs(nextKf.timestamp - targetSec);
          chosen = prevKf.timestamp <= 0.05 ? nextKf : dNext < dPrev ? nextKf : prevKf;
        } else {
          chosen = nextKf ?? prevKf;
        }

        if (chosen) {
          targetToKeyframeTime.set(targetSec, chosen.timestamp);
          keyframeMap.set(chosen.timestamp, chosen);
        } else {
          targetToKeyframeTime.set(targetSec, null);
        }
      }
    }

    const boundaries = buildKeyframeBoundaries(
      sourceFileName,
      durationSec,
      requestedPartCount,
      (targetSec) => {
        if (!videoSink) return targetSec;
        return targetToKeyframeTime.get(targetSec) ?? null;
      },
      options.tvFriendly,
    );

    const completedParts: CompletedPartInfo[] = [];
    let totalBytesWritten = 0;

    const estimatedVideoFps =
      videoStats && Number.isFinite(videoStats.averagePacketRate) && videoStats.averagePacketRate > 0
        ? videoStats.averagePacketRate
        : 60;

    for (let idx = 0; idx < boundaries.length; idx++) {
      checkAborted();
      const boundary = boundaries[idx];
      const isLastPart = idx === boundaries.length - 1;
      const partDuration = Math.max(0.1, boundary.endSec - boundary.startSec);

      const partHandle = await createPartOutput(boundary);
      let partBytesWritten = 0;

      const fastStart = options.tvFriendly
        ? partHandle.supportsReserveFastStart
          ? 'reserve'
          : 'in-memory'
        : false;

      const output = new Output({
        format: new Mp4OutputFormat({ fastStart }),
        target: partHandle.target,
      });

      partHandle.target.on('write', ({ start, end }) => {
        const delta = Math.max(0, end - start);
        partBytesWritten += delta;
        totalBytesWritten += delta;
      });

      const needsMaxPacketCount = fastStart === 'reserve';

      // Locate exact start/end packets for video & audio for this part
      let videoStartPacket: EncodedPacket | null = null;
      let videoEndPacket: EncodedPacket | null = null;

      if (videoSink) {
        videoStartPacket =
          idx === 0
            ? await videoSink.getFirstKeyPacket()
            : await videoSink.getKeyPacket(boundary.startSec + 0.0001);

        videoEndPacket = isLastPart
          ? null
          : keyframeMap.get(boundary.endSec) ??
            (await videoSink.getKeyPacket(boundary.endSec + 0.0001, { metadataOnly: true }));
      }

      // Use the actual first video keyframe timestamp (or boundary.startSec) as the part's t=0 origin
      const partOriginSec = videoStartPacket ? videoStartPacket.timestamp : boundary.startSec;

      let videoSource: EncodedVideoPacketSource | null = null;
      if (videoTrack && videoCodec && videoStartPacket) {
        videoSource = new EncodedVideoPacketSource(videoCodec);
        const seqEstimate =
          videoEndPacket &&
          videoStartPacket.sequenceNumber >= 0 &&
          videoEndPacket.sequenceNumber > videoStartPacket.sequenceNumber
            ? videoEndPacket.sequenceNumber - videoStartPacket.sequenceNumber + 16
            : 0;
        const rateEstimate = Math.ceil(partDuration * estimatedVideoFps * 1.45) + 512;
        const maxVideoPackets = Math.max(seqEstimate, rateEstimate);

        output.addVideoTrack(videoSource, {
          languageCode: videoLanguage,
          name: videoName ?? undefined,
          transformationMatrix: videoTransform,
          decoderConfig: patchedVideoConfig ?? undefined,
          maximumPacketCount: needsMaxPacketCount ? maxVideoPackets : undefined,
        });
      }

      const audioPumpsSetup: Array<{
        ctx: (typeof audioContexts)[number];
        source: EncodedAudioPacketSource;
        startPacket: EncodedPacket | null;
        endPacket: EncodedPacket | null;
      }> = [];

      for (let aIdx = 0; aIdx < audioContexts.length; aIdx++) {
        const ctx = audioContexts[aIdx];
        if (!ctx.codec) continue;

        let aStart: EncodedPacket | null;
        if (idx === 0) {
          aStart = await ctx.sink.getFirstPacket();
        } else {
          aStart = await ctx.sink.getPacket(partOriginSec);
          // Ensure we start at or right after partOriginSec to avoid overlapping audio across parts
          if (aStart && aStart.timestamp + aStart.duration <= partOriginSec + 0.0005) {
            aStart = await ctx.sink.getNextPacket(aStart);
          }
        }

        let aEnd: EncodedPacket | null = null;
        if (!isLastPart) {
          const endTime = videoEndPacket ? videoEndPacket.timestamp : boundary.endSec;
          aEnd = await ctx.sink.getPacket(endTime, { metadataOnly: true });
          if (aEnd && aEnd.timestamp + aEnd.duration <= endTime + 0.0005) {
            aEnd = await ctx.sink.getNextPacket(aEnd, { metadataOnly: true });
          }
        }

        const audioSource = new EncodedAudioPacketSource(ctx.codec);
        const seqEstimate =
          aStart &&
          aEnd &&
          aStart.sequenceNumber >= 0 &&
          aEnd.sequenceNumber > aStart.sequenceNumber
            ? aEnd.sequenceNumber - aStart.sequenceNumber + 32
            : 0;
        const rateEstimate = Math.ceil(partDuration * ctx.packetRate * 1.45) + 1024;
        const maxAudioPackets = Math.max(seqEstimate, rateEstimate);

        output.addAudioTrack(audioSource, {
          languageCode: ctx.language,
          name: ctx.name ?? undefined,
          disposition: {
            ...ctx.disposition,
            default: aIdx === 0 ? true : ctx.disposition.default,
          },
          decoderConfig: ctx.decoderConfig ?? undefined,
          maximumPacketCount: needsMaxPacketCount ? maxAudioPackets : undefined,
        });

        audioPumpsSetup.push({
          ctx,
          source: audioSource,
          startPacket: aStart,
          endPacket: aEnd,
        });
      }

      try {
        await output.start();

        // Build timestamp-interleaved packet pumps (O(1) memory!)
        const pumps: ActiveTrackPump[] = [];

        if (videoSink && videoSource && videoStartPacket) {
          const vIter = videoSink.packets(
            videoStartPacket,
            videoEndPacket ?? undefined,
          );
          const firstRes = await vIter.next();
          const vSource = videoSource;
          pumps.push({
            kind: 'video',
            iterator: vIter,
            nextPacket: firstRes.done ? null : firstRes.value,
            firstSent: false,
            addPacket: async (packet, isFirst) => {
              const shiftedTs = Math.max(0, packet.timestamp - partOriginSec);
              const data = shouldPatchH264Packets
                ? patchAvccPacketSpsLevel(
                    packet.data,
                    h264NalLengthSize,
                    H264_TV_TARGET_LEVEL,
                  )
                : packet.data;
              const cloned = packet.clone({ timestamp: shiftedTs, data });
              if (isFirst && patchedVideoConfig) {
                await vSource.add(cloned, { decoderConfig: patchedVideoConfig });
              } else {
                await vSource.add(cloned);
              }
            },
            close: () => vSource.close(),
          });
        }

        for (const setup of audioPumpsSetup) {
          if (!setup.startPacket) {
            setup.source.close();
            continue;
          }
          const aIter = setup.ctx.sink.packets(
            setup.startPacket,
            setup.endPacket ?? undefined,
          );
          const firstRes = await aIter.next();
          pumps.push({
            kind: 'audio',
            iterator: aIter,
            nextPacket: firstRes.done ? null : firstRes.value,
            firstSent: false,
            addPacket: async (packet, isFirst) => {
              const shiftedTs = Math.max(0, packet.timestamp - partOriginSec);
              const cloned = packet.clone({ timestamp: shiftedTs });
              if (isFirst && setup.ctx.decoderConfig) {
                await setup.source.add(cloned, {
                  decoderConfig: setup.ctx.decoderConfig,
                });
              } else {
                await setup.source.add(cloned);
              }
            },
            close: () => setup.source.close(),
          });
        }

        let lastProgressEmit = 0;
        let maxTimestampInPart = 0;

        while (true) {
          checkAborted();

          // Pick the pump with the earliest packet timestamp for clean interleaving
          let bestPump: ActiveTrackPump | null = null;
          for (const pump of pumps) {
            if (!pump.nextPacket) continue;
            if (!bestPump || pump.nextPacket.timestamp < bestPump.nextPacket!.timestamp) {
              bestPump = pump;
            }
          }

          if (!bestPump || !bestPump.nextPacket) break;

          const pkt = bestPump.nextPacket;
          const isFirst = !bestPump.firstSent;
          bestPump.firstSent = true;

          await bestPump.addPacket(pkt, isFirst);

          const relEnd = Math.max(0, pkt.timestamp + pkt.duration - partOriginSec);
          if (relEnd > maxTimestampInPart) {
            maxTimestampInPart = relEnd;
          }

          const nextRes = await bestPump.iterator.next();
          bestPump.nextPacket = nextRes.done ? null : nextRes.value;

          const now = performance.now();
          if (now - lastProgressEmit >= 120) {
            lastProgressEmit = now;
            const partProg = Math.min(0.99, maxTimestampInPart / partDuration);
            const overallProg = Math.min(
              0.99,
              (idx + partProg) / boundaries.length,
            );
            const elapsedSec = Math.max(0.001, (now - startedAt) / 1000);
            onProgress?.({
              phase: 'processing',
              currentPart: boundary.partIndex,
              totalParts: boundaries.length,
              partProgress: partProg,
              overallProgress: overallProg,
              bytesWritten: totalBytesWritten,
              speedBytesPerSec: totalBytesWritten / elapsedSec,
              currentFileName: boundary.fileName,
            });
          }
        }

        for (const pump of pumps) {
          pump.close();
        }

        onProgress?.({
          phase: 'finalizing',
          currentPart: boundary.partIndex,
          totalParts: boundaries.length,
          partProgress: 0.99,
          overallProgress: Math.min(0.99, (idx + 0.99) / boundaries.length),
          bytesWritten: totalBytesWritten,
          speedBytesPerSec:
            totalBytesWritten / Math.max(0.001, (performance.now() - startedAt) / 1000),
          currentFileName: boundary.fileName,
          message: options.tvFriendly
            ? `Writing faststart header for ${boundary.fileName}…`
            : `Finalizing ${boundary.fileName}…`,
        });

        await output.finalize();
        const actualDuration =
          maxTimestampInPart > 0 ? maxTimestampInPart : partDuration;
        const { sizeBytes } = await partHandle.commit(actualDuration);

        completedParts.push({
          partIndex: boundary.partIndex,
          fileName: boundary.fileName,
          sizeBytes: sizeBytes || partBytesWritten,
          durationSec: actualDuration,
        });
      } catch (err) {
        try {
          if (output.state === 'started' || output.state === 'finalizing') {
            await output.cancel();
          }
        } catch {
          // Ignore secondary cancel error
        }
        await partHandle.abort();
        throw err;
      }
    }

    const elapsedMs = Math.round(performance.now() - startedAt);
    const finalBytes = completedParts.reduce((s, p) => s + p.sizeBytes, 0);

    onProgress?.({
      phase: 'done',
      currentPart: boundaries.length,
      totalParts: boundaries.length,
      partProgress: 1,
      overallProgress: 1,
      bytesWritten: finalBytes,
      speedBytesPerSec: finalBytes / Math.max(0.001, elapsedMs / 1000),
      currentFileName: completedParts[completedParts.length - 1]?.fileName ?? '',
    });

    const notice =
      boundaries.length < requestedPartCount
        ? `Source video contained ${boundaries.length} unique keyframe segments, so it was cleanly split into ${boundaries.length} playable part${boundaries.length === 1 ? '' : 's'} instead of ${requestedPartCount}.`
        : undefined;

    return {
      parts: completedParts,
      totalBytesWritten: finalBytes,
      elapsedMs,
      actualPartCount: boundaries.length,
      requestedPartCount,
      notice,
    };
  } finally {
    input.dispose();
  }
}

/**
 * Convenience wrapper for browser `File` inputs.
 */
export async function remuxAndSplitFile(
  file: File,
  options: SplitOptions,
  createPartOutput: PartOutputFactory,
  callbacks: RemuxCallbacks = {},
): Promise<SplitResult> {
  const source = new BlobSource(file);
  return remuxAndSplitSource(source, file.name, options, createPartOutput, callbacks);
}
