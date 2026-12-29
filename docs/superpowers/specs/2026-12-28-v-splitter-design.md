# v-splitter — Design Specification

**Date:** 2026-12-28  
**Target Directory:** `d:\dev\ayerma\v-splitter`  
**Hosting:** Static GitHub Pages (100% client-side, zero uploads, zero backend)

---

## 1. Goals & Requirements

- **100% Client-Side Processing:** Users open the GitHub Pages app, select a local video file (`.mp4`, `.m4v`, `.mov`), and process it entirely on their own machine with no network uploads and no special COOP/COEP headers required.
- **Large File Support (4–50+ GB):** Stream-read from local disk via `File.slice()` (`mediabunny`'s `BlobSource`) and stream-write output parts via the File System Access API (`StreamTarget` -> `FileSystemWritableFileStream`) with O(1) memory footprint. Provide a safe fallback (OPFS / Blob download) for browsers without `showDirectoryPicker` (Firefox/Safari).
- **Audio Track Selector:** Inspect the container header in ~1s to list all audio tracks (language, title, codec, channels, sample rate, bitrate, estimated size). Let the user toggle individual tracks on/off and immediately see the updated estimated total and per-part output size.
- **Equal-Part Splitting (`1`–`100` hard cap):**
  - User chooses any integer part count from `1` (remux/strip tracks without splitting) up to a hard cap of `100` equal parts.
  - Display live approximate size per part and a FAT32 4 GiB (`4,294,967,295` bytes) compatibility indicator (plus a one-click "Fit FAT32" suggestion when applicable).
  - Split cleanly on video keyframes (`EncodedPacketSink.getKeyPacket`) with zero frame overlap/gaps and timestamps reset to `0` for every part.
- **TV-Friendly Mode (default ON):**
  - Places the MP4 `moov` header at the beginning of each output file (`fastStart: 'reserve'`, single-pass O(1) memory).
  - Strips non-A/V tracks (chapter/data/text tracks).
  - Losslessly patches H.264 `level_idc` (`> 41` -> `41`, Level 4.1) in both `avcC` and inline SPS NALUs without re-encoding.

---

## 2. Architecture & Module Boundaries

```text
v-splitter/
├── src/
│   ├── engine/
│   │   ├── types.ts            # Shared DTOs, options, progress, worker protocol
│   │   ├── h264Level.ts        # Pure binary H.264 avcC + SPS level_idc reader & <=4.1 patcher
│   │   ├── splitPlanner.ts     # Part-count clamping (1..100), size estimation, keyframe boundaries, filenames
│   │   ├── inspector.ts        # Mediabunny BlobSource streaming MP4 metadata inspector
│   │   ├── remuxer.ts          # Mediabunny streaming lossless splitter & TV-friendly remuxer
│   │   └── outputWriter.ts     # File System Access API streaming writer + Blob download fallback
│   ├── worker/
│   │   └── splitter.worker.ts  # Dedicated Web Worker executing inspection & remuxing off main thread
│   ├── components/
│   │   ├── DropZone.tsx        # Drag-and-drop / file picker (.mp4, .m4v, .mov)
│   │   ├── MediaSummary.tsx    # Source file metadata, video codec/level, FAT32 status
│   │   ├── AudioTrackSelector.tsx # Track list with checkboxes, select all/default/none, size impact
│   │   ├── SplitControls.tsx   # Parts (1..100), approx part size, FAT32 badge, TV-friendly toggle
│   │   └── ProgressPanel.tsx   # Native <progress>, live speed/part status, cancel, output summary
│   ├── utils/
│   │   └── format.ts           # Human-readable bytes, duration, bitrate, language display names
│   ├── App.tsx                 # Top-level workflow orchestration & worker lifecycle
│   ├── main.tsx                # Entry point
│   └── styles.css              # Modern CSS (light-dark() theme, container queries, accessible focus)
├── .github/workflows/deploy.yml # Automated GitHub Pages static build & deploy
└── vite.config.ts              # Dynamic base path for GitHub Pages + worker bundling
```

### Data Flow
1. **Inspect:** User drops/picks a `File` -> main thread posts `{ type: 'inspect', file }` to `splitter.worker.ts` -> `inspectMedia(file)` reads only container metadata via `BlobSource` -> returns `MediaInspectionResult`.
2. **Configure (instant, main thread):** User toggles audio tracks, adjusts `partCount` (`1..100`), toggles `tvFriendly`. `computeSplitEstimate()` updates approximate part size, total size, and FAT32 indicator synchronously.
3. **Export:**
   - **Chromium (Chrome/Edge/Brave):** Main thread requests a `FileSystemDirectoryHandle` (`showDirectoryPicker({ mode: 'readwrite' })`) or `FileSystemFileHandle` (when `partCount === 1`), passes the handle + `File` + `SplitOptions` to the Web Worker. Worker streams each part directly to disk via `StreamTarget` + `fastStart: 'reserve'` with O(1) RAM.
   - **Fallback (Firefox/Safari or if File System Access API is unavailable):** Worker uses `BufferTarget` (with `fastStart: 'in-memory'` when TV-friendly is on) per part, transfers the `ArrayBuffer` to the main thread one part at a time, and immediately triggers a download + revokes the object URL before starting the next part.
   - **Cancel:** User clicks Cancel -> main thread posts `{ type: 'cancel' }` -> worker triggers `AbortController.abort()`, closes any open file handles, and removes incomplete partial files when writing to a directory handle.

---

## 3. Error Handling & Edge Cases

- **Hard limit 1–100 parts:** Enforced in UI controls and clamped in `splitPlanner.ts`.
- **Short video with fewer keyframes than requested parts:** If a video only has `K < N` unique keyframes, split cleanly into `K` non-empty playable parts and inform the user clearly (never emit empty/broken parts).
- **Zero audio tracks selected:** Allowed (produces video-only silent MP4), with a subtle warning banner so users don't accidentally mute their export.
- **Audio-only `.m4a`/`.mp4` files:** Supported gracefully if there's no video track (splits cleanly by audio packet timestamps).
- **Non-H.264 video (H.265/HEVC, VP9, AV1):** TV-friendly mode still applies `faststart` and strips data/chapter tracks, and safely skips H.264 `level_idc` patching.
- **Invalid/unsupported files:** Clear, actionable error banner without crashing app state.

---

## 4. Verification Strategy

1. **Unit tests (Vitest):** `h264Level.test.ts` and `splitPlanner.test.ts` covering binary SPS/avcC patching, RBSP emulation bytes, clamping (`1..100`), FAT32 estimation, keyframe boundary alignment, and filename generation.
2. **Real FFmpeg integration test (Vitest in Node):** Generate a real multi-track H.264 High@L4.2 MP4 (with 4 audio tracks + chapters), run `inspectMedia` and `remuxAndSplit` in multiple configurations (1 part with 1 audio track + TV-friendly, 2 equal parts, 5 parts), and verify every output file with real `ffmpeg` (atom layout `moov` at offset 32, `level_idc === 41`, stream counts, durations, zero decode errors).
3. **Large-file smoke test:** Run `inspectMedia` read-only against the local 6.89 GB `720.mp4` to verify fast inspection and 28-track detection.
4. **Typecheck & production build:** `tsc --noEmit` and `npm run build` pass with zero errors.
5. **Live browser E2E verification:** Start Vite dev server, open in browser, upload a real multi-track MP4, verify UI controls, track selection, part count limit, TV-friendly mode, actual splitting, and zero console errors.
