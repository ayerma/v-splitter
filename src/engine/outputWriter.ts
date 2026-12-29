import { BufferTarget, StreamTarget, type StreamTargetChunk } from 'mediabunny';
import type { PartOutputFactory } from './remuxer';

const STREAM_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB batches to reduce USB/disk syscalls

/**
 * Stream output parts directly into a user-selected directory (File System Access API).
 * True O(1) memory even for 20+ GB files, with full support for `fastStart: 'reserve'`.
 */
export function createDirectoryOutputFactory(
  dirHandle: FileSystemDirectoryHandle,
): PartOutputFactory {
  return async (boundary) => {
    const fileHandle = await dirHandle.getFileHandle(boundary.fileName, {
      create: true,
    });
    const writable = await fileHandle.createWritable();

    // Mediabunny's StreamTarget expects a WritableStream<StreamTargetChunk>.
    // FileSystemWritableFileStream natively accepts `{ type: 'write', position, data }`.
    const target = new StreamTarget(
      writable as unknown as WritableStream<StreamTargetChunk>,
      { chunked: true, chunkSize: STREAM_CHUNK_SIZE },
    );

    let maxEnd = 0;
    target.on('write', ({ end }) => {
      if (end > maxEnd) maxEnd = end;
    });

    let closed = false;

    return {
      target,
      supportsReserveFastStart: true,
      commit: async () => {
        if (!closed) {
          closed = true;
          // StreamTarget automatically closes its WritableStream when Output.finalize() completes,
          // so only verify file size via the handle.
        }
        try {
          const f = await fileHandle.getFile();
          return { sizeBytes: f.size };
        } catch {
          return { sizeBytes: maxEnd };
        }
      },
      abort: async () => {
        if (!closed) {
          closed = true;
          try {
            await writable.abort();
          } catch {
            // Stream may already be closed/errored
          }
        }
        try {
          await dirHandle.removeEntry(boundary.fileName);
        } catch {
          // Ignore cleanup errors
        }
      },
    };
  };
}

/**
 * Stream a single output file directly into a user-selected FileSystemFileHandle.
 */
export function createSingleFileOutputFactory(
  fileHandle: FileSystemFileHandle,
): PartOutputFactory {
  return async () => {
    const writable = await fileHandle.createWritable();
    const target = new StreamTarget(
      writable as unknown as WritableStream<StreamTargetChunk>,
      { chunked: true, chunkSize: STREAM_CHUNK_SIZE },
    );

    let maxEnd = 0;
    target.on('write', ({ end }) => {
      if (end > maxEnd) maxEnd = end;
    });

    let closed = false;

    return {
      target,
      supportsReserveFastStart: true,
      commit: async () => {
        closed = true;
        try {
          const f = await fileHandle.getFile();
          return { sizeBytes: f.size };
        } catch {
          return { sizeBytes: maxEnd };
        }
      },
      abort: async () => {
        if (!closed) {
          closed = true;
          try {
            await writable.abort();
          } catch {
            // Ignore
          }
        }
      },
    };
  };
}

/**
 * Fallback factory for browsers without File System Access API (Firefox / Safari):
 * builds each part one at a time in a BufferTarget (with `fastStart: 'in-memory'`)
 * and hands the ArrayBuffer off immediately via callback so previous parts are GC'd.
 */
export function createBufferDownloadOutputFactory(
  onPartReady: (part: {
    partIndex: number;
    fileName: string;
    buffer: ArrayBuffer;
    durationSec: number;
  }) => void | Promise<void>,
): PartOutputFactory {
  return async (boundary) => {
    const target = new BufferTarget();

    return {
      target,
      supportsReserveFastStart: false,
      commit: async (durationSec) => {
        const buffer = target.buffer;
        if (!buffer) {
          throw new Error(`No output bytes produced for ${boundary.fileName}`);
        }
        const sizeBytes = buffer.byteLength;
        await onPartReady({
          partIndex: boundary.partIndex,
          fileName: boundary.fileName,
          buffer,
          durationSec,
        });
        // Release reference promptly for GC before next part starts
        target.buffer = null;
        return { sizeBytes };
      },
      abort: async () => {
        target.buffer = null;
      },
    };
  };
}
