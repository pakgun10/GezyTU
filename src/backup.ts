// Backup & restore JSON pola Gezy (0.1.0): satu berkas JSON berisi
// semua tabel kerja + daftar berkas unggahan (manifest). Berkas
// pindaian/arsip sendiri TIDAK ikut di dalam JSON — cadangkan
// direktori data/berkas bersama berkas backup ini (lihat README).
// Restore mengganti isi tabel dalam satu transaksi; sesi login
// tidak ikut (semua pengguna masuk ulang sesudah restore).

import { pool, q, type Row } from './db';

export const TABEL_BACKUP = [
  'users', 'pengaturan', 'kelas', 'murid', 'ortu_murid', 'penugasan',
  'penomoran', 'templat_surat', 'surat_masuk', 'disposisi',
  'surat_keluar', 'permintaan_surat', 'arsip', 'sso_tautan_pending',
  'sync_runs', 'log_aktivitas',
] as const;

export interface BackupGezyTu {
  aplikasi: 'gezytu';
  versi: string;
  dibuat_pada: string;
  tabel: Record<string, Row[]>;
  berkas: { path: string; nama_asli: string; ukuran: number; sumber: string }[];
}

/**
 * Tanggal/waktu ditulis 'YYYY-MM-DD HH:mm:ss' WIB — bentuk ISO
 * '...T...Z' dari JSON.stringify(Date) ditolak kolom DATETIME
 * MariaDB saat restore (ditemukan E2E 0.1.0).
 */
export function formatTanggalBackup(v: unknown): unknown {
  if (v instanceof Date) {
    const wib = new Date(v.getTime() + 7 * 3600 * 1000);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${wib.getUTCFullYear()}-${p(wib.getUTCMonth() + 1)}-${p(wib.getUTCDate())} ${p(wib.getUTCHours())}:${p(wib.getUTCMinutes())}:${p(wib.getUTCSeconds())}`;
  }
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v)) {
    return formatTanggalBackup(new Date(v));
  }
  return v;
}

export async function buatBackup(versi: string): Promise<BackupGezyTu> {
  const tabel: Record<string, Row[]> = {};
  for (const t of TABEL_BACKUP) {
    const rows = await q<Row>(`SELECT * FROM ${t}`);
    tabel[t] = rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, formatTanggalBackup(v)])),
    );
  }
  const berkas: BackupGezyTu['berkas'] = [];
  for (const r of tabel.surat_masuk) {
    if (r.berkas_path) berkas.push({ path: r.berkas_path, nama_asli: r.berkas_nama_asli ?? '', ukuran: Number(r.berkas_ukuran ?? 0), sumber: 'surat_masuk' });
  }
  for (const r of tabel.surat_keluar) {
    if (r.berkas_tanda_tangan_path) berkas.push({ path: r.berkas_tanda_tangan_path, nama_asli: r.berkas_tanda_tangan_nama ?? '', ukuran: Number(r.berkas_tanda_tangan_ukuran ?? 0), sumber: 'surat_keluar' });
  }
  for (const r of tabel.arsip) {
    berkas.push({ path: r.berkas_path, nama_asli: r.berkas_nama_asli ?? '', ukuran: Number(r.berkas_ukuran ?? 0), sumber: 'arsip' });
  }
  return {
    aplikasi: 'gezytu',
    versi,
    dibuat_pada: new Date().toISOString(),
    tabel,
    berkas,
  };
}

export function validasiBackup(data: unknown): BackupGezyTu {
  if (!data || typeof data !== 'object') throw new Error('Berkas backup bukan JSON yang valid.');
  const d = data as Record<string, any>;
  if (d.aplikasi !== 'gezytu' || !d.tabel || typeof d.tabel !== 'object') {
    throw new Error('Berkas ini bukan backup GezyTU.');
  }
  for (const t of TABEL_BACKUP) {
    if (!Array.isArray(d.tabel[t])) throw new Error(`Backup tidak memuat tabel ${t}.`);
  }
  if (!Array.isArray(d.tabel.users) || d.tabel.users.length === 0) {
    throw new Error('Backup tidak memuat pengguna; restore dibatalkan agar tidak mengunci semua akun.');
  }
  return d as BackupGezyTu;
}

/** Ganti isi tabel dari backup. Mengembalikan jumlah baris per tabel. */
export async function restoreBackup(backup: BackupGezyTu): Promise<Record<string, number>> {
  const conn = await pool.getConnection();
  const hasil: Record<string, number> = {};
  try {
    await conn.beginTransaction();
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    await conn.query('DELETE FROM sessions');
    for (const t of [...TABEL_BACKUP].reverse()) {
      await conn.query(`DELETE FROM ${t}`);
    }
    for (const t of TABEL_BACKUP) {
      const rows = backup.tabel[t];
      hasil[t] = rows.length;
      for (const row of rows) {
        const kolom = Object.keys(row);
        if (!kolom.length) continue;
        const nilai = kolom.map((k) => {
          const v = formatTanggalBackup(row[k]);
          return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
        });
        await conn.query(
          `INSERT INTO ${t} (${kolom.map((k) => `\`${k}\``).join(', ')}) VALUES (${kolom.map(() => '?').join(', ')})`,
          nilai,
        );
      }
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    await conn.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
  return hasil;
}
