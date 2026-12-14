import { describe, expect, test } from 'bun:test';
import { validasiBerkas, namaBerkasAcak, pathBerkas } from '../src/berkas';
import { parseCsv, parseTemplatCsv } from '../src/impor';
import { peranStafDariRoles, normalizeClassCode, nisMatchKeys } from '../src/sync';
import { parseDaftarAplikasi } from '../src/aplikasi';
import { parseNamaSekolahPusat, parseTeksFooterPusat } from '../src/sekolah';

describe('validasi unggahan', () => {
  test('pdf dan gambar diterima', () => {
    expect(validasiBerkas('surat.pdf', 'application/pdf', 1000).ok).toBe(true);
    expect(validasiBerkas('pindai.JPG', 'image/jpeg', 1000).ok).toBe(true);
    expect(validasiBerkas('arsip.docx', '', 1000).ok).toBe(true);
  });
  test('ekstensi berbahaya dan mime tak cocok ditolak', () => {
    expect(validasiBerkas('jahat.exe', 'application/octet-stream', 1000).ok).toBe(false);
    expect(validasiBerkas('surat.pdf', 'text/html', 1000).ok).toBe(false);
    expect(validasiBerkas('ttd.pdf', 'application/pdf', 1000, { gambarSaja: true }).ok).toBe(false);
  });
  test('terlalu besar ditolak beralasan', () => {
    const r = validasiBerkas('besar.pdf', 'application/pdf', 11 * 1024 * 1024);
    expect(r.ok).toBe(false);
    expect(r.pesan).toContain('terlalu besar');
  });
  test('nama acak dan path tidak bisa keluar direktori', () => {
    const nama = namaBerkasAcak('pdf');
    expect(nama).toMatch(/^[a-f0-9]{32}\.pdf$/);
    expect(pathBerkas(nama)).not.toBeNull();
    expect(pathBerkas('../.env')).toBeNull();
    expect(pathBerkas('surat.pdf')).toBeNull();
  });
});

describe('impor CSV templat', () => {
  test('parser CSV kutip dan koma di dalam isi', () => {
    expect(parseCsv('a,b\n"x,y","dia berkata ""halo"""')).toEqual([
      ['a', 'b'], ['x,y', 'dia berkata "halo"'],
    ]);
  });
  test('header salah dilaporkan, baris gagal beralasan', () => {
    const salah = parseTemplatCsv('nama;kategori;isi\nX;Y;Z');
    expect(salah.gagal[0].pesan).toContain('nama,kategori,isi');
    const r = parseTemplatCsv(
      'nama,kategori,isi\n"Surat A","Umum","Isi {{nama}}\\nbaris dua"\n"","Umum","isi"\n"Surat A","Umum","ganda"',
    );
    expect(r.templat).toHaveLength(1);
    expect(r.templat[0].isi).toContain('\nbaris dua');
    expect(r.gagal).toHaveLength(2);
  });
});

describe('pemetaan sinkronisasi', () => {
  test('peran staf termasuk tu', () => {
    expect(peranStafDariRoles(['tu'])).toBe('TU');
    expect(peranStafDariRoles(['guru'])).toBe('GURU');
    expect(peranStafDariRoles(['murid'])).toBeNull();
  });
  test('kode kelas kanonis dan kunci NIS', () => {
    expect(normalizeClassCode('VII-1')).toBe('7.1');
    expect(normalizeClassCode('Kelas 8.02')).toBe('8.2');
    expect(normalizeClassCode('acak')).toBeNull();
    expect(nisMatchKeys('00123')).toEqual(['00123', '123']);
  });
});

describe('pengalih aplikasi + nama sekolah pusat', () => {
  test('GezyTU ditandai Di sini, href tidak aman dibuang', () => {
    const apps = parseDaftarAplikasi({
      apps: [
        { client_id: 'gezytu', name: 'TU', href: 'https://tu.pakgun.web.id', sort_order: 2 },
        { client_id: 'lain', name: 'Lain', href: 'javascript:alert(1)', sort_order: 1 },
        { client_id: 'piket', name: 'GezyPiket', href: 'https://piket.pakgun.web.id', sort_order: 3 },
      ],
    }, 'gezytu');
    expect(apps.map((a) => a.nama)).toEqual(['GezyTU', 'GezyPiket']);
    expect(apps[0].diSini).toBe(true);
  });
  test('nama + footer dari respons school/apps', () => {
    expect(parseNamaSekolahPusat({ name: 'SMPN 1 Punggur', footer_text: '© 2026' })).toBe('SMPN 1 Punggur');
    expect(parseTeksFooterPusat({ school: { name: 'X', footer_text: '© 2026 GezyTech' } })).toBe('© 2026 GezyTech');
    expect(parseNamaSekolahPusat({})).toBeNull();
  });
});
