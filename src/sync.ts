// Sinkronisasi data master GezyLogin -> GezyTU (0.1.0).
//
// Pola GezyPiket: token client_credentials (scope directory:read),
// tarik data master lewat Directory API, upsert lokal. SATU ARAH
// pusat -> lokal; tidak ada tulisan apa pun ke GezyLogin.
//
// Sumber Directory API:
//   guru   : /teachers (penugasan) + wali kelas di /classes +
//            guru wali di /mentor-assignments, profil per orang
//            lewat /users/:sub (peran tu terbaca dari profil)
//   staf TU: dicoba dari /staff bila pusat menyediakannya; selain
//            itu akun TU lahir JIT saat login SSO pertama dan
//            tersinkron bila profilnya muncul lewat jalur di atas
//   murid  : /student-enrollments periode aktif + daftar siswa per
//            kelas + profil per murid (NIS/NISN, orang tua)
//   ortu   : parents[] di profil murid, lalu profil ortu per orang
//   kelas + penugasan: /classes dan baris /teachers yang memuat
//            mapel/kelas (seperlunya — field tidak ada, tidak ditebak)
//
// Yang TIDAK PERNAH disentuh sync (data kerja): surat masuk/keluar,
// disposisi, templat, arsip, permintaan surat, penomoran, kata sandi
// lokal pengguna lama, flag kepsek lokal. Murid/ortu/kelas yang
// hilang dari pusat dinonaktifkan, TIDAK dihapus. Guru/TU yang tidak
// terlihat Directory (tanpa penugasan/wali) tidak dinonaktifkan —
// dilaporkan sebagai catatan, karena endpoint guru hanya memuat
// yang berpenugasan; menonaktifkannya akan mengunci staf TU yang
// memang tidak mengajar. Admin lokal murni tidak disentuh; akun
// admin pusat yang belum ada lokal tidak dibuat otomatis (tautkan
// manual di Admin > Tautan SSO, sejalan aturan SSO tanpa JIT admin).
//
// Simulasi (dry-run) memakai jalur keputusan yang sama persis dengan
// terapkan, hanya tanpa menulis data master (baris riwayat sync_runs
// tetap dicatat). Sync berjalan di latar belakang; anti dobel lewat
// baris sync_runs berstatus berjalan + janji latar belakang.

import { randomBytes } from 'node:crypto';
import { q, q1, type Row } from './db';
import { hashPassword, logAktivitas } from './auth';
import { ssoConfig, type PeranLokal } from './sso';
import { parseNamaSekolahPusat, parseTeksFooterPusat, terapkanNamaSekolahPusat } from './sekolah';

// ---------------------------------------------------------------------------
// Konfigurasi
// ---------------------------------------------------------------------------

export interface DirectoryConfig {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchTimeoutMs: number;
}

export function directoryConfig(
  env: Record<string, string | undefined> = process.env,
): DirectoryConfig {
  const sso = ssoConfig(env);
  return {
    baseUrl: sso.baseUrl,
    clientId: sso.clientId,
    // Secret TIDAK PERNAH punya bawaan dan tidak pernah dicatat di log.
    // Dibuat di Panel Admin GezyLogin -> Klien Aplikasi -> GezyTU:
    // jadikan klien confidential, buat client_secret, salin ke .env
    // GezyTU sebagai GEZYLOGIN_CLIENT_SECRET, lalu restart.
    clientSecret: env.GEZYLOGIN_CLIENT_SECRET ?? '',
    fetchTimeoutMs:
      Number(env.GEZYLOGIN_FETCH_TIMEOUT_MS) > 0
        ? Number(env.GEZYLOGIN_FETCH_TIMEOUT_MS)
        : 15_000,
  };
}

export function syncConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return directoryConfig(env).clientSecret.length > 0;
}

export class SyncError extends Error {
  /** Status HTTP Directory bila penolakan datang dari pusat (mis. 401 token kedaluwarsa). */
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'SyncError';
    this.status = status;
  }
}

type FetchFn = typeof fetch;

function isTimeoutError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
}

// Diekspor untuk pengalih aplikasi header (src/aplikasi.ts): pola
// token client_credentials yang sama persis dengan sinkronisasi.
export async function requestToken(cfg: DirectoryConfig, fetchFn: FetchFn): Promise<string> {
  if (!cfg.clientSecret) {
    throw new SyncError(
      'Sinkronisasi belum dikonfigurasi: GEZYLOGIN_CLIENT_SECRET kosong. ' +
        'Di Panel Admin GezyLogin -> Klien Aplikasi -> GezyTU, jadikan klien confidential ' +
        'dan buat client_secret, salin ke .env GezyTU, lalu restart layanan gezytu.',
    );
  }
  let res: Response;
  try {
    res = await fetchFn(`${cfg.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        scope: 'directory:read',
      }),
      signal: AbortSignal.timeout(cfg.fetchTimeoutMs),
    });
  } catch (e) {
    throw new SyncError(
      isTimeoutError(e)
        ? `GezyLogin tidak menjawab dalam ${Math.round(cfg.fetchTimeoutMs / 1000)} detik saat meminta token Directory. Coba lagi sebentar lagi.`
        : 'GezyLogin tidak bisa dihubungi. Periksa koneksi dan GEZYLOGIN_BASE_URL, lalu coba lagi.',
    );
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok || !body?.access_token) {
    throw new SyncError(
      'GezyLogin menolak kredensial Directory (client_id/secret tidak cocok atau klien bukan confidential). ' +
        'Periksa GEZYLOGIN_CLIENT_SECRET dan jenis klien GezyTU di Panel Admin GezyLogin.',
    );
  }
  return String(body.access_token);
}

export async function directoryGet(
  cfg: DirectoryConfig,
  token: string,
  path: string,
  fetchFn: FetchFn,
): Promise<any> {
  let res: Response;
  try {
    res = await fetchFn(`${cfg.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(cfg.fetchTimeoutMs),
    });
  } catch (e) {
    throw new SyncError(
      isTimeoutError(e)
        ? `Directory API tidak menjawab dalam ${Math.round(cfg.fetchTimeoutMs / 1000)} detik untuk ${path}.`
        : `Directory API tidak bisa dihubungi untuk ${path}.`,
    );
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok) {
    throw new SyncError(`Directory API menolak ${path}: ${res.status} ${body?.error ?? ''}`.trim(), res.status);
  }
  return body;
}

/** Jalankan fn per item dengan batas konkurensi, urutan hasil dipertahankan. */
async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Pemetaan murni (diuji unit di tests/sync.test.ts)
// ---------------------------------------------------------------------------

const ROMAWI: Record<string, number> = {
  I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9,
  X: 10, XI: 11, XII: 12,
};

/** Normalisasi nama/kode kelas ke kode kanonis pusat "7.1". */
export function normalizeClassCode(nama: string | null | undefined): string | null {
  const s = String(nama ?? '').trim().toUpperCase().replace(/^KELAS\s+/, '');
  const m = s.match(/^(\d{1,2}|[IVX]{1,4})[.\-/ ](\d{1,2})$/);
  if (!m) return null;
  const tingkat = /^\d+$/.test(m[1]) ? Number(m[1]) : ROMAWI[m[1]];
  const rombel = Number(m[2]);
  if (!tingkat || !rombel) return null;
  return `${tingkat}.${rombel}`;
}

/** Peran lokal staf dari peran pusat; null bila bukan staf/admin. */
export function peranStafDariRoles(roles: string[]): PeranLokal | null {
  if (roles.includes('admin') || roles.includes('superadmin')) return 'ADMIN';
  if (roles.includes('tu')) return 'TU';
  if (roles.includes('guru')) return 'GURU';
  return null;
}

/** Bentuk-bentuk NIS yang dianggap sama untuk pencocokan murid lama. */
export function nisMatchKeys(nis: string | null | undefined): string[] {
  const v = String(nis ?? '').trim();
  if (!v) return [];
  const keys = new Set<string>([v]);
  if (/^\d+$/.test(v)) {
    const stripped = v.replace(/^0+/, '');
    if (stripped) keys.add(stripped);
  }
  return [...keys];
}

export interface DirectoryPeriod {
  id: number;
  academic_year: string;
  semester: string;
}

export interface DirectoryClass {
  id: number;
  period_id: number;
  code: string;
  name: string;
  status?: string;
  wali?: { sub: string; name: string; username: string; phone?: string | null } | null;
}

export interface DirectoryProfile {
  sub: string;
  name: string;
  username: string;
  roles: string[];
  status?: string;
  phone?: string | null;
  jenis_kelamin?: string | null;
  identities?: { type: string; value: string }[];
  parents?: { sub: string; name: string; username: string; relation: string | null; phone?: string | null; jenis_kelamin?: string | null }[];
}

/** Phone pusat menang bila field-nya ada; field tidak ada -> lokal dipertahankan. */
export function phoneDariPusat(
  profile: DirectoryProfile,
  phoneLokal: string | null | undefined,
): string | null {
  if (!Object.prototype.hasOwnProperty.call(profile, 'phone')) {
    return phoneLokal ?? null;
  }
  const v = String(profile.phone ?? '').trim().slice(0, 32);
  return v || null;
}

export function jenisKelaminDariPusat(
  profile: DirectoryProfile,
  jkLokal: string | null | undefined,
): 'L' | 'P' | null {
  if (!Object.prototype.hasOwnProperty.call(profile, 'jenis_kelamin')) {
    return jkLokal === 'L' || jkLokal === 'P' ? jkLokal : null;
  }
  const v = String(profile.jenis_kelamin ?? '').trim().toUpperCase();
  return v === 'L' || v === 'P' ? v : null;
}

export type EntityCounts = { dibuat: number; diperbarui: number; dilewati: number; gagal: number };
export type SyncCounts = Record<string, EntityCounts>;
export interface SyncErrorEntry { entitas: string; kunci: string; pesan: string }
export interface SyncReport {
  mode: 'simulasi' | 'terapkan';
  status: 'selesai' | 'gagal';
  counts: SyncCounts;
  errors: SyncErrorEntry[];
  catatan: string[];
  runId: number | null;
  /** Durasi jalan sinkronisasi (0.2.0, untuk laporan status ke pusat). */
  durasiMs: number;
}

export const SYNC_GROUPS = ['periode', 'kelas', 'guru', 'tu', 'murid', 'ortu', 'penugasan', 'relasi'] as const;

function emptyCounts(): SyncCounts {
  const c: SyncCounts = {};
  for (const g of SYNC_GROUPS) c[g] = { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 };
  return c;
}

function bump(counts: SyncCounts, entitas: string, field: keyof EntityCounts) {
  counts[entitas] ??= { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 };
  counts[entitas][field] += 1;
}

// ---------------------------------------------------------------------------
// Konteks penerapan: snapshot lokal + penulisan baris-per-baris.
// Simulasi memakai keputusan yang sama; id baris baru virtual negatif.
// ---------------------------------------------------------------------------

interface Ctx {
  write: boolean;
  counts: SyncCounts;
  errors: SyncErrorEntry[];
  catatan: string[];
  users: Row[];
  kelas: Row[];
  murid: Row[];
  relasi: Row[];
  penugasan: Row[];
  matchedUserIds: Set<number>;
  matchedMuridIds: Set<number>;
  matchedKelasIds: Set<number>;
  virtualId: number;
  passwordHash: string | null;
}

async function insertRow(ctx: Ctx, sql: string, params: any[]): Promise<number> {
  if (!ctx.write) return ctx.virtualId--;
  const r: any = await q(sql, params);
  return Number(r.insertId);
}

async function updateRow(ctx: Ctx, sql: string, params: any[]): Promise<void> {
  if (ctx.write) await q(sql, params);
}

async function hashSandiAcak(ctx: Ctx): Promise<string> {
  // Satu hash per jalan sync untuk semua akun baru: kata sandinya acak
  // dan tidak pernah ditampilkan — akun masuk lewat SSO.
  if (!ctx.passwordHash) {
    ctx.passwordHash = await hashPassword(`sso-sync:${randomBytes(32).toString('hex')}`);
  }
  return ctx.passwordHash;
}

function identityValue(p: DirectoryProfile, type: string): string | null {
  const v = p.identities?.find((i) => i.type === type)?.value;
  return v ? String(v).trim() || null : null;
}

/**
 * Upsert satu pengguna lokal dari profil pusat. Baris lokal ber-peran
 * lain dengan username/sub sama adalah konflik, tidak diambil alih.
 * Flag kepsek lokal tidak pernah disentuh.
 */
async function upsertUser(
  ctx: Ctx,
  grup: string,
  profile: DirectoryProfile,
  peranTarget: PeranLokal,
): Promise<Row | null> {
  const sub = String(profile.sub);
  const aktifPusat = profile.status !== 'nonaktif';
  let row =
    ctx.users.find((u) => u.gezylogin_sub === sub) ??
    ctx.users.find((u) => u.username === profile.username) ??
    null;

  if (row && row.gezylogin_sub && row.gezylogin_sub !== sub) {
    ctx.errors.push({
      entitas: grup, kunci: profile.username,
      pesan: `Username ${profile.username} di GezyTU sudah tertaut ke akun GezyLogin lain (${row.nama}). Tidak diubah — betulkan dulu tautannya di Admin > Tautan SSO.`,
    });
    bump(ctx.counts, grup, 'gagal');
    return null;
  }
  if (row && row.peran !== peranTarget) {
    ctx.errors.push({
      entitas: grup, kunci: profile.username,
      pesan: `Username ${profile.username} di GezyTU berperan ${row.peran}, sedangkan di pusat berperan ${profile.roles.join(', ') || '—'}. Tidak diambil alih — betulkan peran di salah satu sisi.`,
    });
    bump(ctx.counts, grup, 'gagal');
    return null;
  }

  if (!row) {
    if (!aktifPusat) {
      bump(ctx.counts, grup, 'dilewati');
      return null;
    }
    if (peranTarget === 'ADMIN') {
      // Sejalan aturan SSO: akun admin tidak dibuat otomatis.
      bump(ctx.counts, grup, 'dilewati');
      ctx.catatan.push(
        `Admin pusat ${profile.name} (${profile.username}) belum ada di GezyTU dan tidak dibuat otomatis — buat akun admin lokal lalu tautkan di Admin > Tautan SSO, atau login SSO sekali agar masuk antrean pending.`,
      );
      return null;
    }
    const id = await insertRow(
      ctx,
      'INSERT INTO users (username, password_hash, nama, peran, aktif, harus_ganti_sandi, gezylogin_sub, phone, jenis_kelamin) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?)',
      [profile.username, ctx.write ? await hashSandiAcak(ctx) : 'simulasi', profile.name, peranTarget, sub, phoneDariPusat(profile, null), jenisKelaminDariPusat(profile, null)],
    );
    row = {
      id, username: profile.username, nama: profile.name, peran: peranTarget,
      kepsek: 0, aktif: 1, harus_ganti_sandi: 0, gezylogin_sub: sub,
      phone: phoneDariPusat(profile, null),
      jenis_kelamin: jenisKelaminDariPusat(profile, null),
    };
    ctx.users.push(row);
    ctx.matchedUserIds.add(id);
    bump(ctx.counts, grup, 'dibuat');
    return row;
  }

  ctx.matchedUserIds.add(row.id);
  const aktifBaru = aktifPusat ? 1 : 0;
  let usernameBaru = row.username;
  if (row.username !== profile.username) {
    const pemilik = ctx.users.find((u) => u.username === profile.username && u.id !== row!.id);
    if (pemilik) {
      ctx.errors.push({
        entitas: grup, kunci: profile.username,
        pesan: `Username pusat ${profile.username} sudah dipakai pengguna GezyTU lain (${pemilik.nama}). Username lokal dipertahankan ${row.username}.`,
      });
      bump(ctx.counts, grup, 'gagal');
    } else {
      usernameBaru = profile.username;
    }
  }
  const phoneBaru = phoneDariPusat(profile, row.phone);
  const jkBaru = jenisKelaminDariPusat(profile, row.jenis_kelamin);
  const berubah =
    row.nama !== profile.name ||
    row.aktif !== aktifBaru ||
    row.gezylogin_sub !== sub ||
    row.username !== usernameBaru ||
    (row.phone ?? null) !== phoneBaru ||
    (row.jenis_kelamin ?? null) !== jkBaru;
  if (!berubah) {
    bump(ctx.counts, grup, 'dilewati');
    return row;
  }
  await updateRow(
    ctx,
    'UPDATE users SET nama = ?, aktif = ?, gezylogin_sub = ?, username = ?, phone = ?, jenis_kelamin = ? WHERE id = ?',
    [profile.name, aktifBaru, sub, usernameBaru, phoneBaru, jkBaru, row.id],
  );
  const wasAktif = row.aktif;
  row.nama = profile.name;
  row.aktif = aktifBaru;
  row.gezylogin_sub = sub;
  row.username = usernameBaru;
  row.phone = phoneBaru;
  row.jenis_kelamin = jkBaru;
  if (wasAktif && !aktifBaru && ctx.write && row.id > 0) {
    await q('DELETE FROM sessions WHERE user_id = ?', [row.id]);
  }
  bump(ctx.counts, grup, 'diperbarui');
  return row;
}

async function fetchProfiles(
  cfg: DirectoryConfig,
  token: string,
  fetchFn: FetchFn,
  subs: string[],
  grup: string,
  errors: SyncErrorEntry[],
  fallback: Map<string, DirectoryProfile>,
): Promise<Map<string, DirectoryProfile>> {
  const hasil = new Map<string, DirectoryProfile>();
  const rows = await mapPool(subs, 10, async (sub) => {
    try {
      const res = await directoryGet(cfg, token, `/api/directory/users/${sub}`, fetchFn);
      return { sub, profile: res.user as DirectoryProfile };
    } catch (e) {
      errors.push({
        entitas: grup, kunci: fallback.get(sub)?.username ?? sub,
        pesan: `Profil ${fallback.get(sub)?.name ?? sub} tidak bisa diambil dari Directory (${e instanceof Error ? e.message : 'gagal'}). Data daftar dipakai apa adanya; status/peran mungkin belum mutakhir.`,
      });
      return { sub, profile: fallback.get(sub) ?? null };
    }
  });
  for (const r of rows) if (r.profile) hasil.set(r.sub, r.profile);
  return hasil;
}

// ---------------------------------------------------------------------------
// Menjalankan sync
// ---------------------------------------------------------------------------

export interface RunSyncOpts {
  mode: 'simulasi' | 'terapkan';
  triggeredBy: { id: number; nama: string } | null;
  fetchFn?: FetchFn;
  env?: Record<string, string | undefined>;
  /**
   * Dipanggil sesudah laporan tercatat di sync_runs (0.2.0: pencatatan
   * keadaan sinkronisasi otomatis + laporan status manual ke pusat).
   * Best effort — kegagalannya tidak menggagalkan sinkronisasi.
   */
  onSelesai?: (report: SyncReport) => Promise<void>;
}

const STALE_RUN_MS = 15 * 60 * 1000;

export async function failStaleRuns(now = Date.now()): Promise<number> {
  const stale = await q<Row>("SELECT id, started_at FROM sync_runs WHERE status = 'berjalan'");
  let n = 0;
  for (const run of stale) {
    if (new Date(run.started_at).getTime() < now - STALE_RUN_MS) {
      await q(
        "UPDATE sync_runs SET status = 'gagal', finished_at = NOW(), errors = ? WHERE id = ?",
        [JSON.stringify([{ entitas: 'sync', kunci: String(run.id), pesan: 'Sinkronisasi macet (tidak selesai dalam 15 menit, kemungkinan aplikasi restart di tengah jalan) dan ditandai gagal. Data yang sudah tertulis sebelum macet tetap ada; jalankan sinkronisasi lagi untuk melengkapinya.' }]), run.id],
      );
      n++;
    }
  }
  return n;
}

export async function getRunningRun(): Promise<Row | null> {
  return q1<Row>("SELECT * FROM sync_runs WHERE status = 'berjalan' ORDER BY id DESC LIMIT 1");
}

export async function listSyncRuns(limit = 10): Promise<Row[]> {
  const rows = await q<Row>('SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?', [limit]);
  return rows.map((r) => ({
    ...r,
    counts: typeof r.counts === 'string' ? JSON.parse(r.counts) : r.counts,
    errors: typeof r.errors === 'string' ? JSON.parse(r.errors) : r.errors,
    catatan: typeof r.catatan === 'string' ? JSON.parse(r.catatan) : r.catatan,
  }));
}

let backgroundPromise: Promise<SyncReport> | null = null;

export async function whenSyncDone(): Promise<SyncReport | null> {
  return backgroundPromise ? backgroundPromise.catch(() => null) : null;
}

/** Mulai sync di latar belakang; langsung kembali dengan runId. Anti dobel. */
export async function startSync(
  opts: RunSyncOpts,
): Promise<{ started: boolean; runId: number | null }> {
  await failStaleRuns();
  const running = await getRunningRun();
  if (running || backgroundPromise) {
    return { started: false, runId: running?.id ?? null };
  }
  const r: any = await q(
    "INSERT INTO sync_runs (mode, status, started_by) VALUES (?, 'berjalan', ?)",
    [opts.mode, opts.triggeredBy?.id ?? null],
  );
  const runId = Number(r.insertId);
  const promise = executeSync(opts, runId);
  backgroundPromise = promise;
  promise
    .catch(async (e) => {
      try {
        await q(
          "UPDATE sync_runs SET status = 'gagal', finished_at = NOW(), errors = ? WHERE id = ?",
          [JSON.stringify([{ entitas: 'sync', kunci: String(runId), pesan: `Sinkronisasi latar belakang gagal: ${e instanceof Error ? e.message : 'kesalahan tidak dikenal'}.` }]), runId],
        );
      } catch { /* run macet akan ditandai failStaleRuns */ }
    })
    .finally(() => {
      if (backgroundPromise === promise) backgroundPromise = null;
    });
  return { started: true, runId };
}

/** Jalankan sync dan tunggu selesai (dipakai tes). */
export async function runSync(opts: RunSyncOpts): Promise<SyncReport> {
  const r: any = await q(
    "INSERT INTO sync_runs (mode, status, started_by) VALUES (?, 'berjalan', ?)",
    [opts.mode, opts.triggeredBy?.id ?? null],
  );
  return executeSync(opts, Number(r.insertId));
}

async function executeSync(opts: RunSyncOpts, runId: number): Promise<SyncReport> {
  const cfg = directoryConfig(opts.env);
  const fetchFn = opts.fetchFn ?? fetch;
  const write = opts.mode === 'terapkan';
  const counts = emptyCounts();
  const errors: SyncErrorEntry[] = [];
  const catatan: string[] = [];
  const mulaiMs = Date.now();

  const finish = async (status: 'selesai' | 'gagal'): Promise<SyncReport> => {
    await q(
      'UPDATE sync_runs SET status = ?, counts = ?, errors = ?, catatan = ?, finished_at = NOW() WHERE id = ?',
      [status, JSON.stringify(counts), JSON.stringify(errors.slice(0, 500)), JSON.stringify(catatan), runId],
    );
    if (opts.triggeredBy) {
      await logAktivitas(opts.triggeredBy.id, `sinkronisasi_${opts.mode}`, 'sync_runs', runId, null, {
        status, counts,
      });
    }
    const report: SyncReport = {
      mode: opts.mode, status, counts, errors, catatan, runId,
      durasiMs: Date.now() - mulaiMs,
    };
    if (opts.onSelesai) {
      try {
        await opts.onSelesai(report);
      } catch (e) {
        console.error('Pencatatan sesudah sinkronisasi gagal:', e);
      }
    }
    return report;
  };

  try {
    const token = await requestToken(cfg, fetchFn);

    // Nama sekolah + teks footer pusat: kegagalan tidak menggagalkan
    // sinkronisasi data master.
    try {
      const dataSekolah = await directoryGet(cfg, token, '/api/directory/school', fetchFn);
      const namaPusat = parseNamaSekolahPusat(dataSekolah);
      const footerPusat = parseTeksFooterPusat(dataSekolah);
      if (!namaPusat && !footerPusat) {
        catatan.push('Nama sekolah + teks footer pusat kosong/tidak dikenal dari GezyLogin; nilai terakhir tersimpan (atau bawaan) tetap tampil.');
      } else if (write) {
        const hasil = await terapkanNamaSekolahPusat(dataSekolah);
        catatan.push(
          `Nama sekolah pusat: ${namaPusat ?? '(tetap)'}; teks footer pusat: ${footerPusat ?? '(tetap)'}` +
          (hasil.tersimpan ? ' (tersimpan sebagai cache lokal; kop surat memakai nama pusat ini).' : ' (cache lokal gagal disimpan; nilai tampil sampai aplikasi restart).'),
        );
      } else {
        catatan.push(`Nama sekolah pusat: ${namaPusat ?? '(tetap)'}; teks footer pusat: ${footerPusat ?? '(tetap)'} (simulasi: belum disimpan).`);
      }
    } catch {
      catatan.push('Nama sekolah + teks footer pusat belum bisa diambil dari GezyLogin; sinkronisasi data master tetap dilanjutkan dan nilai terakhir tersimpan (atau bawaan) tetap tampil.');
    }

    const { period } = await directoryGet(cfg, token, '/api/directory/periods/active', fetchFn);
    if (!period) {
      errors.push({
        entitas: 'periode', kunci: '-',
        pesan: 'Tidak ada periode aktif di GezyLogin — isi dulu Data Master di Panel Admin GezyLogin.',
      });
      return finish('gagal');
    }
    const periode = period as DirectoryPeriod;

    const [{ classes: dirClasses }, { teachers: dirTeachers }, { mentors: dirMentors }, { enrollments }] =
      await Promise.all([
        directoryGet(cfg, token, `/api/directory/classes?period_id=${periode.id}`, fetchFn),
        directoryGet(cfg, token, `/api/directory/teachers?period_id=${periode.id}`, fetchFn),
        directoryGet(cfg, token, `/api/directory/mentor-assignments?period_id=${periode.id}`, fetchFn),
        directoryGet(cfg, token, `/api/directory/student-enrollments?period_id=${periode.id}`, fetchFn),
      ]);

    // Staf TU: coba daftar staf pusat bila tersedia. Endpoint belum
    // ada (404) bukan kegagalan — dicatat, akun TU lahir lewat JIT SSO.
    let dirStaff: any[] = [];
    try {
      const resStaff = await directoryGet(cfg, token, `/api/directory/staff?period_id=${periode.id}`, fetchFn);
      dirStaff = Array.isArray(resStaff?.staff) ? resStaff.staff
        : Array.isArray(resStaff?.users) ? resStaff.users
        : Array.isArray(resStaff) ? resStaff : [];
      if (!dirStaff.length) {
        catatan.push('Daftar staf TU dari Directory kosong; akun TU dibuat otomatis (JIT) saat staf TU login SSO pertama, lalu tersinkron bila profilnya terlihat.');
      }
    } catch {
      catatan.push('Directory belum menyediakan daftar staf TU (/api/directory/staff); akun TU dibuat otomatis (JIT) saat staf TU login SSO pertama. Guru yang juga berperan tu tetap terbaca dari profilnya.');
    }

    // --- Kumpulkan sub staf: penugasan + wali kelas + guru wali + staf TU ---
    const staffFallback = new Map<string, DirectoryProfile>();
    const tambahFallback = (sub: string, p: DirectoryProfile) => {
      if (sub && !staffFallback.has(sub)) staffFallback.set(sub, p);
    };
    for (const t of dirTeachers as any[]) {
      tambahFallback(String(t.sub), {
        sub: String(t.sub), name: t.name, username: t.username, roles: ['guru'],
        identities: t.nip ? [{ type: 'NIP', value: t.nip }] : [],
        ...('phone' in t ? { phone: t.phone ?? null } : {}),
      });
    }
    for (const s of dirStaff) {
      const sub = String(s.sub ?? s.id ?? '');
      tambahFallback(sub, {
        sub, name: s.name ?? s.nama ?? sub, username: s.username ?? sub, roles: ['tu'],
        ...('phone' in s ? { phone: s.phone ?? null } : {}),
      });
    }
    for (const c of dirClasses as DirectoryClass[]) {
      if (c.wali) {
        tambahFallback(String(c.wali.sub), {
          sub: String(c.wali.sub), name: c.wali.name, username: c.wali.username, roles: ['guru'],
          ...('phone' in c.wali ? { phone: c.wali.phone ?? null } : {}),
        });
      }
    }
    for (const m of dirMentors as any[]) {
      const sub = String(m.mentor_user_id);
      tambahFallback(sub, {
        sub, name: m.mentor_nama ?? sub, username: sub, roles: ['guru'],
        ...('phone' in m ? { phone: m.phone ?? null } : {}),
        ...('mentor_phone' in m ? { phone: m.mentor_phone ?? null } : {}),
      });
    }
    const staffProfiles = await fetchProfiles(
      cfg, token, fetchFn, [...staffFallback.keys()], 'guru', errors, staffFallback,
    );

    // --- Murid: enrolmen aktif menentukan siapa + kelasnya ---
    const activeEnrollments = (enrollments as any[]).filter((e) => !e.left_at);
    const enrollmentByStudent = new Map<number, any>();
    for (const e of activeEnrollments) {
      const sid = Number(e.student_user_id);
      if (enrollmentByStudent.has(sid)) {
        errors.push({
          entitas: 'murid', kunci: String(sid),
          pesan: `Murid pusat ${e.student_nama ?? sid} punya lebih dari satu enrolmen aktif pada periode ini; yang pertama dipakai. Betulkan enrolmennya di GezyLogin.`,
        });
        continue;
      }
      enrollmentByStudent.set(sid, e);
    }
    const classStudentLists = await mapPool(dirClasses as DirectoryClass[], 8, async (c) => {
      try {
        const { students } = await directoryGet(cfg, token, `/api/directory/classes/${c.id}/students`, fetchFn);
        return students as any[];
      } catch (e) {
        errors.push({
          entitas: 'murid', kunci: c.code,
          pesan: `Daftar siswa kelas ${c.name} tidak bisa diambil dari Directory (${e instanceof Error ? e.message : 'gagal'}). Profil enrolmen tetap dipakai.`,
        });
        return [] as any[];
      }
    });
    const studentFallback = new Map<string, DirectoryProfile>();
    for (const rows of classStudentLists) {
      for (const s of rows) {
        if (!studentFallback.has(String(s.sub))) {
          studentFallback.set(String(s.sub), {
            sub: String(s.sub), name: s.name, username: s.username, roles: ['murid'],
            identities: s.nis ? [{ type: 'NIS', value: s.nis }] : [],
            ...('phone' in s ? { phone: s.phone ?? null } : {}),
          });
        }
      }
    }
    for (const e of activeEnrollments) {
      const sub = String(e.student_user_id);
      if (!studentFallback.has(sub)) {
        studentFallback.set(sub, {
          sub, name: e.student_nama ?? sub, username: sub, roles: ['murid'],
          ...('phone' in e ? { phone: e.phone ?? null } : {}),
        });
      }
    }
    const studentSubs = [...enrollmentByStudent.keys()].map(String);
    const studentProfiles = await fetchProfiles(
      cfg, token, fetchFn, studentSubs, 'murid', errors, studentFallback,
    );

    // --- Ortu dari parents[] profil murid ---
    const ortuFallback = new Map<string, DirectoryProfile>();
    const relasiPusat: { ortuSub: string; muridSub: string; hubungan: string }[] = [];
    for (const sub of studentSubs) {
      const p = studentProfiles.get(sub);
      for (const parent of p?.parents ?? []) {
        if (!ortuFallback.has(String(parent.sub))) {
          ortuFallback.set(String(parent.sub), {
            sub: String(parent.sub), name: parent.name, username: parent.username, roles: ['ortu'],
            ...('phone' in parent ? { phone: parent.phone ?? null } : {}),
            ...('jenis_kelamin' in parent ? { jenis_kelamin: parent.jenis_kelamin ?? null } : {}),
          });
        }
        relasiPusat.push({
          ortuSub: String(parent.sub), muridSub: sub,
          hubungan: parent.relation || 'Wali',
        });
      }
    }
    const ortuProfiles = await fetchProfiles(
      cfg, token, fetchFn, [...ortuFallback.keys()], 'ortu', errors, ortuFallback,
    );

    // --- Snapshot lokal ---
    const ctx: Ctx = {
      write, counts, errors, catatan,
      users: await q<Row>('SELECT * FROM users'),
      kelas: await q<Row>('SELECT * FROM kelas'),
      murid: await q<Row>('SELECT * FROM murid'),
      relasi: await q<Row>('SELECT * FROM ortu_murid'),
      penugasan: await q<Row>('SELECT * FROM penugasan'),
      matchedUserIds: new Set(), matchedMuridIds: new Set(), matchedKelasIds: new Set(),
      virtualId: -1, passwordHash: null,
    };

    // 1) Periode aktif -> kunci pengaturan milik sync.
    const periodeKey = JSON.stringify({
      id: periode.id, academic_year: periode.academic_year, semester: periode.semester,
    });
    const periodeLama = await q1<Row>(
      "SELECT nilai FROM pengaturan WHERE kunci = 'sync_periode_aktif'",
    );
    if (periodeLama?.nilai === periodeKey) {
      bump(counts, 'periode', 'dilewati');
    } else {
      if (write) {
        await q(
          "INSERT INTO pengaturan (kunci, nilai) VALUES ('sync_periode_aktif', ?) ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)",
          [periodeKey],
        );
      }
      bump(counts, 'periode', periodeLama ? 'diperbarui' : 'dibuat');
    }

    // 2) Guru + staf TU (peran dari profil pusat).
    const staffLocalBySub = new Map<string, Row>();
    for (const [sub, profile] of staffProfiles) {
      if (profile.username === sub) {
        bump(counts, 'guru', 'gagal');
        errors.push({
          entitas: 'guru', kunci: sub,
          pesan: `Profil staf ${profile.name} tidak bisa diambil dan username aslinya tidak diketahui; dilewati agar tidak membuat akun ber-username id.`,
        });
        continue;
      }
      const peran = peranStafDariRoles(profile.roles ?? []);
      if (!peran) {
        bump(counts, 'guru', 'dilewati');
        catatan.push(`Pengguna pusat ${profile.name} (${profile.username}) tidak berperan guru/tu/admin, dilewati.`);
        continue;
      }
      const grup = peran === 'TU' ? 'tu' : 'guru';
      try {
        const row = await upsertUser(ctx, grup, profile, peran);
        if (row) staffLocalBySub.set(sub, row);
      } catch (e) {
        errors.push({ entitas: grup, kunci: profile.username, pesan: `Gagal menyinkronkan ${profile.name}: ${e instanceof Error ? e.message : 'kesalahan database'}.` });
        bump(counts, grup, 'gagal');
      }
    }

    // 3) Kelas (+ wali bila ditemukan).
    const classLocalByCentral = new Map<number, Row>();
    for (const c of dirClasses as DirectoryClass[]) {
      try {
        let row = ctx.kelas.find((k) => k.central_id === c.id) ?? null;
        if (!row) {
          const candidates = ctx.kelas.filter(
            (k) => k.central_id === null && normalizeClassCode(k.kode) === normalizeClassCode(c.code),
          );
          if (candidates.length === 1) row = candidates[0];
          else if (candidates.length > 1) {
            errors.push({
              entitas: 'kelas', kunci: c.code,
              pesan: `Kelas pusat ${c.name} cocok dengan ${candidates.length} kelas lokal belum tertaut; tidak ditebak. Betulkan data kelas lokal.`,
            });
            bump(counts, 'kelas', 'gagal');
            continue;
          }
        }
        const waliId = c.wali ? staffLocalBySub.get(String(c.wali.sub))?.id ?? null : null;
        const aktifBaru = c.status === 'nonaktif' ? 0 : 1;
        if (!row) {
          const id = await insertRow(
            ctx,
            'INSERT INTO kelas (central_id, kode, nama, tahun_ajaran, wali_kelas_id, aktif) VALUES (?, ?, ?, ?, ?, ?)',
            [c.id, c.code, c.name, periode.academic_year, waliId && waliId > 0 ? waliId : null, aktifBaru],
          );
          row = { id, central_id: c.id, kode: c.code, nama: c.name, tahun_ajaran: periode.academic_year, wali_kelas_id: waliId, aktif: aktifBaru };
          ctx.kelas.push(row);
          bump(counts, 'kelas', 'dibuat');
        } else {
          const berubah =
            row.central_id !== c.id || row.kode !== c.code || row.nama !== c.name ||
            row.tahun_ajaran !== periode.academic_year || row.aktif !== aktifBaru ||
            (waliId !== null && row.wali_kelas_id !== waliId);
          if (!berubah) {
            bump(counts, 'kelas', 'dilewati');
          } else {
            await updateRow(
              ctx,
              'UPDATE kelas SET central_id = ?, kode = ?, nama = ?, tahun_ajaran = ?, aktif = ?, wali_kelas_id = COALESCE(?, wali_kelas_id) WHERE id = ?',
              [c.id, c.code, c.name, periode.academic_year, aktifBaru, waliId && waliId > 0 ? waliId : null, row.id],
            );
            Object.assign(row, { central_id: c.id, kode: c.code, nama: c.name, tahun_ajaran: periode.academic_year, aktif: aktifBaru });
            if (waliId !== null) row.wali_kelas_id = waliId;
            bump(counts, 'kelas', 'diperbarui');
          }
        }
        ctx.matchedKelasIds.add(row.id);
        classLocalByCentral.set(c.id, row);
      } catch (e) {
        errors.push({ entitas: 'kelas', kunci: c.code, pesan: `Gagal menyinkronkan kelas ${c.name}: ${e instanceof Error ? e.message : 'kesalahan database'}.` });
        bump(counts, 'kelas', 'gagal');
      }
    }

    // 4) Penugasan seperlunya: hanya baris /teachers yang memuat
    // mapel dan/atau kelas. Field tidak ada -> tidak ditebak.
    let penugasanTanpaField = 0;
    const penugasanPusatKunci = new Set<string>();
    for (const t of dirTeachers as any[]) {
      const guru = staffLocalBySub.get(String(t.sub));
      const mapel = String(t.mapel ?? t.subject ?? t.subject_name ?? '').trim();
      const kodeKelas = normalizeClassCode(t.class_code ?? t.kelas ?? t.class_name ?? '');
      const kelasRow = kodeKelas
        ? ctx.kelas.find((k) => normalizeClassCode(k.kode) === kodeKelas && ctx.matchedKelasIds.has(k.id))
        : null;
      if (!guru || (!mapel && !kelasRow)) {
        penugasanTanpaField++;
        continue;
      }
      const kunci = `${guru.id}|${kelasRow?.id ?? ''}|${mapel}`;
      penugasanPusatKunci.add(kunci);
      const ada = ctx.penugasan.find(
        (p) => p.guru_id === guru.id && (p.kelas_id ?? null) === (kelasRow?.id ?? null) && p.mapel === mapel,
      );
      if (!ada) {
        const id = await insertRow(
          ctx,
          'INSERT INTO penugasan (guru_id, kelas_id, mapel, aktif) VALUES (?, ?, ?, 1)',
          [guru.id > 0 ? guru.id : null, kelasRow && kelasRow.id > 0 ? kelasRow.id : null, mapel],
        ).catch(() => null);
        if (id === null && write) {
          bump(counts, 'penugasan', 'gagal');
          continue;
        }
        ctx.penugasan.push({ id: id ?? ctx.virtualId--, guru_id: guru.id, kelas_id: kelasRow?.id ?? null, mapel, aktif: 1 });
        bump(counts, 'penugasan', 'dibuat');
      } else if (!ada.aktif) {
        await updateRow(ctx, 'UPDATE penugasan SET aktif = 1 WHERE id = ?', [ada.id]);
        ada.aktif = 1;
        bump(counts, 'penugasan', 'diperbarui');
      } else {
        bump(counts, 'penugasan', 'dilewati');
      }
    }
    if (penugasanTanpaField > 0) {
      catatan.push(`${penugasanTanpaField} baris penugasan guru dari Directory tidak memuat mapel/kelas yang bisa dibaca; penugasan hanya dicatat seperlunya dari field yang tersedia.`);
    }
    // Penugasan lokal aktif yang tidak ada lagi di pusat -> nonaktifkan.
    for (const p of ctx.penugasan) {
      if (!p.aktif) continue;
      const kunci = `${p.guru_id}|${p.kelas_id ?? ''}|${p.mapel}`;
      if (penugasanPusatKunci.size && !penugasanPusatKunci.has(kunci)) {
        await updateRow(ctx, 'UPDATE penugasan SET aktif = 0 WHERE id = ?', [p.id]);
        p.aktif = 0;
        bump(counts, 'penugasan', 'diperbarui');
      }
    }

    // 5) Murid (baris master, bukan akun login — murid ditolak SSO).
    const muridLocalBySub = new Map<string, Row>();
    for (const [sid, e] of enrollmentByStudent) {
      const sub = String(sid);
      const profile = studentProfiles.get(sub);
      const nama = profile?.name ?? e.student_nama ?? sub;
      const nis = identityValue(profile ?? ({} as DirectoryProfile), 'NIS')
        ?? identityValue(profile ?? ({} as DirectoryProfile), 'NISN')
        ?? (profile && profile.username !== sub ? profile.username : null);
      if (!nis) {
        errors.push({
          entitas: 'murid', kunci: sub,
          pesan: `Murid pusat ${nama} tidak punya NIS/NISN yang bisa dibaca; dilewati agar tidak membuat data tanpa kunci. Isi NIS di GezyLogin.`,
        });
        bump(counts, 'murid', 'gagal');
        continue;
      }
      const kelasRow = classLocalByCentral.get(Number(e.class_id)) ?? null;
      try {
        let row = ctx.murid.find((m) => m.central_id === sid) ?? null;
        if (!row) {
          const keys = nisMatchKeys(nis);
          const candidates = ctx.murid.filter((m) => m.central_id === null && keys.includes(m.nis));
          if (candidates.length === 1) row = candidates[0];
          else if (candidates.length > 1) {
            errors.push({
              entitas: 'murid', kunci: nis,
              pesan: `Murid pusat ${nama} (NIS ${nis}) cocok dengan ${candidates.length} murid lokal belum tertaut; tidak ditebak.`,
            });
            bump(counts, 'murid', 'gagal');
            continue;
          }
        }
        if (!row) {
          const id = await insertRow(
            ctx,
            'INSERT INTO murid (central_id, nis, nama, kelas_id, aktif) VALUES (?, ?, ?, ?, 1)',
            [sid, nis, nama, kelasRow && kelasRow.id > 0 ? kelasRow.id : null],
          );
          row = { id, central_id: sid, nis, nama, kelas_id: kelasRow?.id ?? null, aktif: 1 };
          ctx.murid.push(row);
          bump(counts, 'murid', 'dibuat');
        } else {
          const berubah =
            row.central_id !== sid || row.nama !== nama || !row.aktif ||
            (kelasRow !== null && row.kelas_id !== kelasRow.id);
          if (!berubah) {
            bump(counts, 'murid', 'dilewati');
          } else {
            await updateRow(
              ctx,
              'UPDATE murid SET central_id = ?, nama = ?, aktif = 1, kelas_id = COALESCE(?, kelas_id) WHERE id = ?',
              [sid, nama, kelasRow && kelasRow.id > 0 ? kelasRow.id : null, row.id],
            );
            Object.assign(row, { central_id: sid, nama, aktif: 1 });
            if (kelasRow) row.kelas_id = kelasRow.id;
            bump(counts, 'murid', 'diperbarui');
          }
        }
        ctx.matchedMuridIds.add(row.id);
        muridLocalBySub.set(sub, row);
      } catch (err) {
        errors.push({ entitas: 'murid', kunci: nis, pesan: `Gagal menyinkronkan murid ${nama}: ${err instanceof Error ? err.message : 'kesalahan database'}.` });
        bump(counts, 'murid', 'gagal');
      }
    }

    // 6) Ortu + relasi anak.
    const ortuLocalBySub = new Map<string, Row>();
    for (const [sub, profile] of ortuProfiles) {
      try {
        const row = await upsertUser(ctx, 'ortu', profile, 'ORTU');
        if (row) ortuLocalBySub.set(sub, row);
      } catch (e) {
        errors.push({ entitas: 'ortu', kunci: profile.username, pesan: `Gagal menyinkronkan orang tua ${profile.name}: ${e instanceof Error ? e.message : 'kesalahan database'}.` });
        bump(counts, 'ortu', 'gagal');
      }
    }
    for (const r of relasiPusat) {
      const ortu = ortuLocalBySub.get(r.ortuSub);
      const murid = muridLocalBySub.get(r.muridSub);
      if (!ortu || !murid) {
        bump(counts, 'relasi', 'dilewati');
        continue;
      }
      const ada = ctx.relasi.find((x) => x.ortu_user_id === ortu.id && x.murid_id === murid.id);
      if (!ada) {
        const id = await insertRow(
          ctx,
          'INSERT INTO ortu_murid (ortu_user_id, murid_id, hubungan) VALUES (?, ?, ?)',
          [ortu.id > 0 ? ortu.id : null, murid.id > 0 ? murid.id : null, r.hubungan],
        ).catch(() => null);
        if (id === null && write) {
          bump(counts, 'relasi', 'gagal');
          continue;
        }
        ctx.relasi.push({ id: id ?? ctx.virtualId--, ortu_user_id: ortu.id, murid_id: murid.id, hubungan: r.hubungan });
        bump(counts, 'relasi', 'dibuat');
      } else if (ada.hubungan !== r.hubungan) {
        await updateRow(ctx, 'UPDATE ortu_murid SET hubungan = ? WHERE id = ?', [r.hubungan, ada.id]);
        ada.hubungan = r.hubungan;
        bump(counts, 'relasi', 'diperbarui');
      } else {
        bump(counts, 'relasi', 'dilewati');
      }
    }

    // 7) Yang hilang dari pusat: murid/kelas/ortu dinonaktifkan,
    // tidak dihapus. Guru/TU tak terlihat Directory TIDAK
    // dinonaktifkan (lihat catatan kepala berkas) — dihitung saja.
    for (const m of ctx.murid) {
      if (m.central_id !== null && m.aktif && !ctx.matchedMuridIds.has(m.id)) {
        await updateRow(ctx, 'UPDATE murid SET aktif = 0 WHERE id = ?', [m.id]);
        m.aktif = 0;
        bump(counts, 'murid', 'diperbarui');
      }
    }
    for (const k of ctx.kelas) {
      if (k.central_id !== null && k.aktif && !ctx.matchedKelasIds.has(k.id)) {
        await updateRow(ctx, 'UPDATE kelas SET aktif = 0 WHERE id = ?', [k.id]);
        k.aktif = 0;
        bump(counts, 'kelas', 'diperbarui');
      }
    }
    let stafTakTerlihat = 0;
    for (const u of ctx.users) {
      if (!u.gezylogin_sub || !u.aktif || ctx.matchedUserIds.has(u.id)) continue;
      if (u.peran === 'ORTU') {
        await updateRow(ctx, 'UPDATE users SET aktif = 0 WHERE id = ?', [u.id]);
        if (write && u.id > 0) await q('DELETE FROM sessions WHERE user_id = ?', [u.id]);
        u.aktif = 0;
        bump(counts, 'ortu', 'diperbarui');
      } else if (u.peran === 'GURU' || u.peran === 'TU') {
        stafTakTerlihat++;
      }
    }
    if (stafTakTerlihat > 0) {
      catatan.push(`${stafTakTerlihat} akun guru/TU tertaut pusat tidak terlihat pada sinkronisasi ini (tanpa penugasan/wali/daftar staf) dan TIDAK dinonaktifkan — Directory guru hanya memuat yang berpenugasan. Nonaktifkan manual di Admin > Pengguna bila memang sudah tidak bertugas.`);
    }

    return finish('selesai');
  } catch (e) {
    errors.push({
      entitas: 'sync', kunci: '-',
      pesan: e instanceof Error ? e.message : 'Sinkronisasi gagal karena kesalahan tidak dikenal.',
    });
    return finish('gagal');
  }
}
