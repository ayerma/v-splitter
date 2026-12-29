import type { AudioTrackInfo } from '../engine/types';
import {
  formatBitrate,
  formatBytes,
  formatChannels,
  formatLanguage,
} from '../utils/format';

interface AudioTrackSelectorProps {
  tracks: AudioTrackInfo[];
  selectedIds: number[];
  disabled: boolean;
  hasVideo: boolean;
  onChangeSelected: (ids: number[]) => void;
}

export function AudioTrackSelector({
  tracks,
  selectedIds,
  disabled,
  hasVideo,
  onChangeSelected,
}: AudioTrackSelectorProps) {
  const selectedSet = new Set(selectedIds);

  const toggleTrack = (id: number) => {
    const next = new Set(selectedSet);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    // Preserve source track ordering
    onChangeSelected(tracks.filter((t) => next.has(t.id)).map((t) => t.id));
  };

  const selectAll = () => onChangeSelected(tracks.map((t) => t.id));
  const selectNone = () => onChangeSelected([]);
  const selectDefaultOnly = () => {
    const def = tracks.find((t) => t.isDefault) ?? tracks[0];
    onChangeSelected(def ? [def.id] : []);
  };

  const selectedAudioBytes = tracks
    .filter((t) => selectedSet.has(t.id))
    .reduce((sum, t) => sum + t.estimatedBytes, 0);

  return (
    <section className="card" aria-labelledby="audio-tracks-heading">
      <div className="card__header">
        <div>
          <h2 id="audio-tracks-heading" className="card__title">
            Audio Tracks
          </h2>
          <p className="card__subtitle">
            {tracks.length === 0
              ? 'No audio tracks found in this file.'
              : `${selectedIds.length} of ${tracks.length} selected (${formatBytes(selectedAudioBytes)} total audio)`}
          </p>
        </div>

        {tracks.length > 0 && (
          <div className="btn-group" role="group" aria-label="Quick track selection">
            <button
              type="button"
              className="btn btn--small"
              onClick={selectDefaultOnly}
              disabled={disabled}
            >
              Track 1 only
            </button>
            <button
              type="button"
              className="btn btn--small"
              onClick={selectAll}
              disabled={disabled || selectedIds.length === tracks.length}
            >
              All
            </button>
            <button
              type="button"
              className="btn btn--small"
              onClick={selectNone}
              disabled={disabled || selectedIds.length === 0}
            >
              None
            </button>
          </div>
        )}
      </div>

      {tracks.length > 0 && (
        <ul className="track-list" aria-label="Available audio tracks">
          {tracks.map((track) => {
            const checked = selectedSet.has(track.id);
            const inputId = `audio-track-${track.id}`;
            return (
              <li
                key={track.id}
                className={`track-row${checked ? ' track-row--selected' : ''}`}
              >
                <label htmlFor={inputId} className="track-row__label">
                  <input
                    id={inputId}
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleTrack(track.id)}
                  />
                  <span className="track-row__index">#{track.index}</span>
                  <span className="track-row__main">
                    <span className="track-row__title">
                      {track.name || `${formatLanguage(track.language)} Audio`}
                      {track.isDefault && (
                        <span className="pill pill--accent">Default</span>
                      )}
                    </span>
                    <span className="track-row__meta">
                      {formatLanguage(track.language)}
                      {' · '}
                      {(track.codec ?? 'unknown').toUpperCase()}
                      {' · '}
                      {formatChannels(track.channels)}
                      {' · '}
                      {(track.sampleRate / 1000).toFixed(1)} kHz
                      {track.bitrate ? ` · ${formatBitrate(track.bitrate)}` : ''}
                    </span>
                  </span>
                  <span className="track-row__size">
                    ≈ {formatBytes(track.estimatedBytes)}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      {tracks.length > 0 && selectedIds.length === 0 && (
        <p className="inline-notice inline-notice--warn" role="status">
          {hasVideo
            ? 'No audio tracks selected — output will be a silent video file.'
            : 'This file has no video track. Select at least one audio track to export.'}
        </p>
      )}
    </section>
  );
}
