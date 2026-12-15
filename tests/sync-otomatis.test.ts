import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  autoSyncDimatikan,
  jadwalBerkalaBerikutnya,
  jadwalHarianBerikutnya,
  perluSinkron,
  keputusanCekOtomatis,
  jumlahBarisGagal,
  statusDariLaporan,
  parseVersiPusat,
  buatPayloadLaporanStatus,
  tandaTanganKetukanValid,
  terimaKetukanSync,
  sisaJedaSinkronMs,
  buatAntreanCek,
  ambilVersiPusat,
  JEDA_MINIMUM_SINKRON_MS,
  OFFSET_MENIT_BERKALA,
} from '../src/sync-otomatis';
import type { SyncReport } from '../src/sync';

function laporan(ubah: Partial<SyncReport> = {}): SyncReport {
  return {
    mode: 'terapkan',
    status: 'selesai',
    counts: {
      periode: { dibuat: 0, diperbarui: 0, dilewati: 1, gagal: 0 },
      murid: { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 },
    },
    errors: [],
    catatan: [],
    runId: 1,
    durasiMs: 100,
    ...ubah,
  };
}

describe('autoSyncDimatikan', () => {
  test('kosong menyala, 0 mematikan', () => {
    expect(autoSyncDimatikan({})).toBe(false);
    expect(autoSyncDimatikan({ GEZYLOGIN_AUTO_SYNC: '' })).toBe(false);
    expect(autoSyncDimatikan({ GEZYLOGIN_AUTO_SYNC: '1' })).toBe(false);
    expect(autoSyncDimatikan({ GEZYLOGIN_AUTO_SYNC: '0' })).toBe(true);
    expect(autoSyncDimatikan({ GEZYLOGIN_AUTO_SYNC: ' false ' })).toBe(true);
  });
});

describe('jadwalBerkalaBerikutnya (menit :14/:29/:44/:59)', () => {
  test('offset khas GezyTU 14', () => {
    expect(OFFSET_MENIT_BERKALA).toBe(14);
  });

  test('cek berikutnya pada menit :14/:29/:44/:59 detik 0', () => {
    const dari = new Date(2026, 11, 15, 20, 46, 34);
    const berikut = jadwalBerkalaBerikutnya(dari);
    expect(berikut.getMinutes()).toBe(59);
    expect(berikut.getSeconds()).toBe(0);
    // Tepat pada jadwal -> jadwal berikutnya, bukan sekarang.
    const tepat = new Date(2026, 11, 15, 20, 59, 0);
    expect(jadwalBerkalaBerikutnya(tepat).getMinutes()).toBe(14);
    expect(jadwalBerkalaBerikutnya(tepat).getHours()).toBe(21);
    // Berurutan 15 menit.
    let t = new Date(2026, 11, 15, 20, 0, 0);
    const menit: number[] = [];
    for (let i = 0; i < 4; i++) {
      t = jadwalBerkalaBerikutnya(t);
      menit.push(t.getMinutes());
    }
    expect(menit).toEqual([14, 29, 44, 59]);
  });
});

describe('jadwalHarianBerikutnya', () => {
  test('01.00 WIB berikutnya', () => {
    // 2026-12-15 20:46 WIB = 13:46 UTC -> 01.00 WIB besok = 18:00 UTC hari ini.
    const dari = new Date('2026-12-15T13:46:00.000Z');
    expect(jadwalHarianBerikutnya(dari).toISOString()).toBe('2026-12-15T18:00:00.000Z');
    // 00:30 WIB (17:30 UTC) -> 01.00 WIB hari yang sama.
    const dini = new Date('2026-12-15T17:30:00.000Z');
    expect(jadwalHarianBerikutnya(dini).toISOString()).toBe('2026-12-15T18:00:00.000Z');
    // Tepat 01.00 WIB -> besoknya.
    const tepat = new Date('2026-12-15T18:00:00.000Z');
    expect(jadwalHarianBerikutnya(tepat).toISOString()).toBe('2026-12-16T18:00:00.000Z');
  });
});

describe('keputusanCekOtomatis (gerbang + belum terkonfigurasi)', () => {
  const dasar = {
    dimatikan: false,
    mode: 'otomatis' as const,
    terkonfigurasi: true,
    gerbangLolos: true,
  };

  test('semua syarat terpenuhi -> jalan', () => {
    expect(keputusanCekOtomatis(dasar)).toBe('jalan');
  });

  test('belum terkonfigurasi (secret kosong) -> menunggu, tidak menerapkan', () => {
    expect(keputusanCekOtomatis({ ...dasar, terkonfigurasi: false }))
      .toBe('menunggu-konfigurasi');
    // Konfigurasi dicek sebelum gerbang: dua-duanya belum -> konfigurasi dulu.
    expect(keputusanCekOtomatis({ ...dasar, terkonfigurasi: false, gerbangLolos: false }))
      .toBe('menunggu-konfigurasi');
  });

  test('gerbang manual awal belum lolos -> menunggu-gerbang', () => {
    expect(keputusanCekOtomatis({ ...dasar, gerbangLolos: false }))
      .toBe('menunggu-gerbang');
  });

  test('saklar Manual dan env mati menang atas semuanya', () => {
    expect(keputusanCekOtomatis({ ...dasar, mode: 'manual' })).toBe('manual');
    expect(keputusanCekOtomatis({ ...dasar, dimatikan: true })).toBe('dimatikan');
    expect(keputusanCekOtomatis({
      dimatikan: true, mode: 'manual', terkonfigurasi: false, gerbangLolos: false,
    })).toBe('dimatikan');
  });
});

describe('perluSinkron (versi)', () => {
  test('versi lebih baru / belum diketahui / paksa', () => {
    expect(perluSinkron(5, 4, false)).toBe(true);
    expect(perluSinkron(5, 5, false)).toBe(false);
    expect(perluSinkron(5, 6, false)).toBe(false);
    expect(perluSinkron(5, null, false)).toBe(true);
    expect(perluSinkron(5, 5, true)).toBe(true);
    expect(perluSinkron(0, null, false)).toBe(true);
  });
});

describe('jumlahBarisGagal + statusDariLaporan (sebagian)', () => {
  test('bersih -> berhasil', () => {
    expect(jumlahBarisGagal(laporan())).toBe(0);
    expect(statusDariLaporan(laporan())).toBe('berhasil');
  });

  test('gagal dari hitungan maupun daftar errors -> sebagian', () => {
    const dariHitungan = laporan({
      counts: { murid: { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 2 } },
    });
    expect(jumlahBarisGagal(dariHitungan)).toBe(2);
    expect(statusDariLaporan(dariHitungan)).toBe('sebagian');

    const dariErrors = laporan({
      errors: [{ entitas: 'guru', kunci: 'x', pesan: 'profil gagal diambil' }],
    });
    expect(jumlahBarisGagal(dariErrors)).toBe(1);
    expect(statusDariLaporan(dariErrors)).toBe('sebagian');
  });

  test('run gagal -> gagal', () => {
    expect(statusDariLaporan(laporan({ status: 'gagal' }))).toBe('gagal');
  });
});

describe('parseVersiPusat', () => {
  test('bentuk kontrak {version, changed_at}', () => {
    expect(parseVersiPusat({ version: 42, changed_at: '2026-12-15T20:00:00Z' }))
      .toEqual({ version: 42, changedAt: '2026-12-15T20:00:00Z' });
    expect(parseVersiPusat({ version: '7' })).toEqual({ version: 7, changedAt: null });
    expect(parseVersiPusat({ version: 0 })).toEqual({ version: 0, changedAt: null });
  });

  test('bentuk tidak dikenal -> null', () => {
    expect(parseVersiPusat(null)).toBeNull();
    expect(parseVersiPusat({})).toBeNull();
    expect(parseVersiPusat({ version: -1 })).toBeNull();
    expect(parseVersiPusat({ version: 1.5 })).toBeNull();
    expect(parseVersiPusat({ version: 'abc' })).toBeNull();
  });
});

describe('buatPayloadLaporanStatus', () => {
  test('bentuk kontrak sync-status', () => {
    expect(buatPayloadLaporanStatus({
      version: 9, status: 'sebagian', failedRows: 3,
      message: 'sebagian', durationMs: 1234.6, trigger: 'ketukan',
    })).toEqual({
      version: 9, status: 'sebagian', failed_rows: 3,
      message: 'sebagian', duration_ms: 1235, trigger: 'ketukan',
    });
  });
});

describe('tanda tangan ketukan', () => {
  const secret = 'secret-uji';
  const body = '{"version":9}';
  const tanda = createHmac('sha256', secret).update(body, 'utf8').digest('hex');

  test('HMAC-SHA256 hex body mentah, boleh berawalan sha256=', () => {
    expect(tandaTanganKetukanValid(body, tanda, secret)).toBe(true);
    expect(tandaTanganKetukanValid(body, `sha256=${tanda}`, secret)).toBe(true);
    expect(tandaTanganKetukanValid(body, tanda.toUpperCase(), secret)).toBe(true);
  });

  test('salah/kosong/body beda ditolak', () => {
    expect(tandaTanganKetukanValid(body, '0'.repeat(64), secret)).toBe(false);
    expect(tandaTanganKetukanValid(body, null, secret)).toBe(false);
    expect(tandaTanganKetukanValid(body, '', secret)).toBe(false);
    expect(tandaTanganKetukanValid('{"version":10}', tanda, secret)).toBe(false);
  });

  test('secret kosong menerima sebagai sinyal', () => {
    expect(tandaTanganKetukanValid(body, null, '')).toBe(true);
    expect(tandaTanganKetukanValid('', 'apa pun', '')).toBe(true);
  });

  test('terimaKetukanSync: 202 + minta cek, 401 tanpa minta', () => {
    const diminta: string[] = [];
    const minta = async (trigger: string) => { diminta.push(trigger); };
    const ok = terimaKetukanSync(body, `sha256=${tanda}`, { GEZYLOGIN_WEBHOOK_SECRET: secret }, minta as any);
    expect(ok.status).toBe(202);
    expect(ok.diterima).toBe(true);
    expect(diminta).toEqual(['ketukan']);

    const ditolak = terimaKetukanSync(body, 'salah', { GEZYLOGIN_WEBHOOK_SECRET: secret }, minta as any);
    expect(ditolak.status).toBe(401);
    expect(ditolak.diterima).toBe(false);
    expect(diminta).toEqual(['ketukan']);

    const tanpaSecret = terimaKetukanSync(body, null, {}, minta as any);
    expect(tanpaSecret.status).toBe(202);
    expect(diminta).toEqual(['ketukan', 'ketukan']);
  });
});

describe('ambilVersiPusat (token kedaluwarsa diminta ulang sekali)', () => {
  const cfg = {
    baseUrl: 'https://pusat.contoh',
    clientId: 'gezytu',
    clientSecret: 'secret-uji',
    fetchTimeoutMs: 15_000,
  };

  test('401 sekali -> token baru -> versi terbaca', async () => {
    let tokenDiminta = 0;
    const fetchFn = (async (url: string, init: any) => {
      if (String(url).endsWith('/oauth/token')) {
        tokenDiminta++;
        return Response.json({ access_token: `token-${tokenDiminta}` });
      }
      const auth = init.headers.Authorization;
      if (auth === 'Bearer token-1') {
        return Response.json({ error: 'token kedaluwarsa' }, { status: 401 });
      }
      return Response.json({ version: 12, changed_at: '2026-12-15T20:00:00Z' });
    }) as any;
    const hasil = await ambilVersiPusat(cfg, fetchFn);
    expect(hasil.version).toBe(12);
    expect(hasil.token).toBe('token-2');
    expect(tokenDiminta).toBe(2);
  });

  test('401 dua kali -> gagal, tidak berputar', async () => {
    let tokenDiminta = 0;
    const fetchFn = (async (url: string) => {
      if (String(url).endsWith('/oauth/token')) {
        tokenDiminta++;
        return Response.json({ access_token: `token-${tokenDiminta}` });
      }
      return Response.json({ error: 'ditolak' }, { status: 401 });
    }) as any;
    await expect(ambilVersiPusat(cfg, fetchFn)).rejects.toThrow('401');
    expect(tokenDiminta).toBe(2);
  });
});

describe('sisaJedaSinkronMs', () => {
  test('jeda minimum 30 detik antar sinkronisasi otomatis', () => {
    expect(sisaJedaSinkronMs(null, 100_000)).toBe(0);
    expect(sisaJedaSinkronMs(100_000, 100_000)).toBe(JEDA_MINIMUM_SINKRON_MS);
    expect(sisaJedaSinkronMs(100_000, 115_000)).toBe(15_000);
    expect(sisaJedaSinkronMs(100_000, 130_000)).toBe(0);
    expect(sisaJedaSinkronMs(100_000, 999_000)).toBe(0);
  });
});

describe('buatAntreanCek (coalesce)', () => {
  test('ketukan saat berjalan digabung jadi satu cek ulang, paksa terbawa', async () => {
    const panggilan: { trigger: string; paksa: boolean }[] = [];
    let lepasPertama: (() => void) | null = null;
    const antrean = buatAntreanCek(async (trigger, paksa) => {
      panggilan.push({ trigger, paksa });
      if (panggilan.length === 1) {
        await new Promise<void>((resolve) => { lepasPertama = resolve; });
      }
      return 'selesai';
    });
    const selesai = antrean.minta('ketukan');
    void antrean.minta('ketukan');
    void antrean.minta('ketukan');
    void antrean.minta('harian', true);
    lepasPertama!();
    await selesai;
    expect(panggilan).toEqual([
      { trigger: 'ketukan', paksa: false },
      { trigger: 'harian', paksa: true },
    ]);
  });

  test('sibuk menjadwalkan cek ulang, tidak berputar', async () => {
    const panggilan: string[] = [];
    const terjadwal: { fn: () => void; ms: number }[] = [];
    let sibuk = true;
    const antrean = buatAntreanCek(
      async (trigger) => {
        panggilan.push(trigger);
        return sibuk ? 'sibuk' : 'selesai';
      },
      (fn, ms) => { terjadwal.push({ fn, ms }); },
    );
    await antrean.minta('berkala');
    expect(panggilan).toEqual(['berkala']);
    expect(terjadwal.length).toBe(1);
    expect(terjadwal[0].ms).toBe(JEDA_MINIMUM_SINKRON_MS);
    sibuk = false;
    terjadwal[0].fn();
    // Beri kesempatan putaran terjadwal selesai.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panggilan).toEqual(['berkala', 'berkala']);
  });
});

describe('jalur terapkan yang dipakai ulang (flag Kepsek + hilang dari pusat)', () => {
  const sumberSync = readFileSync(new URL('../src/sync.ts', import.meta.url), 'utf8');

  test('upsert pengguna tidak pernah menulis kolom kepsek', () => {
    const updateUsers = sumberSync.match(/UPDATE users SET[^']*/g) ?? [];
    expect(updateUsers.length).toBeGreaterThan(0);
    for (const sql of updateUsers) {
      expect(sql).not.toContain('kepsek');
    }
    const insertUsers = sumberSync.match(/INSERT INTO users \([^)]*\)/g) ?? [];
    for (const sql of insertUsers) {
      expect(sql).not.toContain('kepsek');
    }
  });

  test('tidak ada DELETE data master berriwayat; yang hilang dinonaktifkan', () => {
    expect(sumberSync).not.toMatch(/DELETE FROM (users|murid|kelas|ortu_murid|penugasan)\b/);
    expect(sumberSync).toContain("UPDATE murid SET aktif = 0");
    expect(sumberSync).toContain("UPDATE kelas SET aktif = 0");
    expect(sumberSync).toContain("UPDATE users SET aktif = 0");
  });
});
