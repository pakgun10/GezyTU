// Unggah berkas aman (0.1.0): validasi tipe + ukuran, nama acak,
// simpan di direktori data di luar repo, unduh hanya lewat endpoint
// berizin. Logika validasi murni diuji di tests/berkas.test.ts.

import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export const EKSTENSI_DOKUMEN: Record<string, string[]> = {
  pdf: ['application/pdf'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png'],
  webp: ['image/webp'],
  doc: ['application/msword'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xls: ['application/vnd.ms-excel'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  odt: ['application/vnd.oasis.opendocument.text'],
};

export const EKSTENSI_GAMBAR: Record<string, string[]> = {
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png'],
  webp: ['image/webp'],
};

export function maksUkuranBytes(env: Record<string, string | undefined> = process.env): number {
  const mb = Number(env.UPLOAD_MAX_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 10) * 1024 * 1024;
}

export interface HasilValidasiBerkas {
  ok: boolean;
  pesan?: string;
  ekstensi?: string;
}

/**
 * Validasi nama + mime + ukuran. Mime kosong/octet-stream diterima
 * bila ekstensinya dikenal (beberapa peramban/HP tidak mengirim mime
 * dokumen yang benar); mime yang jelas-jelas lain ditolak.
 */
export function validasiBerkas(
  nama: string,
  mime: string,
  ukuran: number,
  opts: { gambarSaja?: boolean; maksBytes?: number } = {},
): HasilValidasiBerkas {
  const maks = opts.maksBytes ?? maksUkuranBytes();
  if (!nama || ukuran <= 0) return { ok: false, pesan: 'Berkas kosong atau belum dipilih.' };
  if (ukuran > maks) {
    return {
      ok: false,
      pesan: `Berkas terlalu besar (${(ukuran / 1024 / 1024).toFixed(1)} MB); batas ${Math.round(maks / 1024 / 1024)} MB.`,
    };
  }
  const ekstensi = nama.split('.').pop()?.toLowerCase() ?? '';
  const daftar = opts.gambarSaja ? EKSTENSI_GAMBAR : EKSTENSI_DOKUMEN;
  const mimeDiizinkan = daftar[ekstensi];
  if (!mimeDiizinkan) {
    return {
      ok: false,
      pesan: opts.gambarSaja
        ? 'Hanya gambar JPG, PNG, atau WebP yang diterima.'
        : 'Tipe berkas tidak diterima. Gunakan PDF, gambar (JPG/PNG/WebP), atau dokumen (DOC/DOCX/XLS/XLSX/ODT).',
    };
  }
  const m = (mime || '').toLowerCase().split(';')[0].trim();
  if (m && m !== 'application/octet-stream' && !mimeDiizinkan.includes(m)) {
    return { ok: false, pesan: 'Isi berkas tidak cocok dengan ekstensinya. Periksa berkas lalu coba lagi.' };
  }
  return { ok: true, ekstensi };
}

/** Nama simpan acak — nama asli tidak pernah jadi path di server. */
export function namaBerkasAcak(ekstensi: string): string {
  return `${randomBytes(16).toString('hex')}.${ekstensi}`;
}

export function direktoriBerkas(env: Record<string, string | undefined> = process.env): string {
  return env.DATA_DIR ? join(env.DATA_DIR, 'berkas') : join(process.cwd(), 'data', 'berkas');
}

export interface BerkasTersimpan {
  namaAsli: string;
  path: string;
  mime: string;
  ukuran: number;
}

/** Simpan File unggahan sesudah validasi; melempar Error berpesan ramah. */
export async function simpanBerkas(
  file: File,
  opts: { gambarSaja?: boolean; maksBytes?: number } = {},
): Promise<BerkasTersimpan> {
  const hasil = validasiBerkas(file.name, file.type, file.size, opts);
  if (!hasil.ok || !hasil.ekstensi) throw new Error(hasil.pesan || 'Berkas tidak valid.');
  const dir = direktoriBerkas();
  await mkdir(dir, { recursive: true });
  const namaSimpan = namaBerkasAcak(hasil.ekstensi);
  await Bun.write(join(dir, namaSimpan), file);
  return {
    namaAsli: file.name.slice(0, 255),
    path: namaSimpan,
    mime: file.type || 'application/octet-stream',
    ukuran: file.size,
  };
}

/** Path absolut berkas tersimpan; nama dari DB tidak boleh keluar direktori. */
export function pathBerkas(namaSimpan: string): string | null {
  if (!/^[a-f0-9]{32}\.[a-z0-9]+$/.test(namaSimpan)) return null;
  return join(direktoriBerkas(), namaSimpan);
}

export function ukuranTampil(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
