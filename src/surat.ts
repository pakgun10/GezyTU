// Mesin templat + penomoran surat (0.1.0) — logika murni, diuji di
// tests/surat.test.ts.
//
// Templat adalah teks dengan variabel {{nama_variabel}}. Variabel
// khusus diisi sistem: {{nomor_surat}} (baru ada saat terbit),
// {{tanggal_surat}}, {{nama_sekolah}}, {{nama_kepsek}},
// {{nip_kepsek}}. Variabel lain diisi staf TU lewat form; yang belum
// terisi ditandai jelas dan menghalangi pengajuan persetujuan —
// tidak pernah tercetak sebagai kurung kosong.

export const VARIABEL_SISTEM = [
  'nomor_surat',
  'tanggal_surat',
  'nama_sekolah',
  'nama_kepsek',
  'nip_kepsek',
] as const;

const POLA_VARIABEL = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/** Daftar variabel unik dalam templat, urut kemunculan pertama. */
export function deteksiVariabel(isi: string): string[] {
  const hasil: string[] = [];
  for (const m of isi.matchAll(POLA_VARIABEL)) {
    if (!hasil.includes(m[1])) hasil.push(m[1]);
  }
  return hasil;
}

/** Variabel yang harus diisi staf TU (bukan variabel sistem). */
export function variabelIsian(isi: string): string[] {
  return deteksiVariabel(isi).filter(
    (v) => !(VARIABEL_SISTEM as readonly string[]).includes(v),
  );
}

/** Label ramah dari nama variabel: nama_siswa -> "Nama siswa". */
export function labelVariabel(v: string): string {
  const s = v.replace(/_/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export interface HasilRender {
  teks: string;
  /** Variabel isian yang belum terisi (kosong = siap diajukan). */
  belumTerisi: string[];
}

/**
 * Render templat dengan nilai variabel + nilai sistem. Variabel
 * belum terisi tampil sebagai [belum diisi: nama] supaya terlihat
 * di pratinjau; variabel sistem yang belum ada (nomor_surat sebelum
 * terbit) tampil sebagai tanda hubung panjang.
 */
export function renderTemplat(
  isi: string,
  nilai: Record<string, string>,
  sistem: Partial<Record<(typeof VARIABEL_SISTEM)[number], string>> = {},
): HasilRender {
  const belumTerisi: string[] = [];
  const teks = isi.replace(POLA_VARIABEL, (_m, nama: string) => {
    if ((VARIABEL_SISTEM as readonly string[]).includes(nama)) {
      const v = sistem[nama as (typeof VARIABEL_SISTEM)[number]];
      return v && v.trim() ? v : '—';
    }
    const v = nilai[nama];
    if (v === undefined || v.trim() === '') {
      if (!belumTerisi.includes(nama)) belumTerisi.push(nama);
      return `[belum diisi: ${labelVariabel(nama)}]`;
    }
    return v;
  });
  return { teks, belumTerisi };
}

const ROMAWI_BULAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

export function bulanRomawi(bulan: number): string {
  return ROMAWI_BULAN[bulan] || String(bulan);
}

/**
 * Format nomor surat dari pola admin, mis.
 * "421.3/{urut}/SMPN1P/{tahun}" atau
 * "421.3/{urut}/SMPN1P/{bulan_romawi}/{tahun}".
 * {urut} boleh diberi lebar nol: {urut:3} -> 007.
 */
export function formatNomorSurat(
  pola: string,
  urut: number,
  tanggal: string,
): string {
  const [tahun, bulan] = tanggal.split('-').map(Number);
  return pola
    .replace(/\{urut(?::(\d+))?\}/g, (_m, lebar) =>
      lebar ? String(urut).padStart(Number(lebar), '0') : String(urut),
    )
    .replace(/\{bulan_romawi\}/g, bulanRomawi(bulan || 1))
    .replace(/\{bulan\}/g, String(bulan || 1).padStart(2, '0'))
    .replace(/\{tahun\}/g, String(tahun || new Date().getFullYear()));
}

/** Pola nomor valid bila memuat {urut} (atau {urut:n}). */
export function polaNomorValid(pola: string): boolean {
  return /\{urut(?::\d+)?\}/.test(pola) && pola.trim().length >= 3 && pola.length <= 96;
}

const NAMA_BULAN = [
  '', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

/** '2026-12-14' -> '14 Desember 2026'. */
export function tanggalIndonesia(tanggal: string): string {
  const [y, m, d] = tanggal.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return tanggal;
  return `${d} ${NAMA_BULAN[m] || m} ${y}`;
}

/** Templat bawaan fase 1 (ditanam seed bila belum ada). */
export const TEMPLAT_BAWAAN: { nama: string; kategori: string; isi: string }[] = [
  {
    nama: 'Keterangan Aktif Siswa',
    kategori: 'Keterangan',
    isi: `SURAT KETERANGAN AKTIF SISWA
Nomor: {{nomor_surat}}

Yang bertanda tangan di bawah ini, Kepala {{nama_sekolah}}, menerangkan bahwa:

Nama siswa: {{nama_siswa}}
NIS: {{nis}}
Kelas: {{kelas}}
Tahun ajaran: {{tahun_ajaran}}

adalah benar-benar siswa aktif {{nama_sekolah}} pada tahun ajaran tersebut. Surat keterangan ini dibuat untuk keperluan {{keperluan}}.

Demikian surat keterangan ini dibuat untuk dipergunakan sebagaimana mestinya.`,
  },
  {
    nama: 'Undangan Rapat',
    kategori: 'Undangan',
    isi: `UNDANGAN RAPAT
Nomor: {{nomor_surat}}
Lampiran: -
Perihal: Undangan Rapat {{perihal_rapat}}

Yth. {{tujuan}}
di tempat

Dengan hormat, kami mengundang Bapak/Ibu untuk menghadiri rapat yang akan dilaksanakan pada:

Hari/tanggal: {{hari_tanggal}}
Waktu: {{waktu}}
Tempat: {{tempat}}
Agenda: {{agenda}}

Mengingat pentingnya acara tersebut, kami mohon kehadiran Bapak/Ibu tepat pada waktunya. Atas perhatian dan kehadirannya kami ucapkan terima kasih.`,
  },
  {
    nama: 'Surat Tugas',
    kategori: 'Tugas',
    isi: `SURAT TUGAS
Nomor: {{nomor_surat}}

Yang bertanda tangan di bawah ini, Kepala {{nama_sekolah}}, memberikan tugas kepada:

Nama: {{nama_pegawai}}
NIP: {{nip_pegawai}}
Jabatan: {{jabatan}}

untuk {{uraian_tugas}} pada {{hari_tanggal}} bertempat di {{tempat}}.

Demikian surat tugas ini dibuat untuk dilaksanakan dengan penuh tanggung jawab.`,
  },
  {
    nama: 'Surat Izin',
    kategori: 'Izin',
    isi: `SURAT IZIN
Nomor: {{nomor_surat}}

Yang bertanda tangan di bawah ini, Kepala {{nama_sekolah}}, memberikan izin kepada:

Nama: {{nama}}
Jabatan/kelas: {{jabatan_atau_kelas}}

untuk {{keperluan}} pada {{hari_tanggal}}.

Demikian surat izin ini dibuat untuk dipergunakan sebagaimana mestinya.`,
  },
  {
    nama: 'Panggilan Orang Tua',
    kategori: 'Panggilan',
    isi: `SURAT PANGGILAN ORANG TUA
Nomor: {{nomor_surat}}
Perihal: Panggilan Orang Tua/Wali Siswa

Yth. Bapak/Ibu Orang Tua/Wali dari {{nama_siswa}} (Kelas {{kelas}})
di tempat

Dengan hormat, sehubungan dengan {{alasan}}, kami mohon kehadiran Bapak/Ibu pada:

Hari/tanggal: {{hari_tanggal}}
Waktu: {{waktu}}
Tempat: {{tempat}}
Bertemu dengan: {{bertemu_dengan}}

Atas perhatian dan kerja sama Bapak/Ibu kami ucapkan terima kasih.`,
  },
];
