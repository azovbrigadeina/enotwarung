// src/lib/escpos.ts
// Cetak struk ke printer thermal Bluetooth (mis. RPP02N, 58mm) langsung
// dari browser via Web Bluetooth API (Chrome/Edge Android & desktop).
// Output: perintah ESC/POS mentah — standar semua printer thermal kasir.

export interface EscPosReceipt {
  storeName: string;
  storeAddress?: string | null;
  storeSubtitle?: string | null;
  qrisNmid?: string | null;
  invoiceNumber: string;
  createdAtMs: number;
  cashierName: string;
  items: Array<{ name: string; qty: number; unitPrice: number; lineTotal: number }>;
  totalAmount: number;
  paidAmount: number;
  paymentMethod: string;
  changeAmount: number;
  cancelled?: boolean;
  cancelReason?: string | null;
}

/** Format Rupiah identik dengan preview HTML: "Rp 15.000". */
function rp(amount: number): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

// Karakter per baris sesuai lebar kertas (font A ESC/POS)
export const CHARS_58MM = 32;
export const CHARS_80MM = 48;

function utf8Bytes(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

/** Potong teks agar muat lebar kertas (perkiraan karakter ASCII; teks ID umumnya pas). */
function fitLine(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars - 3) + '...';
}

function line(left: string, right: string, width: number): number[] {
  const space = Math.max(1, width - left.length - right.length);
  const l = fitLine(left, Math.max(4, width - right.length - 1));
  return utf8Bytes(l + ' '.repeat(Math.max(1, width - l.length - right.length)) + right);
}

function center(text: string, width: number): number[] {
  const t = fitLine(text, width);
  const pad = Math.max(0, Math.floor((width - t.length) / 2));
  return utf8Bytes(' '.repeat(pad) + t);
}

/**
 * Pecah alamat menjadi baris-baris rapi:
 * 1) utamakan potong setelah koma (batas alamat logis),
 * 2) bila masih kepanjangan, pecah dua baris SEIMBANG (bukan rakus) agar
 *    tidak ada satu kata yang tersisa sendirian di baris terakhir.
 */
export function wrapAddress(text: string, width: number): string[] {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= width) return [clean];

  // 1) potong per segmen koma
  const segments = clean
    .split(/,\s*/)
    .map((seg, i, arr) => (i < arr.length - 1 ? `${seg},` : seg))
    .filter(Boolean);

  const lines: string[] = [];
  const pushWrapped = (seg: string) => {
    if (seg.length <= width) {
      lines.push(seg);
      return;
    }
    const words = seg.split(' ');
    // pecah seimbang bila muat 2 baris
    if (seg.length <= width * 2) {
      let best = words.length - 1;
      let bestScore = Infinity;
      for (let i = 1; i < words.length; i++) {
        const a = words.slice(0, i).join(' ');
        const b = words.slice(i).join(' ');
        const score = Math.max(a.length, b.length);
        if (score < bestScore) {
          bestScore = score;
          best = i;
        }
      }
      lines.push(words.slice(0, best).join(' '));
      lines.push(words.slice(best).join(' '));
      return;
    }
    // lebih dari 2 baris: greedy
    let cur = '';
    for (const w of words) {
      const attempt = cur ? `${cur} ${w}` : w;
      if (attempt.length > width && cur) {
        lines.push(cur);
        cur = w;
      } else {
        cur = attempt;
      }
    }
    if (cur) lines.push(cur);
  };

  for (const seg of segments) pushWrapped(seg);
  return lines;
}

function dashLine(width: number): number[] {
  return utf8Bytes('-'.repeat(width));
}

/** Susun byte stream ESC/POS lengkap dengan auto-cut di akhir. */
export function buildEscPos(r: EscPosReceipt, paperWidth: 58 | 80 = 58): Uint8Array {
  const W = paperWidth === 80 ? CHARS_80MM : CHARS_58MM;
  const bytes: number[] = [];

  // ESC @ : init printer; ESC t 2 : codepage CP850/latin utk karakter dasar
  bytes.push(ESC, 0x40);
  bytes.push(ESC, 0x74, 0x02);

  // Header toko: bold (sama seperti preview .tr-store, bukan double-height)
  bytes.push(ESC, 0x21, 0x08); // bold
  bytes.push(...center(r.storeName, W), LF);
  bytes.push(ESC, 0x21, 0x00); // normal
  if (r.storeAddress) {
    // Alamat: font B (kecil & sempit, ~42 kolom di kertas 58mm). Bila lebih
    // panjang dari satu baris, dibungkus per kata (TANPA memotong teks)
    // sehingga alamat selalu utuh tercetak.
    const addrW = paperWidth === 80 ? 64 : 42;
    const lines = wrapAddress(r.storeAddress, addrW);
    bytes.push(ESC, 0x21, 0x01); // font B
    for (const ln of lines) {
      bytes.push(...center(ln, addrW), LF);
    }
    bytes.push(ESC, 0x21, 0x00); // kembali font A
  }
  if (r.storeSubtitle) bytes.push(...center(r.storeSubtitle, W), LF);
  if (r.qrisNmid) bytes.push(...center(`NMID: ${r.qrisNmid}`, W), LF);
  bytes.push(...dashLine(W), LF);

  // Info nota
  bytes.push(...center(r.invoiceNumber, W), LF);
  bytes.push(
    ...center(
      new Date(r.createdAtMs).toLocaleString('id-ID', {
        dateStyle: 'short',
        timeStyle: 'short',
      }),
      W
    ),
    LF
  );
  bytes.push(...center(`Kasir: ${r.cashierName || '-'}`, W), LF);
  bytes.push(...dashLine(W), LF);

  // Item: nama di baris sendiri, qty x harga ..... total
  for (const it of r.items) {
    bytes.push(...utf8Bytes(fitLine(it.name, W)), LF);
    bytes.push(
      ...line(
        `${it.qty} x ${rp(it.unitPrice)}`,
        rp(it.lineTotal),
        W
      ),
      LF
    );
  }
  bytes.push(...dashLine(W), LF);

  // TOTAL: bold (sama seperti preview .tr-total)
  bytes.push(ESC, 0x21, 0x08); // bold
  bytes.push(...line('TOTAL', rp(r.totalAmount), W), LF);
  bytes.push(ESC, 0x21, 0x00);
  bytes.push(
    ...line(`Bayar (${r.paymentMethod.toUpperCase()})`, rp(r.paidAmount), W),
    LF
  );
  bytes.push(...line('Kembalian', rp(r.changeAmount), W), LF);
  bytes.push(...dashLine(W), LF);

  // Pembatalan
  if (r.cancelled) {
    bytes.push(ESC, 0x21, 0x08);
    bytes.push(...center('*** DIBATALKAN ***', W), LF);
    bytes.push(ESC, 0x21, 0x00);
    if (r.cancelReason) bytes.push(...center(r.cancelReason, W), LF);
    bytes.push(...dashLine(W), LF);
  }

  // Footer
  bytes.push(...center('Terima kasih atas kunjungan Anda', W), LF);
  bytes.push(...center('== Selamat menikmati ==', W), LF);
  bytes.push(LF); // 1 baris kosong saja sebelum potong — hemat kertas

  // GS V 66 0 : full cut (didukung RPP02N). Printer tanpa cutter akan abaikan.
  bytes.push(GS, 0x56, 0x42, 0x00);

  return new Uint8Array(bytes);
}

// ---------- Web Bluetooth ----------

// Tipe Web Bluetooth minimal (belum ada di lib.dom standar semua versi TS)
type BtServiceUUID = string | number;
interface BtCharacteristic {
  uuid: string;
  properties: { write: boolean; writeWithoutResponse: boolean };
  writeValue(v: BufferSource): Promise<void>;
  writeValueWithoutResponse(v: BufferSource): Promise<void>;
}
interface BtService {
  uuid: string;
  getCharacteristics(): Promise<BtCharacteristic[]>;
}
interface BtServer {
  connect(): Promise<{ getPrimaryServices(): Promise<BtService[]>; disconnect(): void }>;
}
interface BtDevice {
  gatt: BtServer | undefined;
}
declare global {
  interface Navigator {
    bluetooth?: {
      requestDevice(opts: {
        filters?: Array<{ namePrefix?: string; name?: string }>;
        acceptAllDevices?: boolean;
        optionalServices?: BtServiceUUID[];
      }): Promise<BtDevice>;
    };
  }
}

// UUID standar printer thermal bluetooth murah (RPP02N & sejenisnya):
// service FF00, characteristic write FF02 (fallback FF01 untuk beberapa firmware).
const PRINTER_SERVICES: BtServiceUUID[] = [
  0xff00,
  0x18f0,
  '0000ff00-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
];
const WRITE_CHARS: BtServiceUUID[] = [
  0xff02,
  0xff01,
  '0000ff02-0000-1000-8000-00805f9b34fb',
];

export function isBluetoothPrintingSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

/** Minta pairing printer lalu kirim data ESC/POS dalam chunk 20-180 byte. */
export async function printEscPosViaBluetooth(
  data: Uint8Array,
  printerNameHint = 'RPP'
): Promise<void> {
  if (!isBluetoothPrintingSupported()) {
    throw new Error(
      'Browser ini tidak mendukung Web Bluetooth. Gunakan Chrome/Edge di Android atau desktop.'
    );
  }
  let device;
  try {
    device = await navigator.bluetooth!.requestDevice({
      filters: [{ namePrefix: printerNameHint }],
      optionalServices: PRINTER_SERVICES,
    });
  } catch {
    // Nama printer mungkin bukan "RPP…" (mis. "MTP-II", "Printer", dll).
    // Fallback: minta user pilih manual dari semua perangkat BT.
    device = await navigator.bluetooth!.requestDevice({
      acceptAllDevices: true,
      optionalServices: PRINTER_SERVICES,
    });
  }
  if (!device.gatt) {
    throw new Error('Printer tidak menyediakan GATT. Coba matikan-nyalakan printer.');
  }
  const server = await device.gatt.connect();
  try {
    // Cari characteristic yang bisa write di semua service yang diizinkan
    let target: BtCharacteristic | null = null;
    const services = await server.getPrimaryServices();
    for (const svc of services) {
      const chars = await svc.getCharacteristics();
      const writable = chars.filter(
        (c: BtCharacteristic) => c.properties.write || c.properties.writeWithoutResponse
      );
      const preferred = writable.find((c: BtCharacteristic) =>
        WRITE_CHARS.some((wc) => {
          if (typeof wc === 'string') return c.uuid === wc;
          // nomor pendek 0xff02 == '0000ff02-0000-1000-8000-00805f9b34fb'
          const short = wc.toString(16).padStart(4, '0');
          return c.uuid.toLowerCase().startsWith(`0000${short}`);
        })
      );
      target = preferred ?? writable[0] ?? null;
      if (target) break;
    }
    if (!target) {
      throw new Error(
        'Tidak menemukan characteristic tulisan pada printer. Pastikan printer RPP02N menyala & tidak terhubung ke perangkat lain.'
      );
    }

    // Kirim per-chunk (MTU aman 180)
    const CHUNK = 180;
    for (let i = 0; i < data.length; i += CHUNK) {
      const chunk = data.slice(i, i + CHUNK);
      if (target.properties.writeWithoutResponse) {
        await target.writeValueWithoutResponse(chunk);
      } else {
        await target.writeValue(chunk);
      }
      // jeda kecil menjaga buffer printer lama
      await new Promise((res) => setTimeout(res, 20));
    }
  } finally {
    server.disconnect();
  }
}
