import {
  FAT32_MAX_BYTES,
  type SplitProgress,
  type SplitResult,
} from '../engine/types';
import { formatBytes, formatDuration, formatSpeed } from '../utils/format';

interface ProgressPanelProps {
  progress: SplitProgress | null;
  result: SplitResult | null;
  isProcessing: boolean;
  onCancel: () => void;
  onResetResult: () => void;
}

export function ProgressPanel({
  progress,
  result,
  isProcessing,
  onCancel,
  onResetResult,
}: ProgressPanelProps) {
  if (!isProcessing && !result) return null;

  return (
    <section className="card progress-card" aria-label="Export progress">
      {isProcessing && progress && (
        <div className="progress-live">
          <div className="card__header">
            <div>
              <h2 className="card__title">
                {progress.phase === 'preparing'
                  ? 'Preparing split plan…'
                  : progress.phase === 'finalizing'
                    ? `Finalizing part ${progress.currentPart} of ${progress.totalParts}`
                    : `Processing part ${progress.currentPart} of ${progress.totalParts}`}
              </h2>
              <p className="card__subtitle" role="status" aria-live="polite">
                {progress.message || progress.currentFileName}
              </p>
            </div>
            <button type="button" className="btn btn--danger" onClick={onCancel}>
              Cancel
            </button>
          </div>

          <div className="progress-meter">
            <progress
              className="progress-bar"
              max={1}
              value={progress.phase === 'preparing' ? undefined : progress.overallProgress}
              aria-label="Overall split progress"
            />
            <div className="progress-stats">
              <span>{Math.round(progress.overallProgress * 100)}%</span>
              <span>Written: {formatBytes(progress.bytesWritten)}</span>
              <span>Speed: {formatSpeed(progress.speedBytesPerSec)}</span>
            </div>
          </div>
        </div>
      )}

      {!isProcessing && result && (
        <div className="result-summary">
          <div className="card__header">
            <div>
              <h2 className="card__title">
                Done — {result.actualPartCount} playable MP4{' '}
                {result.actualPartCount === 1 ? 'file' : 'files'} created
              </h2>
              <p className="card__subtitle" role="status" aria-live="polite">
                Total written: {formatBytes(result.totalBytesWritten)} in{' '}
                {(result.elapsedMs / 1000).toFixed(1)}s
              </p>
            </div>
            <button type="button" className="btn btn--ghost" onClick={onResetResult}>
              Dismiss
            </button>
          </div>

          {result.notice && (
            <p className="inline-notice inline-notice--info">{result.notice}</p>
          )}

          <ul className="result-list">
            {result.parts.map((part) => (
              <li key={part.partIndex} className="result-row">
                <span className="result-row__name">{part.fileName}</span>
                <span className="result-row__meta">
                  <span>{formatDuration(part.durationSec)}</span>
                  <span>{formatBytes(part.sizeBytes)}</span>
                  {part.sizeBytes <= FAT32_MAX_BYTES ? (
                    <span className="pill pill--ok">FAT32 OK</span>
                  ) : (
                    <span className="pill pill--warn">&gt; 4 GB</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
