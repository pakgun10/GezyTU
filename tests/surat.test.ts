import { describe, expect, test } from 'bun:test';
import {
  deteksiVariabel, variabelIsian, renderTemplat, formatNomorSurat,
  polaNomorValid, tanggalIndonesia, TEMPLAT_BAWAAN,
} from '../src/surat';

describe('variabel templat', () => {
  test('terdeteksi unik urut kemunculan', () => {
    expect(deteksiVariabel('{{nama}} {{kelas}} {{nama}} {{ nomor_surat }}'))
      .toEqual(['nama', 'kelas', 'nomor_surat']);
  });
  test('variabel sistem bukan isian', () => {
    expect(variabelIsian('{{nomor_surat}} {{nama_siswa}} {{nama_sekolah}}'))
      .toEqual(['nama_siswa']);
  });
  test('render mengisi nilai + sistem, menandai yang kosong', () => {
    const r = renderTemplat(
      'Nomor: {{nomor_surat}} — {{nama_siswa}} kelas {{kelas}} di {{nama_sekolah}}',
      { nama_siswa: 'Budi' },
      { nama_sekolah: 'SMPN 1 Punggur' },
    );
    expect(r.teks).toContain('Budi');
    expect(r.teks).toContain('SMPN 1 Punggur');
    expect(r.teks).toContain('[belum diisi: Kelas]');
    expect(r.teks).toContain('Nomor: —');
    expect(r.belumTerisi).toEqual(['kelas']);
  });
  test('lima templat bawaan fase 1', () => {
    expect(TEMPLAT_BAWAAN.map((t) => t.nama)).toEqual([
      'Keterangan Aktif Siswa', 'Undangan Rapat', 'Surat Tugas',
      'Surat Izin', 'Panggilan Orang Tua',
    ]);
    for (const t of TEMPLAT_BAWAAN) {
      expect(t.isi).toContain('{{nomor_surat}}');
      expect(variabelIsian(t.isi).length).toBeGreaterThan(0);
    }
  });
});

describe('penomoran surat', () => {
  test('pola rancangan 421.3/{urut}/SMPN1P/{tahun}', () => {
    expect(formatNomorSurat('421.3/{urut}/SMPN1P/{tahun}', 7, '2026-12-14'))
      .toBe('421.3/7/SMPN1P/2026');
  });
  test('urut lebar nol + bulan romawi', () => {
    expect(formatNomorSurat('421.3/{urut:3}/SMPN1P/{bulan_romawi}/{tahun}', 7, '2026-12-14'))
      .toBe('421.3/007/SMPN1P/XII/2026');
  });
  test('pola tanpa {urut} tidak valid', () => {
    expect(polaNomorValid('421.3/SMPN1P/{tahun}')).toBe(false);
    expect(polaNomorValid('421.3/{urut}/SMPN1P/{tahun}')).toBe(true);
  });
  test('tanggal Indonesia', () => {
    expect(tanggalIndonesia('2026-12-14')).toBe('14 Desember 2026');
  });
});
