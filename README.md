# v-splitter

A 100% client-side, privacy-first web app for **splitting large MP4/MOV video files into equal playable parts**, **selecting specific audio tracks**, and generating **Smart TV & FAT32 friendly** outputs — ready for static hosting on **GitHub Pages**.

## Features

- **100% Client-Side (Zero Uploads):** Runs entirely in the user's browser inside a Web Worker using streaming ISO BMFF remuxing ([`mediabunny`](https://mediabunny.dev)). Files never leave the user's computer.
- **Handles Multi-GB Files (4 GB – 50+ GB):** Uses `File.slice()` (`BlobSource`) for random-access reads and the browser's File System Access API (`StreamTarget`) for O(1)-memory direct streaming to disk or a USB flash drive (with automatic browser-download fallback on Firefox/Safari).
- **Audio Track Selector:** Inspects the MP4 header in seconds to list all audio tracks (language, title, codec, channels, sample rate, bitrate, and estimated size). Toggle tracks on/off and watch the estimated output size update live.
- **Equal-Part Splitting (1–100 Hard Limit):** Split into 1 (remux/strip tracks only) up to 100 equal parts aligned to clean video keyframes, with live approximate size per part and FAT32 (< 4 GiB) safety indicator.
- **TV-Friendly Mode (ON by default):**
  - Places the MP4 `moov` header at the front (`faststart`) in a single pass.
  - Strips non-A/V chapter/data tracks.
  - Losslessly patches H.264 `level_idc` (> `4.1` → `4.1`) in both `avcC` and inline SPS NALUs without re-encoding.

## Local Development & Testing

```bash
npm install
npm run dev       # Start local dev server (http://localhost:5173)
npm test          # Run unit tests + FFmpeg real-binary integration tests
npm run build     # Typecheck + build static production bundle to dist/
npm run preview   # Preview the production build locally
```

## Deploying to GitHub Pages

A GitHub Actions workflow is included at `.github/workflows/deploy.yml`:
1. Push this folder to a GitHub repository (`main` branch).
2. In your GitHub repo settings, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Every push to `main` automatically runs `npm test`, builds `dist/` with relative asset paths (`base: './'`), and publishes to GitHub Pages.
