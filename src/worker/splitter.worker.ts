/// <reference lib="webworker" />

import { inspectMediaFile } from '../engine/inspector';
import {
  createBufferDownloadOutputFactory,
  createDirectoryOutputFactory,
  createSingleFileOutputFactory,
} from '../engine/outputWriter';
import { remuxAndSplitFile, type PartOutputFactory } from '../engine/remuxer';
import type { WorkerRequest, WorkerResponse } from '../engine/types';

declare const self: DedicatedWorkerGlobalScope;

let activeAbortController: AbortController | null = null;

function post(msg: WorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    self.postMessage(msg, transfer);
  } else {
    self.postMessage(msg);
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;

  if (req.type === 'cancel') {
    activeAbortController?.abort();
    return;
  }

  if (req.type === 'inspect') {
    try {
      const result = await inspectMediaFile(req.file);
      post({ type: 'inspected', result });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Could not read this file. Make sure it is a valid MP4, M4V, or MOV file.';
      post({ type: 'error', message });
    }
    return;
  }

  if (req.type === 'split') {
    activeAbortController?.abort();
    const controller = new AbortController();
    activeAbortController = controller;

    try {
      let factory: PartOutputFactory;

      if (req.outputMode === 'directory' && req.directoryHandle) {
        factory = createDirectoryOutputFactory(req.directoryHandle);
      } else if (req.outputMode === 'single-file' && req.fileHandle) {
        factory = createSingleFileOutputFactory(req.fileHandle);
      } else {
        factory = createBufferDownloadOutputFactory(
          ({ partIndex, fileName, buffer, durationSec }) => {
            post(
              {
                type: 'download-part',
                partIndex,
                fileName,
                buffer,
                durationSec,
              },
              [buffer],
            );
          },
        );
      }

      const result = await remuxAndSplitFile(req.file, req.options, factory, {
        signal: controller.signal,
        onProgress: (progress) => {
          post({ type: 'progress', progress });
        },
      });

      post({ type: 'completed', result });
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        post({ type: 'cancelled' });
      } else {
        const message =
          err instanceof Error
            ? err.message
            : 'Unexpected error while splitting video.';
        post({ type: 'error', message });
      }
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }
};
