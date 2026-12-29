import { useId } from 'react';
import { formatH264Level } from '../engine/h264Level';
import { clampPartCount } from '../engine/splitPlanner';
import {
  MAX_PARTS,
  MIN_PARTS,
  type MediaInspectionResult,
  type PartSizeEstimate,
  type SplitOptions,
} from '../engine/types';
import { formatBytes, formatDuration } from '../utils/format';

interface SplitControlsProps {
  media: MediaInspectionResult;
  options: SplitOptions;
  estimate: PartSizeEstimate;
  disabled: boolean;
  canStart: boolean;
  supportsDirectDiskWrite: boolean;
  onChangeOptions: (next: SplitOptions) => void;
  onStartDirect: () => void;
  onStartDownload: () => void;
}

const PRESET_COUNTS = [1, 2, 3, 4, 6, 10];

export function SplitControls({
  media,
  options,
  estimate,
  disabled,
  canStart,
  supportsDirectDiskWrite,
  onChangeOptions,
  onStartDirect,
  onStartDownload,
}: SplitControlsProps) {
  const partsInputId = useId();
  const partsSliderId = useId();
  const tvToggleId = useId();

  const setPartCount = (raw: number) => {
    onChangeOptions({
      ...options,
      partCount: clampPartCount(raw),
    });
  };

  const setTvFriendly = (tvFriendly: boolean) => {
    onChangeOptions({
      ...options,
      tvFriendly,
    });
  };

  const currentLevelStr =
    media.videoTrack?.h264LevelIdc !== null &&
    media.videoTrack?.h264LevelIdc !== undefined
      ? formatH264Level(media.videoTrack.h264LevelIdc)
      : null;

  return (
    <section className="card" aria-labelledby="split-settings-heading">
      <div className="card__header">
        <div>
          <h2 id="split-settings-heading" className="card__title">
            Split &amp; Output Settings
          </h2>
          <p className="card__subtitle">
            Split into 1–{MAX_PARTS} equal playable parts on clean video keyframes.
          </p>
        </div>
      </div>

      {/* Part Count Controls */}
      <div className="control-block">
        <div className="control-row">
          <label htmlFor={partsInputId} className="control-label">
            Number of equal parts
            <span className="control-hint">
              Min {MIN_PARTS} (single file) · Max {MAX_PARTS}
            </span>
          </label>

          <div className="stepper">
            <button
              type="button"
              className="btn btn--icon"
              aria-label="Decrease part count"
              disabled={disabled || options.partCount <= MIN_PARTS}
              onClick={() => setPartCount(options.partCount - 1)}
            >
              −
            </button>
            <input
              id={partsInputId}
              type="number"
              min={MIN_PARTS}
              max={MAX_PARTS}
              step={1}
              value={options.partCount}
              disabled={disabled}
              className="number-input"
              onChange={(e) => {
                const val = Number.parseInt(e.target.value, 10);
                if (!Number.isNaN(val)) setPartCount(val);
              }}
            />
            <button
              type="button"
              className="btn btn--icon"
              aria-label="Increase part count"
              disabled={disabled || options.partCount >= MAX_PARTS}
              onClick={() => setPartCount(options.partCount + 1)}
            >
              +
            </button>
          </div>
        </div>

        <input
          id={partsSliderId}
          type="range"
          min={MIN_PARTS}
          max={MAX_PARTS}
          step={1}
          value={options.partCount}
          disabled={disabled}
          aria-label="Number of equal parts slider"
          className="range-slider"
          onChange={(e) => setPartCount(Number(e.target.value))}
        />

        <div className="preset-row" role="group" aria-label="Part count presets">
          {PRESET_COUNTS.map((count) => (
            <button
              key={count}
              type="button"
              className={`btn btn--chip${options.partCount === count ? ' btn--chip-active' : ''}`}
              disabled={disabled}
              onClick={() => setPartCount(count)}
            >
              {count === 1 ? '1 (No split)' : `${count} parts`}
            </button>
          ))}
          {estimate.recommendedPartsForFat32 > 1 &&
            estimate.recommendedPartsForFat32 !== options.partCount && (
              <button
                type="button"
                className="btn btn--chip btn--chip-suggest"
                disabled={disabled}
                onClick={() => setPartCount(estimate.recommendedPartsForFat32)}
              >
                Fit FAT32 ({estimate.recommendedPartsForFat32} parts)
              </button>
            )}
        </div>
      </div>

      {/* Live Approximate Part Size Readout */}
      <div className="estimate-banner" aria-live="polite">
        <div className="estimate-banner__primary">
          <span className="estimate-banner__label">
            {estimate.partCount === 1
              ? 'Approx. output size (1 file)'
              : `Approx. size per part (${estimate.partCount} parts)`}
          </span>
          <strong className="estimate-banner__value">
            ≈ {formatBytes(estimate.approxBytesPerPart)}
            {estimate.partCount > 1 ? ' / part' : ''}
          </strong>
          <span className="estimate-banner__meta">
            ≈ {formatDuration(estimate.approxDurationPerPartSec)} per part · Total ≈{' '}
            {formatBytes(estimate.totalEstimatedBytes)}
          </span>
        </div>

        <div className="estimate-banner__status">
          {estimate.exceedsFat32 ? (
            <div className="fat32-callout fat32-callout--warn">
              <strong>Exceeds FAT32 4 GB limit</strong>
              <span>
                Split into at least {estimate.recommendedPartsForFat32} parts or
                uncheck unused audio tracks.
              </span>
            </div>
          ) : (
            <div className="fat32-callout fat32-callout--ok">
              <strong>FAT32 compatible</strong>
              <span>Each part fits comfortably under the 4 GB flash drive limit.</span>
            </div>
          )}
        </div>
      </div>

      {/* TV-Friendly Mode Switch */}
      <div className="tv-mode-box">
        <label htmlFor={tvToggleId} className="switch-row">
          <span className="switch-row__text">
            <strong className="switch-row__title">TV-Friendly Mode</strong>
            <span className="switch-row__desc">
              Places the MP4 <code>moov</code> header at the front (<code>faststart</code>),
              strips chapter/data tracks
              {media.extraTrackCount > 0 ? ` (${media.extraTrackCount} found)` : ''}, and
              ensures H.264 Level ≤ 4.1 for Smart TV USB playback.
            </span>
          </span>
          <input
            id={tvToggleId}
            type="checkbox"
            role="switch"
            className="switch-input"
            checked={options.tvFriendly}
            disabled={disabled}
            onChange={(e) => setTvFriendly(e.target.checked)}
          />
        </label>

        {options.tvFriendly && estimate.willPatchH264Level && currentLevelStr && (
          <p className="inline-notice inline-notice--info">
            Detected H.264 Level {currentLevelStr} — will losslessly patch SPS/avcC
            level flag to 4.1 without re-encoding.
          </p>
        )}
      </div>

      {/* Action Buttons */}
      <div className="actions-bar">
        {supportsDirectDiskWrite ? (
          <>
            <button
              type="button"
              className="btn btn--primary btn--large"
              disabled={disabled || !canStart}
              onClick={onStartDirect}
            >
              {options.partCount === 1
                ? 'Choose Output File & Start'
                : `Choose Destination Folder & Split (${options.partCount} parts)`}
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={disabled || !canStart}
              onClick={onStartDownload}
              title="Use browser downloads instead of picking a folder (best for smaller parts < 2 GB)"
            >
              Or download via browser
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn--primary btn--large"
            disabled={disabled || !canStart}
            onClick={onStartDownload}
          >
            {options.partCount === 1
              ? 'Remux & Download MP4'
              : `Split & Download ${options.partCount} Parts`}
          </button>
        )}
      </div>
    </section>
  );
}
