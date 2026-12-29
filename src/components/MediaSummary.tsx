import { useRef } from 'react';
import { formatH264Level, formatH264Profile } from '../engine/h264Level';
import { FAT32_MAX_BYTES, type MediaInspectionResult } from '../engine/types';
import { formatBitrate, formatBytes, formatDuration } from '../utils/format';

const ACCEPTED_EXTENSIONS = '.mp4,.m4v,.mov,.m4a,video/mp4,video/quicktime';

interface MediaSummaryProps {
  media: MediaInspectionResult;
  disabled: boolean;
  isInspecting: boolean;
  onFileSelected: (file: File) => void;
}

export function MediaSummary({
  media,
  disabled,
  isInspecting,
  onFileSelected,
}: MediaSummaryProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const v = media.videoTrack;
  const sourceExceedsFat32 = media.fileSize > FAT32_MAX_BYTES;

  const videoCodecLabel = v
    ? v.codec === 'avc' && v.h264ProfileIdc !== null && v.h264LevelIdc !== null
      ? `H.264 ${formatH264Profile(v.h264ProfileIdc)}@L${formatH264Level(v.h264LevelIdc)}`
      : (v.codec ?? 'Unknown').toUpperCase()
    : 'Audio only';

  return (
    <section className="card media-summary" aria-label="Source file details">
      <div className="card__header">
        <div className="media-summary__title-wrap">
          <h2 className="card__title" title={media.fileName}>
            {media.fileName}
          </h2>
          <div className="media-summary__pills">
            <span className="pill pill--neutral">{media.containerFormat}</span>
            {sourceExceedsFat32 ? (
              <span className="pill pill--warn">Source &gt; 4 GB (FAT32 limit)</span>
            ) : (
              <span className="pill pill--ok">Source fits FAT32</span>
            )}
            {media.extraTrackCount > 0 && (
              <span className="pill pill--neutral">
                +{media.extraTrackCount} extra data/subtitle track
                {media.extraTrackCount === 1 ? '' : 's'}
              </span>
            )}
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_EXTENSIONS}
          className="sr-only"
          disabled={disabled || isInspecting}
          onChange={(e) => {
            const selected = e.target.files?.[0];
            e.target.value = '';
            if (selected) {
              onFileSelected(selected);
            }
          }}
        />
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled || isInspecting}
        >
          {isInspecting ? 'Inspecting…' : 'Change file'}
        </button>
      </div>

      <dl className="stat-grid">
        <div className="stat-item">
          <dt>File size</dt>
          <dd>{formatBytes(media.fileSize)}</dd>
        </div>
        <div className="stat-item">
          <dt>Duration</dt>
          <dd>{formatDuration(media.durationSec)}</dd>
        </div>
        <div className="stat-item">
          <dt>Video</dt>
          <dd>
            {v ? (
              <>
                {v.width}×{v.height}
                {v.fps ? ` · ${v.fps} fps` : ''}
                <span className="stat-sub">
                  {videoCodecLabel}
                  {v.bitrate ? ` · ${formatBitrate(v.bitrate)}` : ''}
                </span>
              </>
            ) : (
              'None (audio only)'
            )}
          </dd>
        </div>
        <div className="stat-item">
          <dt>Audio tracks</dt>
          <dd>
            {media.audioTracks.length}
            {v && (
              <span className="stat-sub">Video ≈ {formatBytes(v.estimatedBytes)}</span>
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}
