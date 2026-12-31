import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioTrackSelector } from './components/AudioTrackSelector';
import { DropZone } from './components/DropZone';
import { MediaSummary } from './components/MediaSummary';
import { ProgressPanel } from './components/ProgressPanel';
import { SplitControls } from './components/SplitControls';
import { buildPartFileName, computeSplitEstimate } from './engine/splitPlanner';
import type {
  MediaInspectionResult,
  OutputMode,
  SplitOptions,
  SplitProgress,
  SplitResult,
  WorkerRequest,
  WorkerResponse,
} from './engine/types';

type FileSystemWindow = Window & {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
    startIn?: string;
  }) => Promise<FileSystemDirectoryHandle>;
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<FileSystemFileHandle>;
};

function hasDirectDiskWriteSupport(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as FileSystemWindow;
  return (
    typeof w.showDirectoryPicker === 'function' &&
    typeof w.showSaveFilePicker === 'function'
  );
}

function triggerBrowserDownload(fileName: string, buffer: ArrayBuffer): void {
  const blob = new Blob([buffer], { type: 'video/mp4' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Delay revoke slightly so browser finishes initiating download
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function App() {
  const workerRef = useRef<Worker | null>(null);
  const pendingFileRef = useRef<File | null>(null);
  const supportsDirectDiskWrite = useMemo(() => hasDirectDiskWriteSupport(), []);

  const [file, setFile] = useState<File | null>(null);
  const [media, setMedia] = useState<MediaInspectionResult | null>(null);
  const [options, setOptions] = useState<SplitOptions>({
    partCount: 2,
    selectedAudioTrackIds: [],
    tvFriendly: true,
  });

  const [isInspecting, setIsInspecting] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState<SplitProgress | null>(null);
  const [result, setResult] = useState<SplitResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const ensureWorker = useCallback(() => {
    if (workerRef.current) return workerRef.current;

    const worker = new Worker(
      new URL('./worker/splitter.worker.ts', import.meta.url),
      { type: 'module' },
    );

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      switch (msg.type) {
        case 'inspected': {
          setIsInspecting(false);
          setError(null);
          setStatusBanner(null);
          setResult(null);
          if (pendingFileRef.current) {
            setFile(pendingFileRef.current);
            pendingFileRef.current = null;
          }
          setMedia(msg.result);
          const allAudioIds = msg.result.audioTracks.map((t) => t.id);
          // Default to 2 parts if source exceeds FAT32, otherwise 1 part
          const initialEstimate = computeSplitEstimate(msg.result, {
            partCount: 1,
            selectedAudioTrackIds: allAudioIds,
            tvFriendly: true,
          });
          setOptions({
            partCount: Math.max(1, initialEstimate.recommendedPartsForFat32),
            selectedAudioTrackIds: allAudioIds,
            tvFriendly: true,
          });
          break;
        }
        case 'progress': {
          setProgress(msg.progress);
          break;
        }
        case 'download-part': {
          triggerBrowserDownload(msg.fileName, msg.buffer);
          break;
        }
        case 'completed': {
          setIsProcessing(false);
          setProgress(null);
          setResult(msg.result);
          setStatusBanner(null);
          break;
        }
        case 'cancelled': {
          setIsProcessing(false);
          setProgress(null);
          setStatusBanner('Splitting cancelled. Any partial output file was cleaned up.');
          break;
        }
        case 'error': {
          pendingFileRef.current = null;
          setIsInspecting(false);
          setIsProcessing(false);
          setProgress(null);
          setStatusBanner(null);
          setError(msg.message);
          break;
        }
      }
    };

    worker.onerror = (err) => {
      setIsInspecting(false);
      setIsProcessing(false);
      setProgress(null);
      setError(err.message || 'Background worker encountered an unexpected error.');
    };

    workerRef.current = worker;
    return worker;
  }, []);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  const handleFileSelected = useCallback(
    (selectedFile: File) => {
      pendingFileRef.current = selectedFile;
      setError(null);
      setIsInspecting(true);
      if (media) {
        setStatusBanner(`Inspecting ${selectedFile.name}…`);
      } else {
        setStatusBanner(null);
      }

      const worker = ensureWorker();
      const req: WorkerRequest = { type: 'inspect', file: selectedFile };
      worker.postMessage(req);
    },
    [ensureWorker, media],
  );

  const estimate = useMemo(() => {
    if (!media) return null;
    return computeSplitEstimate(media, options);
  }, [media, options]);

  const canStart = Boolean(
    file &&
      media &&
      !isProcessing &&
      (media.videoTrack !== null || options.selectedAudioTrackIds.length > 0),
  );

  const startJob = useCallback(
    async (preferredMode: 'direct' | 'download') => {
      if (!file || !media) return;
      setError(null);
      setStatusBanner(null);
      setResult(null);

      let outputMode: OutputMode = 'download';
      let directoryHandle: FileSystemDirectoryHandle | undefined;
      let fileHandle: FileSystemFileHandle | undefined;

      if (preferredMode === 'direct' && supportsDirectDiskWrite) {
        const w = window as FileSystemWindow;
        try {
          if (options.partCount === 1 && w.showSaveFilePicker) {
            const suggestedName = buildPartFileName(
              file.name,
              1,
              1,
              options.tvFriendly,
            );
            fileHandle = await w.showSaveFilePicker({
              suggestedName,
              types: [
                {
                  description: 'MP4 Video',
                  accept: { 'video/mp4': ['.mp4'] },
                },
              ],
            });
            outputMode = 'single-file';
          } else if (w.showDirectoryPicker) {
            directoryHandle = await w.showDirectoryPicker({ mode: 'readwrite' });
            outputMode = 'directory';
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            // User cancelled the OS picker dialog — stay cleanly in ready state
            return;
          }
          setError(
            err instanceof Error
              ? err.message
              : 'Could not open destination folder.',
          );
          return;
        }
      }

      setIsProcessing(true);
      setProgress({
        phase: 'preparing',
        currentPart: 0,
        totalParts: options.partCount,
        partProgress: 0,
        overallProgress: 0,
        bytesWritten: 0,
        speedBytesPerSec: 0,
        currentFileName: file.name,
        message: 'Starting lossless remuxer…',
      });

      const worker = ensureWorker();
      const req: WorkerRequest = {
        type: 'split',
        file,
        options,
        outputMode,
        directoryHandle,
        fileHandle,
      };
      worker.postMessage(req);
    },
    [ensureWorker, file, media, options, supportsDirectDiskWrite],
  );

  const handleCancel = useCallback(() => {
    workerRef.current?.postMessage({ type: 'cancel' } satisfies WorkerRequest);
  }, []);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header__brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="4" width="20" height="16" rx="2.5" />
              <line x1="12" y1="4" x2="12" y2="20" strokeDasharray="3 2" />
            </svg>
          </span>
          <div>
            <h1 className="app-title">v-splitter</h1>
            <p className="app-tagline">
              Lossless MP4/MOV splitter, audio track selector &amp; TV-friendly remuxer — 100% in your browser
            </p>
          </div>
        </div>
      </header>

      <main className="app-main">
        {error && (
          <div className="alert alert--error" role="alert">
            <strong>Error:</strong> {error}
          </div>
        )}

        {statusBanner && (
          <div className="alert alert--info" role="status" aria-live="polite">
            {statusBanner}
          </div>
        )}

        {!media ? (
          <>
            <aside className="privacy-banner" aria-label="Privacy guarantee">
              <span className="privacy-banner__icon" aria-hidden="true">
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </span>
              <div className="privacy-banner__body">
                <strong>100% Local Processing — Nothing Is Uploaded Anywhere</strong>
                <p>
                  Your video files never leave your computer. All track inspection,
                  splitting, and remuxing run directly in your browser using your own
                  machine&apos;s memory and disk.
                </p>
              </div>
            </aside>

            <DropZone
              onFileSelected={handleFileSelected}
              isInspecting={isInspecting}
              supportsDirectDiskWrite={supportsDirectDiskWrite}
            />

            <section className="info-section" aria-labelledby="how-it-works-heading">
              <h2 id="how-it-works-heading" className="info-section__title">
                Built for FAT32 USB Drives, Multi-Audio Movies &amp; Smart TVs
              </h2>
              <div className="info-grid">
                <article className="info-card">
                  <h3>Split Multi-GB Videos Losslessly</h3>
                  <p>
                    Divide large <code>.mp4</code>, <code>.m4v</code>, or <code>.mov</code>{' '}
                    files into 1–100 equal playable parts aligned to clean video keyframes,
                    with live approximate part sizes and FAT32 4 GB limit warnings.
                  </p>
                </article>
                <article className="info-card">
                  <h3>Keep Only the Audio Tracks You Need</h3>
                  <p>
                    Inspect every embedded audio track (language, title, codec, bitrate,
                    and estimated size) in seconds. Dropping unused dubs often shrinks a
                    movie enough to fit on FAT32 in a single file.
                  </p>
                </article>
                <article className="info-card">
                  <h3>Smart TV USB Playback Mode</h3>
                  <p>
                    TV-Friendly Mode places the MP4 <code>moov</code> header at the front
                    (<code>faststart</code>), strips extra chapter/data tracks, and
                    losslessly patches H.264 Level &gt; 4.1 down to 4.1 without re-encoding.
                  </p>
                </article>
              </div>
            </section>
          </>
        ) : (
          <div className="workspace-stack">
            <MediaSummary
              media={media}
              disabled={isProcessing}
              isInspecting={isInspecting}
              onFileSelected={handleFileSelected}
            />

            <ProgressPanel
              progress={progress}
              result={result}
              isProcessing={isProcessing}
              onCancel={handleCancel}
              onResetResult={() => setResult(null)}
            />

            <div className="workspace-grid">
              {estimate && (
                <SplitControls
                  media={media}
                  options={options}
                  estimate={estimate}
                  disabled={isProcessing || isInspecting}
                  canStart={canStart && !isInspecting}
                  supportsDirectDiskWrite={supportsDirectDiskWrite}
                  onChangeOptions={setOptions}
                  onStartDirect={() => void startJob('direct')}
                  onStartDownload={() => void startJob('download')}
                />
              )}

              <AudioTrackSelector
                tracks={media.audioTracks}
                selectedIds={options.selectedAudioTrackIds}
                disabled={isProcessing || isInspecting}
                hasVideo={media.videoTrack !== null}
                onChangeSelected={(ids) =>
                  setOptions((prev) => ({ ...prev, selectedAudioTrackIds: ids }))
                }
              />
            </div>
          </div>
        )}
      </main>

      <footer className="app-footer">
        <p>
          All video processing runs strictly on your machine using streaming MP4 remuxing.
          No files are uploaded anywhere.
        </p>
      </footer>
    </div>
  );
}
