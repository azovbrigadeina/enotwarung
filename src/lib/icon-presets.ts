// src/lib/icon-presets.ts
// Preset ikon makanan & generator ilustrasi SVG (dipakai client & server).

export interface CulinaryIconPreset {
  emoji: string;
  label: string;
  bgStart: string;
  bgEnd: string;
  accent: string;
}

export const WARUNG_ICON_PRESETS: CulinaryIconPreset[] = [
  { emoji: '🍲', label: 'Soto / Berkuah', bgStart: '#FEF3C7', bgEnd: '#FDE68A', accent: '#D97706' },
  { emoji: '🥣', label: 'Bakso / Sup Daging', bgStart: '#FFEDD5', bgEnd: '#FDBA74', accent: '#EA580C' },
  { emoji: '🍚', label: 'Nasi Putih / Uduk', bgStart: '#F1F5F9', bgEnd: '#E2E8F0', accent: '#475569' },
  { emoji: '🍜', label: 'Mie / Bihun', bgStart: '#FEF9C3', bgEnd: '#FDE047', accent: '#CA8A04' },
  { emoji: '🍗', label: 'Ayam Goreng / Bakar', bgStart: '#FFEDD5', bgEnd: '#FED7AA', accent: '#C2410C' },
  { emoji: '🍢', label: 'Sate Telur / Usus', bgStart: '#FCE7F3', bgEnd: '#FBCFE8', accent: '#BE185D' },
  { emoji: '🍘', label: 'Tempe / Mendoan / Gorengan', bgStart: '#ECFCCB', bgEnd: '#D9F99D', accent: '#4D7C0F' },
  { emoji: '🥠', label: 'Kerupuk / Peyek', bgStart: '#E0F2FE', bgEnd: '#BAE6FD', accent: '#0284C7' },
  { emoji: '🥚', label: 'Telur Asin / Rebus', bgStart: '#FEF3C7', bgEnd: '#FDE68A', accent: '#B45309' },
  { emoji: '🌶️', label: 'Sambal / Ekstra Pedas', bgStart: '#FEE2E2', bgEnd: '#FECACA', accent: '#DC2626' },
  { emoji: '🧊', label: 'Es Teh / Minuman Es', bgStart: '#FEF9C3', bgEnd: '#FDE047', accent: '#CA8A04' },
  { emoji: '🍊', label: 'Es Jeruk / Jus Buah', bgStart: '#FFEDD5', bgEnd: '#FED7AA', accent: '#EA580C' },
  { emoji: '☕', label: 'Kopi Panas / Susu', bgStart: '#E7E5E4', bgEnd: '#D6D3D1', accent: '#57534E' },
  { emoji: '🍵', label: 'Teh Hangat / Wedang', bgStart: '#DCFCE7', bgEnd: '#BBF7D0', accent: '#15803D' },
  { emoji: '🥤', label: 'Air Mineral / Botol', bgStart: '#E0F2FE', bgEnd: '#BAE6FD', accent: '#0369A1' },
  { emoji: '🥥', label: 'Es Kelapa / Campur', bgStart: '#ECFDF5', bgEnd: '#A7F3D0', accent: '#047857' },
];

export function buildFoodIllustrationDataUri(
  emoji: string,
  label: string,
  bgStart = '#FEF3C7',
  bgEnd = '#FDE68A',
  accent = '#D97706'
): string {
  const preset = WARUNG_ICON_PRESETS.find((p) => p.emoji === emoji);
  const start = preset?.bgStart ?? bgStart;
  const end = preset?.bgEnd ?? bgEnd;
  const acc = preset?.accent ?? accent;

  const safeLabel = label
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${start}" />
        <stop offset="100%" stop-color="${end}" />
      </linearGradient>
    </defs>
    <rect width="400" height="300" rx="16" fill="url(#g)" />
    <circle cx="330" cy="60" r="85" fill="${acc}" opacity="0.14" />
    <circle cx="70" cy="240" r="95" fill="${acc}" opacity="0.12" />
    <circle cx="200" cy="135" r="76" fill="#FFFFFF" opacity="0.88" />
    <text x="200" y="158" font-size="76" text-anchor="middle">${emoji}</text>
    <rect x="40" y="232" width="320" height="38" rx="19" fill="#0F172A" opacity="0.72" />
    <text x="200" y="256" font-family="Plus Jakarta Sans, Inter, sans-serif" font-size="16" font-weight="700" fill="#FFFFFF" text-anchor="middle">${safeLabel}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
