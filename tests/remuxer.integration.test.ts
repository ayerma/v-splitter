import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BlobSource, FilePathSource, FilePathTarget } from 'mediabunny';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inspectMediaSource } from '../src/engine/inspector';
import { createBufferDownloadOutputFactory } from '../src/engine/outputWriter';
import { remuxAndSplitSource, type PartOutputFactory } from '../src/engine/remuxer';

function findFfmpeg(): string | null {
  const candidates = [
    process.env.FFMPEG_PATH,
    'ffmpeg',
    path.join(
      process.env.LOCALAPPDATA ?? '',
      'Programs',
      'Python',
      'Python312',
      'Lib',
      'site-packages',
      'imageio_ffmpeg',
      'binaries',
      'ffmpeg-win-x86_64-v9.0.2.exe',
    ),
  ].filter(Boolean) as string[];

  for (const bin of candidates) {
    try {
      execFileSync(bin, ['-version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // try next
    }
  }
  return null;
}

function readTopLevelAtoms(filePath: string): Array<{ type: string; offset: number; size: number }> {
  const fd = fs.openSync(filePath, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    const atoms: Array<{ type: string; offset: number; size: number }> = [];
    const header = Buffer.alloc(16);
    let pos = 0;

    while (pos + 8 <= fileSize) {
      fs.readSync(fd, header, 0, 8, pos);
      let size = header.readUInt32BE(0);
      const type = header.subarray(4, 8).toString('latin1');
      if (size === 1) {
        fs.readSync(fd, header, 8, 8, pos + 8);
        size = Number(header.readBigUInt64BE(8));
      } else if (size === 0) {
        size = fileSize - pos;
      }
      atoms.push({ type, offset: pos, size });
      if (size <= 0) break;
      pos += size;
    }
    return atoms;
  } finally {
    fs.closeSync(fd);
  }
}

function probeWithFfmpeg(ffmpeg: string, filePath: string): {
  durationSec: number;
  streamCount: number;
  audioCount: number;
  levelIdc: number | null;
  decodeErrors: string;
} {
  let probeOut = '';
  try {
    execFileSync(ffmpeg, ['-hide_banner', '-i', filePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const e = err as { stderr?: string };
    probeOut = e.stderr ?? '';
  }

  const durMatch = probeOut.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const durationSec = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : 0;

  const streamMatches = probeOut.match(/^\s*Stream #0:/gm) ?? [];
  const audioMatches = probeOut.match(/^\s*Stream #0:\d+.*Audio:/gm) ?? [];

  let spsOut = '';
  try {
    const res = execFileSync(
      ffmpeg,
      [
        '-hide_banner',
        '-i',
        filePath,
        '-c:v',
        'copy',
        '-bsf:v',
        'trace_headers',
        '-frames:v',
        '1',
        '-an',
        '-f',
        'null',
        '-',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    spsOut = res;
  } catch (err) {
    const e = err as { stderr?: string };
    spsOut = e.stderr ?? '';
  }
  // trace_headers prints to stderr even on exit 0; capture via spawnSync or redirect
  if (!spsOut.includes('level_idc')) {
    try {
      execFileSync(
        ffmpeg,
        [
          '-hide_banner',
          '-i',
          filePath,
          '-c:v',
          'copy',
          '-bsf:v',
          'trace_headers',
          '-frames:v',
          '1',
          '-an',
          '-f',
          'null',
          'NUL',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (err) {
      const e = err as { stderr?: string };
      spsOut = e.stderr ?? '';
    }
  }

  // Decode entire short clip to verify zero corrupt frames
  let decodeErrors = '';
  try {
    execFileSync(
      ffmpeg,
      ['-hide_banner', '-v', 'error', '-i', filePath, '-f', 'null', '-'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err) {
    const e = err as { stderr?: string };
    decodeErrors = e.stderr ?? String(err);
  }

  return {
    durationSec,
    streamCount: streamMatches.length,
    audioCount: audioMatches.length,
    levelIdc: readAvcCLevelFromFile(filePath),
    decodeErrors: decodeErrors.trim(),
  };
}

/**
 * Locate the `avcC` box inside an MP4 file and read `level_idc` (byte 3 of avcC payload).
 */
function readAvcCLevelFromFile(filePath: string): number | null {
  const buf = fs.readFileSync(filePath);
  const idx = buf.indexOf(Buffer.from('avcC', 'latin1'));
  if (idx === -1 || idx + 8 > buf.length) return null;
  // Payload starts at idx + 4: [version=1, profile, compat, level]
  return buf[idx + 4 + 3];
}

const ffmpegBin = findFfmpeg();
const describeWithFfmpeg = ffmpegBin ? describe : describe.skip;

describeWithFfmpeg('remuxer + inspector real MP4 integration', () => {
  let tmpDir: string;
  let sampleMp4Path: string;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v-splitter-test-'));
    sampleMp4Path = path.join(tmpDir, 'sample_l42_4audio.mp4');

    // Generate a 12-second 320x180 H.264 High@L4.2 video (keyframes every 2s = 48 frames @ 24fps)
    // with 4 AAC audio tracks (rus, ukr, eng, deu) and distinct titles
    execFileSync(
      ffmpegBin!,
      [
        '-hide_banner',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=24:duration=12',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=12',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=550:sample_rate=48000:duration=12',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=660:sample_rate=48000:duration=12',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=770:sample_rate=48000:duration=12',
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-map',
        '2:a',
        '-map',
        '3:a',
        '-map',
        '4:a',
        '-c:v',
        'libx264',
        '-profile:v',
        'high',
        '-level:v',
        '4.2',
        '-g',
        '48',
        '-keyint_min',
        '48',
        '-sc_threshold',
        '0',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-metadata:s:a:0',
        'language=rus',
        '-metadata:s:a:0',
        'title=Russian Dub',
        '-metadata:s:a:1',
        'language=ukr',
        '-metadata:s:a:1',
        'title=Ukrainian Dub',
        '-metadata:s:a:2',
        'language=eng',
        '-metadata:s:a:2',
        'title=Original English',
        '-metadata:s:a:3',
        'language=deu',
        '-metadata:s:a:3',
        'title=German Dub',
        sampleMp4Path,
      ],
      { stdio: 'ignore' },
    );
  });

  afterAll(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function makeFileTargetFactory(outDir: string): {
    factory: PartOutputFactory;
    paths: string[];
  } {
    const paths: string[] = [];
    const factory: PartOutputFactory = async (boundary) => {
      const outPath = path.join(outDir, boundary.fileName);
      paths.push(outPath);
      const target = new FilePathTarget(outPath);
      return {
        target,
        supportsReserveFastStart: true,
        commit: async () => ({ sizeBytes: fs.statSync(outPath).size }),
        abort: async () => {
          if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
        },
      };
    };
    return { factory, paths };
  }

  it('inspects all 4 audio tracks, H.264 High@L4.2 level, and duration accurately', async () => {
    const stat = fs.statSync(sampleMp4Path);
    const info = await inspectMediaSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      stat.size,
    );

    expect(info.durationSec).toBeGreaterThan(11.5);
    expect(info.durationSec).toBeLessThan(12.5);
    expect(info.videoTrack).not.toBeNull();
    expect(info.videoTrack?.width).toBe(320);
    expect(info.videoTrack?.height).toBe(180);
    expect(info.videoTrack?.h264ProfileIdc).toBe(100);
    expect(info.videoTrack?.h264LevelIdc).toBe(42);
    expect(info.audioTracks).toHaveLength(4);
    expect(info.audioTracks.map((t) => t.language)).toEqual(['rus', 'ukr', 'eng', 'deu']);
  });

  it('remuxes 1 part with 1 selected audio track + TV-friendly mode (faststart + Level 4.1)', async () => {
    const stat = fs.statSync(sampleMp4Path);
    const info = await inspectMediaSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      stat.size,
    );

    const outDir = path.join(tmpDir, 'out-1part-tv');
    fs.mkdirSync(outDir, { recursive: true });
    const { factory, paths } = makeFileTargetFactory(outDir);

    const result = await remuxAndSplitSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      {
        partCount: 1,
        selectedAudioTrackIds: [info.audioTracks[0].id],
        tvFriendly: true,
      },
      factory,
    );

    expect(result.actualPartCount).toBe(1);
    expect(paths).toHaveLength(1);

    const atoms = readTopLevelAtoms(paths[0]);
    const moovIdx = atoms.findIndex((a) => a.type === 'moov');
    const mdatIdx = atoms.findIndex((a) => a.type === 'mdat');
    expect(moovIdx).toBeGreaterThan(-1);
    expect(mdatIdx).toBeGreaterThan(moovIdx); // moov BEFORE mdat (faststart!)

    const probe = probeWithFfmpeg(ffmpegBin!, paths[0]);
    expect(probe.decodeErrors).toBe('');
    expect(probe.streamCount).toBe(2); // 1 video + 1 audio
    expect(probe.audioCount).toBe(1);
    expect(probe.levelIdc).toBe(41); // Patched from 4.2 -> 4.1!
    expect(probe.durationSec).toBeGreaterThan(11.5);
  });

  it('splits into 2 equal playable parts with 2 audio tracks and TV-friendly mode', async () => {
    const stat = fs.statSync(sampleMp4Path);
    const info = await inspectMediaSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      stat.size,
    );

    const outDir = path.join(tmpDir, 'out-2parts-tv');
    fs.mkdirSync(outDir, { recursive: true });
    const { factory, paths } = makeFileTargetFactory(outDir);

    const result = await remuxAndSplitSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      {
        partCount: 2,
        selectedAudioTrackIds: [info.audioTracks[0].id, info.audioTracks[2].id],
        tvFriendly: true,
      },
      factory,
    );

    expect(result.actualPartCount).toBe(2);
    expect(paths).toHaveLength(2);

    let totalDuration = 0;
    for (const p of paths) {
      const atoms = readTopLevelAtoms(p);
      const moovIdx = atoms.findIndex((a) => a.type === 'moov');
      const mdatIdx = atoms.findIndex((a) => a.type === 'mdat');
      expect(moovIdx).toBeGreaterThan(-1);
      expect(mdatIdx).toBeGreaterThan(moovIdx);

      const probe = probeWithFfmpeg(ffmpegBin!, p);
      expect(probe.decodeErrors).toBe('');
      expect(probe.streamCount).toBe(3); // 1 video + 2 audio
      expect(probe.audioCount).toBe(2);
      expect(probe.levelIdc).toBe(41);
      expect(probe.durationSec).toBeGreaterThan(5.0);
      expect(probe.durationSec).toBeLessThan(7.0);
      totalDuration += probe.durationSec;
    }

    expect(totalDuration).toBeGreaterThan(11.5);
    expect(totalDuration).toBeLessThan(12.5);
  });

  it('preserves original H.264 Level 4.2 when TV-friendly mode is OFF', async () => {
    const stat = fs.statSync(sampleMp4Path);
    const info = await inspectMediaSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      stat.size,
    );

    const outDir = path.join(tmpDir, 'out-notv');
    fs.mkdirSync(outDir, { recursive: true });
    const { factory, paths } = makeFileTargetFactory(outDir);

    await remuxAndSplitSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      {
        partCount: 1,
        selectedAudioTrackIds: [info.audioTracks[0].id],
        tvFriendly: false,
      },
      factory,
    );

    const probe = probeWithFfmpeg(ffmpegBin!, paths[0]);
    expect(probe.decodeErrors).toBe('');
    expect(probe.levelIdc).toBe(42);
  });

  it('splits into 4 playable parts cleanly', async () => {
    const stat = fs.statSync(sampleMp4Path);
    const info = await inspectMediaSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      stat.size,
    );

    const outDir = path.join(tmpDir, 'out-4parts');
    fs.mkdirSync(outDir, { recursive: true });
    const { factory, paths } = makeFileTargetFactory(outDir);

    const result = await remuxAndSplitSource(
      new FilePathSource(sampleMp4Path),
      'sample_l42_4audio.mp4',
      {
        partCount: 4,
        selectedAudioTrackIds: [info.audioTracks[0].id],
        tvFriendly: true,
      },
      factory,
    );

    expect(result.actualPartCount).toBe(4);
    expect(paths).toHaveLength(4);
    for (const p of paths) {
      const probe = probeWithFfmpeg(ffmpegBin!, p);
      expect(probe.decodeErrors).toBe('');
      expect(probe.streamCount).toBe(2);
      expect(probe.durationSec).toBeGreaterThan(1.5);
    }
  });

  it('streams via browser BlobSource + BufferTarget download factory with faststart in-memory', async () => {
    const fileBlob = await fs.openAsBlob(sampleMp4Path, { type: 'video/mp4' });
    const info = await inspectMediaSource(
      new BlobSource(fileBlob),
      'sample_l42_4audio.mp4',
      fileBlob.size,
    );
    expect(info.audioTracks).toHaveLength(4);
    expect(info.videoTrack?.h264LevelIdc).toBe(42);

    const downloadedParts: Array<{ fileName: string; buffer: ArrayBuffer }> = [];
    const factory = createBufferDownloadOutputFactory((part) => {
      downloadedParts.push({ fileName: part.fileName, buffer: part.buffer });
    });

    const result = await remuxAndSplitSource(
      new BlobSource(fileBlob),
      'sample_l42_4audio.mp4',
      {
        partCount: 2,
        selectedAudioTrackIds: [info.audioTracks[0].id],
        tvFriendly: true,
      },
      factory,
    );

    expect(result.actualPartCount).toBe(2);
    expect(downloadedParts).toHaveLength(2);

    const outDir = path.join(tmpDir, 'out-blob-download');
    fs.mkdirSync(outDir, { recursive: true });

    for (const part of downloadedParts) {
      const p = path.join(outDir, part.fileName);
      fs.writeFileSync(p, Buffer.from(part.buffer));
      const atoms = readTopLevelAtoms(p);
      const moovIdx = atoms.findIndex((a) => a.type === 'moov');
      const mdatIdx = atoms.findIndex((a) => a.type === 'mdat');
      expect(moovIdx).toBeGreaterThan(-1);
      expect(mdatIdx).toBeGreaterThan(moovIdx);

      const probe = probeWithFfmpeg(ffmpegBin!, p);
      expect(probe.decodeErrors).toBe('');
      expect(probe.streamCount).toBe(2);
      expect(probe.levelIdc).toBe(41);
    }
  });
});
