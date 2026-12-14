// Impor CSV templat surat (0.1.0). Aturan Pak Gun: unggah berkas
// CSV adalah cara utama, tempel teks pilihan kedua; laporan Baris
// Gagal selalu beralasan, tidak ada kegagalan senyap.
// Format: header persis nama,kategori,isi — isi boleh memuat koma
// dan baris baru bila dikutip "..." (CSV baku).

export interface BarisGagal {
  baris: number;
  kunci: string;
  pesan: string;
}

export interface TemplatCsv {
  nama: string;
  kategori: string;
  isi: string;
}

export const TEMPLATE_TEMPLAT_CSV =
  'nama,kategori,isi\n' +
  '"Keterangan Guru","Keterangan","SURAT KETERANGAN\\nNomor: {{nomor_surat}}\\n\\nMenerangkan bahwa {{nama_guru}} adalah guru {{nama_sekolah}} untuk keperluan {{keperluan}}."\n';

/** Parser CSV baku: koma, kutip ganda, baris baru di dalam kutip. */
export function parseCsv(teks: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const s = teks.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

export function parseTemplatCsv(teks: string): { templat: TemplatCsv[]; gagal: BarisGagal[] } {
  const rows = parseCsv(teks);
  const gagal: BarisGagal[] = [];
  const templat: TemplatCsv[] = [];
  if (!rows.length) {
    return { templat, gagal: [{ baris: 1, kunci: '-', pesan: 'CSV kosong. Unduh templat CSV lalu isi.' }] };
  }
  const header = rows[0].map((h) => h.trim().toLowerCase());
  if (header.join(',') !== 'nama,kategori,isi') {
    return {
      templat,
      gagal: [{
        baris: 1, kunci: rows[0].join(','),
        pesan: 'Header harus persis: nama,kategori,isi (koma, bukan titik koma).',
      }],
    };
  }
  const terlihat = new Set<string>();
  for (let i = 1; i < rows.length; i++) {
    const [nama = '', kategori = '', isi = ''] = rows[i].map((f) => f.trim());
    const baris = i + 1;
    if (!nama) {
      gagal.push({ baris, kunci: '-', pesan: 'Nama templat kosong.' });
      continue;
    }
    if (nama.length > 128) {
      gagal.push({ baris, kunci: nama.slice(0, 40), pesan: 'Nama templat lebih dari 128 karakter.' });
      continue;
    }
    if (terlihat.has(nama.toLowerCase())) {
      gagal.push({ baris, kunci: nama, pesan: 'Nama templat ganda di dalam berkas CSV yang sama.' });
      continue;
    }
    if (!isi) {
      gagal.push({ baris, kunci: nama, pesan: 'Isi templat kosong.' });
      continue;
    }
    terlihat.add(nama.toLowerCase());
    templat.push({
      nama,
      kategori: (kategori || 'Umum').slice(0, 64),
      // \n harfiah di CSV menjadi baris baru sungguhan.
      isi: isi.replace(/\\n/g, '\n'),
    });
  }
  return { templat, gagal };
}

/** Ambil teks CSV dari form: berkas unggahan didahulukan, lalu tempelan. */
export async function csvDariForm(body: any): Promise<string> {
  const berkas = body?.berkas_csv;
  if (berkas && typeof berkas === 'object' && typeof berkas.text === 'function' && berkas.size > 0) {
    if (berkas.size > 2 * 1024 * 1024) throw new Error('Berkas CSV lebih dari 2 MB.');
    return await berkas.text();
  }
  return String(body?.csv ?? '');
}
