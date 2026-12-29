import { useId, useRef, useState } from 'react';

interface DropZoneProps {
  onFileSelected: (file: File) => void;
  isInspecting: boolean;
  supportsDirectDiskWrite: boolean;
}

const ACCEPTED_EXTENSIONS = '.mp4,.m4v,.mov,.m4a,video/mp4,video/quicktime';

export function DropZone({
  onFileSelected,
  isInspecting,
  supportsDirectDiskWrite,
}: DropZoneProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    onFileSelected(files[0]);
  };

  return (
    <section className="card dropzone-card" aria-label="Select video file">
      <div
        className={`dropzone${isDragOver ? ' dropzone--active' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!isInspecting) setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          if (!isInspecting) {
            handleFiles(e.dataTransfer.files);
          }
        }}
        onClick={() => {
          if (!isInspecting) inputRef.current?.click();
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !isInspecting) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        role="button"
        tabIndex={0}
        aria-disabled={isInspecting}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept={ACCEPTED_EXTENSIONS}
          className="sr-only"
          disabled={isInspecting}
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="dropzone__icon" aria-hidden="true">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="4" width="20" height="16" rx="2.5" />
            <path d="m10 9 5 3-5 3V9Z" />
            <path d="M12 2v2" />
            <path d="M12 20v2" />
          </svg>
        </div>

        {isInspecting ? (
          <>
            <h2 className="dropzone__title">Reading container metadata…</h2>
            <p className="dropzone__subtitle">
              Scanning tracks directly from disk without loading the full video into memory.
            </p>
            <progress className="progress-bar progress-bar--compact" aria-label="Inspecting video file" />
          </>
        ) : (
          <>
            <h2 className="dropzone__title">Drop an MP4 / MOV file here, or click to browse</h2>
            <p className="dropzone__subtitle">
              Supports <code>.mp4</code>, <code>.m4v</code>, and <code>.mov</code> of any size (4 GB – 50+ GB).
              Reads only the header to inspect tracks in seconds.
            </p>
            <span className="btn btn--primary dropzone__cta">Choose Video File</span>
          </>
        )}
      </div>

      <div className="dropzone__badges">
        <span className="pill pill--neutral">100% local in browser — zero uploads</span>
        <span className="pill pill--neutral">Lossless stream copy — no re-encoding</span>
        {supportsDirectDiskWrite ? (
          <span className="pill pill--ok">Direct-to-disk streaming enabled</span>
        ) : (
          <span className="pill pill--warn">
            Browser download mode (use Chrome/Edge for direct-to-USB streaming on &gt;2 GB parts)
          </span>
        )}
      </div>
    </section>
  );
}
