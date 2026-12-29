export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const value = bytes / k ** idx;
  const decimals = idx >= 3 ? 2 : idx >= 2 ? 1 : 0;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatBitrate(bps: number | null): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '—';
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  }
  return `${Math.round(bps / 1000)} kbps`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  return `${formatBytes(bytesPerSec)}/s`;
}

const LANGUAGE_MAP: Record<string, string> = {
  eng: 'English',
  en: 'English',
  rus: 'Russian',
  ru: 'Russian',
  ukr: 'Ukrainian',
  uk: 'Ukrainian',
  kaz: 'Kazakh',
  kk: 'Kazakh',
  bel: 'Belarusian',
  be: 'Belarusian',
  pol: 'Polish',
  pl: 'Polish',
  deu: 'German',
  ger: 'German',
  de: 'German',
  fra: 'French',
  fre: 'French',
  fr: 'French',
  spa: 'Spanish',
  es: 'Spanish',
  ita: 'Italian',
  it: 'Italian',
  jpn: 'Japanese',
  ja: 'Japanese',
  kor: 'Korean',
  ko: 'Korean',
  zho: 'Chinese',
  chi: 'Chinese',
  zh: 'Chinese',
  por: 'Portuguese',
  pt: 'Portuguese',
  und: 'Unknown',
};

export function formatLanguage(code: string | null | undefined): string {
  if (!code) return 'Unknown';
  const normalized = code.trim().toLowerCase();
  return LANGUAGE_MAP[normalized] ?? code.toUpperCase();
}

export function formatChannels(channels: number): string {
  if (channels === 1) return 'Mono';
  if (channels === 2) return 'Stereo';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  return `${channels} ch`;
}
