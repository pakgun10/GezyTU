import { Elysia } from 'elysia';
import { readFileSync, existsSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { pool, q, q1, getSetting, setSetting, todayStr, tanggalStr, esc, type Row } from './db';
import {
  hashPassword, verifyPassword, createSession, destroySession, userFromToken,
  logAktivitas, isAdmin, isTu, isKepsek, labelPeran, type User,
} from './auth';
import { layout, loginPage, pillStatus, subnavAdmin, APP_VERSION, PW_EYE_BUTTON } from './views';
import {
  ssoConfig, authorizeUrl, newSsoState, newCodeVerifier, pkceChallenge,
  stateCocok, parseUserinfo, decideSsoLink,
} from './sso';
import {
  directoryConfig, syncConfigured, startSync, listSyncRuns, getRunningRun,
  failStaleRuns, SYNC_GROUPS, requestToken, directoryGet,
} from './sync';
import {
  ambilKeadaanSyncOtomatis, aturModeSyncOtomatis, autoSyncDimatikan,
  catatHasilSinkronisasiManual, jadwalHarianBerikutnya, mintaCekSyncOtomatis,
  mulaiPenjadwalSyncOtomatis, perkiraanCekBerikutnya, terimaKetukanSync,
  OFFSET_MENIT_BERKALA, type KeadaanSyncOtomatis,
} from './sync-otomatis';
import {
  namaSekolahTampil, muatNamaSekolahTersimpan, segarkanNamaSekolahPusat,
} from './sekolah';
import { ambilDaftarAplikasi } from './aplikasi';
import {
  deteksiVariabel, variabelIsian, labelVariabel, renderTemplat,
  formatNomorSurat, polaNomorValid, tanggalIndonesia,
} from './surat';
import { simpanBerkas, pathBerkas, ukuranTampil } from './berkas';
import { buatBackup, validasiBackup, restoreBackup } from './backup';
import { parseTemplatCsv, csvDariForm, TEMPLATE_TEMPLAT_CSV, type BarisGagal } from './impor';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.PORT || 3110);
const loginAttempts = new Map<string, { n: number; until: number }>();

function ipOf(request: Request): string {
  return request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';
}

function needLogin(user: User | null): User {
  if (!user) throw new Error('LOGIN');
  return user;
}

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function alih(set: any, tujuan: string): string {
  set.headers.location = tujuan;
  set.status = 302;
  return '';
}

function halamanGalat(user: User | null, judul: string, pesan: string, status = 403): Response {
  return html(
    layout(judul, user, `<div class="card" style="max-width:560px;margin:30px auto"><h1>${esc(judul)}</h1><p>${esc(pesan)}</p><p><a class="btn" href="/">Ke Beranda</a></p></div>`),
    status,
  );
}

function pesanFlash(query: any): string {
  const pesan = String(query?.pesan || '');
  const galat = String(query?.galat || '');
  return `${pesan ? `<div class="card" style="border-color:var(--ok)"><p style="margin:0">${esc(pesan)}</p></div>` : ''}
  ${galat ? `<div class="card" style="border-color:var(--bad)"><p style="margin:0">${esc(galat)}</p></div>` : ''}`;
}

function denganPesan(tujuan: string, pesan: string): string {
  return `${tujuan}${tujuan.includes('?') ? '&' : '?'}pesan=${encodeURIComponent(pesan)}`;
}

function denganGalat(tujuan: string, galat: string): string {
  return `${tujuan}${tujuan.includes('?') ? '&' : '?'}galat=${encodeURIComponent(galat)}`;
}

function tanggalValid(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}

// Nama sekolah + teks footer pusat: disegarkan di latar belakang
// (startup/login), ter-throttle di src/sekolah.ts. Pusat gagal ->
// nilai terakhir/bawaan tetap tampil, tidak menggagalkan halaman.
function segarkanNamaSekolahDiLatar(): void {
  if (!syncConfigured()) return;
  const cfg = directoryConfig();
  const cfgCepat = { ...cfg, fetchTimeoutMs: Math.min(cfg.fetchTimeoutMs, 5_000) };
  void segarkanNamaSekolahPusat(async () => {
    const token = await requestToken(cfgCepat, fetch);
    return directoryGet(cfgCepat, token, '/api/directory/school', fetch);
  }).catch(() => { /* segarkan tidak melempar; jaga-jaga saja */ });
}

const app = new Elysia()
  .derive(async ({ cookie }) => {
    const token = (cookie as any)?.sesi?.value as string | undefined;
    return { user: await userFromToken(token) };
  })
  .onError(({ error, set, request }) => {
    if ((error as any).code === 'NOT_FOUND') {
      set.status = 404;
      return html(layout('Tidak ditemukan', null, '<div class="card"><h1>Halaman tidak ditemukan</h1><p><a class="btn" href="/">Ke Beranda</a></p></div>'), 404);
    }
    if ((error as Error).message === 'LOGIN') {
      const path = new URL(request.url).pathname;
      if (path.startsWith('/api/')) {
        set.status = 401;
        return json({ ok: false, error: 'Harus login dulu' }, 401);
      }
      set.headers.location = '/login';
      set.status = 302;
      return '';
    }
    console.error(error);
    set.status = 500;
    return html(layout('Kesalahan server', null, '<div class="card"><h1>Kesalahan server</h1><p>Terjadi kesalahan. Coba lagi; bila berulang, hubungi admin.</p></div>'), 500);
  });

app.get('/health', () => json({ ok: true, aplikasi: 'gezytu', versi: APP_VERSION }));

// ---------- Ketukan sinkronisasi otomatis GezyLogin (0.2.0) ----------
// Webhook pusat POST /api/directory-sync/knock: HANYA sinyal bahwa
// data master berubah. Isi body tidak dipakai; GezyTU mengecek versi
// + menarik data dengan kredensial sendiri di latar belakang
// (src/sync-otomatis.ts). Tanpa login sesi. GEZYLOGIN_WEBHOOK_SECRET
// terisi -> X-Gezy-Signature wajib cocok (sha256=<hex HMAC-SHA256
// body mentah>), salah ditolak 401. Respons 202 cepat.
app.post('/api/directory-sync/knock', async ({ request }) => {
  const bodyMentah = await request.text().catch(() => '');
  const hasil = terimaKetukanSync(
    bodyMentah,
    request.headers.get('x-gezy-signature'),
  );
  return json({ ok: hasil.diterima, pesan: hasil.pesan }, hasil.status);
});

app.get('/public/manifest.json', () => ({
  name: 'GezyTU', short_name: 'GezyTU', display: 'standalone',
  start_url: '/', background_color: '#0b0f1a', theme_color: '#7c5cff',
}));
app.get('/public/app.js', () =>
  new Response(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), {
    headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'public, max-age=31536000, immutable' },
  }),
);

// ---------- Auth lokal: username NIP + kata sandi argon2id ----------
app.get('/login', ({ user }) => {
  if (user) return Response.redirect('/', 302);
  return html(loginPage());
});

async function cobaLogin(username: string, password: string, ip: string): Promise<User | null | 'terkunci'> {
  const att = loginAttempts.get(ip);
  if (att && att.n >= 5 && Date.now() < att.until) return 'terkunci';
  const user = await q1<User>('SELECT * FROM users WHERE username = ? AND aktif = 1', [username]);
  const ok = user ? await verifyPassword(password, user.password_hash) : false;
  if (!ok || !user) {
    const cur = loginAttempts.get(ip) || { n: 0, until: 0 };
    cur.n += 1;
    if (cur.n >= 5) cur.until = Date.now() + 15 * 60 * 1000;
    loginAttempts.set(ip, cur);
    return null;
  }
  loginAttempts.delete(ip);
  return user;
}

app.post('/login', async ({ body, cookie, request, set }) => {
  const { username, password } = body as { username: string; password: string };
  const hasil = await cobaLogin(String(username || '').trim(), String(password || ''), ipOf(request));
  if (hasil === 'terkunci') {
    return html(loginPage('Terlalu banyak percobaan masuk. Coba lagi 15 menit.'), 429);
  }
  if (!hasil) return html(loginPage('Username atau kata sandi salah'), 401);
  const token = await createSession(hasil.id);
  await q('UPDATE users SET terakhir_login = NOW() WHERE id = ?', [hasil.id]);
  await logAktivitas(hasil.id, 'login', 'users', hasil.id);
  segarkanNamaSekolahDiLatar();
  (cookie as any).sesi.set({ value: token, httpOnly: true, path: '/', maxAge: 7 * 24 * 3600, sameSite: 'lax' });
  return alih(set, hasil.harus_ganti_sandi ? '/ganti-sandi' : '/');
});

app.get('/logout', async ({ cookie, set }) => {
  const token = (cookie as any)?.sesi?.value as string | undefined;
  if (token) await destroySession(token);
  (cookie as any).sesi.remove();
  return alih(set, '/login');
});

app.get('/ganti-sandi', async ({ user }) => {
  const u = needLogin(user);
  return html(layout('Ganti kata sandi', u, `<div class="card" style="max-width:420px;margin:20px auto"><h1>Ganti kata sandi</h1>
    <p class="muted">Kata sandi awal wajib diganti saat login pertama.</p>
    <form method="post" action="/ganti-sandi">
    <label>Kata sandi baru (min. 8 karakter)</label><span class="pw-wrap"><input name="password" type="password" required minlength="8" autocomplete="new-password" data-pw-field>${PW_EYE_BUTTON}</span>
    <div style="margin-top:14px"><button class="btn" style="width:100%">Simpan kata sandi baru</button></div></form></div>`));
});

app.post('/ganti-sandi', async ({ user, body, set }) => {
  const u = needLogin(user);
  const pw = String((body as any).password || '');
  if (pw.length < 8) return halamanGalat(u, 'Kata sandi terlalu pendek', 'Kata sandi minimal 8 karakter.', 422);
  await q('UPDATE users SET password_hash = ?, harus_ganti_sandi = 0 WHERE id = ?', [await hashPassword(pw), u.id]);
  await logAktivitas(u.id, 'ganti_sandi', 'users', u.id);
  return alih(set, denganPesan('/', 'Kata sandi berhasil diganti.'));
});

// ---------- Pengalih aplikasi header ----------
app.get('/api/aplikasi', async ({ user, set }) => {
  const u = needLogin(user);
  const daftar = await ambilDaftarAplikasi(u);
  set.headers['cache-control'] = 'private, no-store';
  return json({
    ok: true,
    portal: daftar.portal,
    apps: daftar.apps.map((a) => ({
      client_id: a.clientId,
      name: a.nama,
      icon: a.ikon,
      href: a.href,
      di_sini: a.diSini,
    })),
  });
});

// ---------- SSO GezyLogin ----------
function ssoErrorPage(judul: string, pesan: string, status = 403): Response {
  const cfg = ssoConfig();
  const body = `<div class="card" style="max-width:480px;margin:40px auto"><h1>${esc(judul)}</h1>
  <p>${esc(pesan)}</p>
  <p style="margin-top:16px"><a class="btn" href="${esc(cfg.baseUrl)}/portal">Kembali ke Portal GezyLogin</a>
  <a class="btn ghost" href="/login">Masuk dengan username lokal</a></p></div>`;
  return html(layout(judul, null, body), status);
}

app.get('/auth/sso/start', ({ user, cookie, set }) => {
  if (user) return alih(set, '/');
  const state = newSsoState();
  const verifier = newCodeVerifier();
  const opsi = { httpOnly: true, path: '/auth', maxAge: 600, sameSite: 'lax' as const };
  (cookie as any).gezytu_sso_state.set({ value: state, ...opsi });
  (cookie as any).gezytu_sso_verifier.set({ value: verifier, ...opsi });
  return alih(set, authorizeUrl(ssoConfig(), state, pkceChallenge(verifier)));
});

app.get('/auth/callback', async ({ query, cookie, set }) => {
  const cfg = ssoConfig();
  const stateCookie = (cookie as any)?.gezytu_sso_state?.value as string | undefined;
  const verifier = (cookie as any)?.gezytu_sso_verifier?.value as string | undefined;
  (cookie as any).gezytu_sso_state.remove();
  (cookie as any).gezytu_sso_verifier.remove();

  const code = String((query as any).code || '');
  const state = String((query as any).state || '');
  if ((query as any).error) {
    return ssoErrorPage('Masuk dibatalkan', 'GezyLogin mengembalikan galat atau persetujuan dibatalkan. Silakan coba lagi dari portal atau tombol Masuk dengan GezyLogin.', 400);
  }
  if (!code || !verifier || !stateCocok(stateCookie, state)) {
    return ssoErrorPage('Tautan masuk tidak valid', 'State SSO tidak cocok atau sudah kedaluwarsa. Mulai lagi dari tombol Masuk dengan GezyLogin.', 400);
  }

  let identitas = null as ReturnType<typeof parseUserinfo>;
  try {
    const tokenRes = await fetch(`${cfg.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        code_verifier: verifier,
        // Klien confidential (sinkronisasi Directory) wajib secret
        // juga di grant ini; secret hanya dikirim bila env terisi.
        ...(process.env.GEZYLOGIN_CLIENT_SECRET
          ? { client_secret: process.env.GEZYLOGIN_CLIENT_SECRET }
          : {}),
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenRes.ok) {
      console.error('SSO: tukar code gagal, status', tokenRes.status);
      return ssoErrorPage('Masuk gagal', 'Kode otorisasi ditolak GezyLogin. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    const token = (await tokenRes.json()) as { access_token?: string };
    if (!token.access_token) {
      return ssoErrorPage('Masuk gagal', 'GezyLogin tidak mengembalikan token akses. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    const infoRes = await fetch(`${cfg.baseUrl}/oauth/userinfo`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!infoRes.ok) {
      console.error('SSO: userinfo gagal, status', infoRes.status);
      return ssoErrorPage('Masuk gagal', 'Identitas tidak bisa diambil dari GezyLogin. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    identitas = parseUserinfo(await infoRes.json());
    // Token GezyLogin berhenti di sini: tidak disimpan, tidak diteruskan.
  } catch (e) {
    console.error('SSO: GezyLogin tidak terjangkau', e);
    return ssoErrorPage('GezyLogin tidak terjangkau', 'GezyTU tidak bisa menghubungi GezyLogin saat ini. Coba lagi sebentar lagi, atau masuk dengan username lokal.', 502);
  }
  if (!identitas) {
    return ssoErrorPage('Masuk gagal', 'Identitas dari GezyLogin tidak lengkap. Hubungi admin.', 502);
  }

  const linkedUser = await q1<User>('SELECT * FROM users WHERE gezylogin_sub = ?', [identitas.sub]);
  const usernameUser = linkedUser
    ? null
    : await q1<User>('SELECT * FROM users WHERE username = ?', [identitas.username]);
  const keputusan = decideSsoLink({
    sub: identitas.sub,
    roles: identitas.roles,
    linkedUser,
    usernameUser,
  });

  if (keputusan.jenis === 'murid-ditolak') {
    await logAktivitas(null, 'sso_murid_ditolak', 'users', null, null, { username: identitas.username });
    return ssoErrorPage(
      'GezyTU bukan untuk murid',
      'GezyTU adalah aplikasi tata usaha untuk staf TU, guru, kepala sekolah, dan orang tua. Murid tidak perlu masuk ke sini — surat keterangan untuk siswa diajukan orang tua atau guru lewat menu Permintaan Surat.',
      403,
    );
  }
  if (keputusan.jenis === 'pending') {
    await q(
      `INSERT INTO sso_tautan_pending (gezylogin_sub, username, nama, roles)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE username = VALUES(username), nama = VALUES(nama),
         roles = VALUES(roles), terakhir_terlihat = NOW()`,
      [identitas.sub, identitas.username, identitas.name, JSON.stringify(identitas.roles)],
    );
    await logAktivitas(null, 'sso_pending', 'sso_tautan_pending', null, null, {
      username: identitas.username, roles: identitas.roles,
    });
    return ssoErrorPage(
      'Akun belum terhubung',
      `Akun GezyLogin ${identitas.name} (${identitas.username}) belum terhubung ke pengguna GezyTU. Akun admin pusat tidak dibuatkan otomatis — hubungi admin GezyTU untuk menautkannya di Admin > Tautan SSO, lalu masuk lagi.`,
      403,
    );
  }
  if (keputusan.jenis === 'konflik') {
    await logAktivitas(null, 'sso_konflik', 'users', keputusan.user.id, null, {
      username: identitas.username, roles: identitas.roles, alasan: keputusan.alasan,
    });
    return ssoErrorPage('Akun bentrok', `${keputusan.alasan} Hubungi admin untuk membetulkannya; Anda belum masuk ke GezyTU.`, 409);
  }
  if (keputusan.jenis === 'nonaktif') {
    return ssoErrorPage('Akun nonaktif', 'Pengguna GezyTU yang tertaut ke akun GezyLogin ini sedang nonaktif. Hubungi admin.', 403);
  }

  let userId: number;
  if (keputusan.jenis === 'jit') {
    // JIT tu/guru/ortu: akun lokal sandi acak tak terpakai.
    const hash = await hashPassword(`sso-jit:${randomBytes(32).toString('hex')}`);
    const r: any = await q(
      'INSERT INTO users (username, password_hash, nama, peran, aktif, harus_ganti_sandi, gezylogin_sub) VALUES (?, ?, ?, ?, 1, 0, ?)',
      [identitas.username, hash, identitas.name, keputusan.peran, identitas.sub],
    );
    userId = Number(r.insertId);
    await logAktivitas(userId, 'sso_jit', 'users', userId, null, {
      username: identitas.username, peran: keputusan.peran,
    });
  } else {
    const u = keputusan.user;
    userId = u.id;
    if (keputusan.jenis === 'tautkan') {
      const r: any = await q(
        'UPDATE users SET gezylogin_sub = ? WHERE id = ? AND gezylogin_sub IS NULL',
        [identitas.sub, u.id],
      );
      if (!r || Number(r.affectedRows) !== 1) {
        return ssoErrorPage('Akun bentrok', 'Pengguna lokal ini baru saja tertaut ke akun GezyLogin lain. Hubungi admin.', 409);
      }
      await logAktivitas(u.id, 'taut_sso', 'users', u.id, null, { username: identitas.username });
    }
  }
  await q('DELETE FROM sso_tautan_pending WHERE gezylogin_sub = ?', [identitas.sub]);
  const token = await createSession(userId);
  await q('UPDATE users SET terakhir_login = NOW() WHERE id = ?', [userId]);
  await logAktivitas(userId, 'login_sso', 'users', userId, null, { username: identitas.username });
  segarkanNamaSekolahDiLatar();
  (cookie as any).sesi.set({ value: token, httpOnly: true, path: '/', maxAge: 7 * 24 * 3600, sameSite: 'lax' });
  return alih(set, '/');
});

// ---------- Berkas unduhan berizin ----------
function responBerkas(pathSimpan: string, namaAsli: string, mime: string): Response {
  const path = pathBerkas(pathSimpan);
  if (!path || !existsSync(path)) {
    return html(layout('Berkas tidak ditemukan', null, '<div class="card"><h1>Berkas tidak ditemukan</h1><p>Berkasnya tidak ada di server. Hubungi staf TU.</p></div>'), 404);
  }
  const aman = namaAsli.replace(/[^\w.\- ]+/g, '_') || 'berkas';
  return new Response(Bun.file(path), {
    headers: {
      'Content-Type': mime || 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${aman}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}

async function ambilUnggahan(body: any, field: string): Promise<File | null> {
  const f = body?.[field];
  if (f && typeof f === 'object' && typeof f.arrayBuffer === 'function' && f.size > 0) return f as File;
  return null;
}

// ---------- Beranda ----------
app.get('/', async ({ user, query }) => {
  const u = needLogin(user);
  const kartu: string[] = [];
  if (isTu(u)) {
    const [masukBaru, menunggu, layanan, arsip] = await Promise.all([
      q1<Row>("SELECT COUNT(*) n FROM surat_masuk WHERE status = 'BARU'"),
      q1<Row>("SELECT COUNT(*) n FROM surat_keluar WHERE status = 'DIAJUKAN'"),
      q1<Row>("SELECT COUNT(*) n FROM permintaan_surat WHERE status IN ('DIAJUKAN','DIPROSES')"),
      q1<Row>('SELECT COUNT(*) n FROM arsip'),
    ]);
    kartu.push(
      `<div class="card"><div class="stat-angka">${masukBaru?.n ?? 0}</div><p class="muted">Surat masuk baru, belum didisposisi</p><a class="btn" href="/surat-masuk">Buka Surat Masuk</a></div>`,
      `<div class="card"><div class="stat-angka">${menunggu?.n ?? 0}</div><p class="muted">Surat keluar menunggu persetujuan kepsek</p><a class="btn" href="/surat-keluar">Buka Surat Keluar</a></div>`,
      `<div class="card"><div class="stat-angka">${layanan?.n ?? 0}</div><p class="muted">Permintaan surat belum selesai</p><a class="btn" href="/layanan">Buka Layanan Surat</a></div>`,
      `<div class="card"><div class="stat-angka">${arsip?.n ?? 0}</div><p class="muted">Dokumen di arsip digital</p><a class="btn ghost" href="/arsip">Cari Arsip</a></div>`,
    );
  }
  if (isKepsek(u) && !isTu(u)) {
    const [menunggu, disposisi] = await Promise.all([
      q1<Row>("SELECT COUNT(*) n FROM surat_keluar WHERE status = 'DIAJUKAN'"),
      q1<Row>("SELECT COUNT(*) n FROM disposisi WHERE status = 'BELUM'"),
    ]);
    kartu.push(
      `<div class="card"><div class="stat-angka">${menunggu?.n ?? 0}</div><p class="muted">Surat keluar menunggu persetujuan Anda</p><a class="btn" href="/surat-keluar">Periksa &amp; Setujui</a></div>`,
      `<div class="card"><div class="stat-angka">${disposisi?.n ?? 0}</div><p class="muted">Disposisi belum selesai ditindaklanjuti</p><a class="btn ghost" href="/surat-masuk">Buka Surat Masuk</a></div>`,
    );
  }
  if (u.peran === 'GURU') {
    const disp = await q1<Row>(
      "SELECT COUNT(*) n FROM disposisi WHERE ke_id = ? AND status = 'BELUM'", [u.id],
    );
    if (Number(disp?.n ?? 0) > 0) {
      kartu.push(`<div class="card"><div class="stat-angka">${disp?.n}</div><p class="muted">Disposisi untuk Anda belum selesai</p><a class="btn" href="/surat-masuk">Buka Disposisi Saya</a></div>`);
    }
  }
  if (u.peran === 'GURU' || u.peran === 'ORTU') {
    const milik = await q1<Row>(
      "SELECT COUNT(*) n FROM permintaan_surat WHERE peminta_id = ? AND status IN ('DIAJUKAN','DIPROSES')", [u.id],
    );
    kartu.push(`<div class="card"><div class="stat-angka">${milik?.n ?? 0}</div><p class="muted">Permintaan surat Anda sedang diproses TU</p><a class="btn" href="/layanan/baru">Ajukan Permintaan Surat</a> <a class="btn ghost" href="/layanan">Lihat Status</a></div>`);
  }
  if (isAdmin(u)) {
    const kepsekAda = await q1<Row>("SELECT COUNT(*) n FROM users WHERE peran = 'GURU' AND kepsek = 1 AND aktif = 1");
    if (!Number(kepsekAda?.n ?? 0)) {
      kartu.push(`<div class="card" style="border-color:var(--warn)"><h2>Flag kepala sekolah belum diatur</h2><p class="muted">Belum ada guru berflag kepsek, jadi disposisi dan persetujuan surat keluar hanya bisa dilakukan admin. Atur di Admin &gt; Pengguna (centang Kepsek pada akun guru kepala sekolah).</p><a class="btn" href="/admin/pengguna">Atur Pengguna</a></div>`);
    }
  }
  const penjelasan: Record<string, string> = {
    ADMIN: 'Anda mengelola aplikasi: pengguna, templat, penomoran, kop, sinkronisasi, dan backup. Tugas persuratan harian dilaksanakan staf TU.',
    TU: 'Catat surat masuk, buat surat keluar dari templat, kelola arsip, dan proses permintaan surat guru/orang tua.',
    GURU: isKepsek(u)
      ? 'Anda kepala sekolah: beri disposisi surat masuk dan setujui surat keluar sebelum diterbitkan bernomor.'
      : 'Ajukan permintaan surat, pantau statusnya, dan tindak lanjuti disposisi yang ditujukan kepada Anda.',
    ORTU: 'Ajukan permintaan surat untuk anak Anda dan pantau statusnya sampai selesai.',
  };
  return html(layout('Beranda', u, `${pesanFlash(query)}
    <div class="card"><h1>Halo, ${esc(u.nama)}</h1>
    <p><span class="pill">${esc(labelPeran(u))}</span> <span class="muted">${esc(namaSekolahTampil())}</span></p>
    <p class="muted">${esc(penjelasan[u.peran])}</p></div>
    <div class="stat-kisi">${kartu.join('')}</div>`));
});

// ---------- Surat masuk + disposisi ----------
async function daftarTujuanDisposisi(): Promise<Row[]> {
  return q<Row>(
    "SELECT id, nama, peran, kepsek FROM users WHERE aktif = 1 AND peran IN ('TU','GURU','ADMIN') ORDER BY peran, nama",
  );
}

app.get('/surat-masuk', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran === 'ORTU') return halamanGalat(u, 'Tidak berwenang', 'Surat masuk hanya untuk staf TU, guru, dan kepala sekolah.');
  const cari = String(query?.q || '').trim();
  let rows: Row[];
  if (isTu(u) || isKepsek(u)) {
    rows = await q<Row>(
      `SELECT sm.*, (SELECT COUNT(*) FROM disposisi d WHERE d.surat_masuk_id = sm.id AND d.status = 'BELUM') disposisi_belum
       FROM surat_masuk sm
       WHERE (? = '' OR sm.pengirim LIKE ? OR sm.perihal LIKE ? OR CAST(sm.nomor_agenda AS CHAR) = ?)
       ORDER BY sm.tahun DESC, sm.nomor_agenda DESC LIMIT 200`,
      [cari, `%${cari}%`, `%${cari}%`, cari],
    );
  } else {
    // Guru biasa: hanya surat yang didisposisikan kepadanya.
    rows = await q<Row>(
      `SELECT DISTINCT sm.*,
         (SELECT COUNT(*) FROM disposisi d WHERE d.surat_masuk_id = sm.id AND d.ke_id = ? AND d.status = 'BELUM') disposisi_belum
       FROM surat_masuk sm JOIN disposisi d2 ON d2.surat_masuk_id = sm.id AND d2.ke_id = ?
       WHERE (? = '' OR sm.pengirim LIKE ? OR sm.perihal LIKE ?)
       ORDER BY sm.tahun DESC, sm.nomor_agenda DESC LIMIT 200`,
      [u.id, u.id, cari, `%${cari}%`, `%${cari}%`],
    );
  }
  const judul = isTu(u) || isKepsek(u) ? 'Surat Masuk' : 'Disposisi Saya';
  return html(layout(judul, u, `${pesanFlash(query)}
    <div class="card"><h1>${judul}</h1>
    <form method="get" action="/surat-masuk"><div class="row">
      <input name="q" value="${esc(cari)}" placeholder="Cari pengirim, perihal, atau nomor agenda">
      <button class="btn ghost" style="flex:none">Cari</button>
    </div></form>
    ${isTu(u) ? '<p style="margin-top:12px"><a class="btn" href="/surat-masuk/baru">+ Catat Surat Masuk</a></p>' : ''}
    ${rows.length ? `<div class="tabel-bungkus"><table><tr><th>Agenda</th><th>Tanggal terima</th><th>Pengirim</th><th>Perihal</th><th>Status</th><th></th></tr>
    ${rows.map((r) => `<tr><td>${r.nomor_agenda}/${r.tahun}</td><td>${esc(tanggalIndonesia(tanggalStr(r.tanggal_terima)))}</td>
      <td>${esc(r.pengirim)}</td><td>${esc(r.perihal)}${Number(r.disposisi_belum) ? ` <span class="pill warn">${r.disposisi_belum} disposisi belum selesai</span>` : ''}</td>
      <td>${pillStatus(r.status)}</td><td><a href="/surat-masuk/${r.id}">Buka</a></td></tr>`).join('')}
    </table></div><p class="muted">Menampilkan ${rows.length} surat${rows.length >= 200 ? ' (dibatasi 200 terbaru; persempit dengan pencarian)' : ''}.</p>`
    : '<p class="muted">Belum ada surat masuk yang tercatat.</p>'}
    </div>`));
});

app.get('/surat-masuk/baru', async ({ user, query }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang mencatat surat masuk.');
  return html(layout('Surat Masuk', u, `${pesanFlash(query)}
    <div class="card" style="max-width:640px"><h1>Catat Surat Masuk</h1>
    <p class="muted">Nomor agenda terisi otomatis, satu urutan per tahun.</p>
    <form method="post" action="/surat-masuk" enctype="multipart/form-data">
    <label>Tanggal terima</label><input name="tanggal_terima" type="date" value="${todayStr()}" required>
    <label>Pengirim</label><input name="pengirim" required maxlength="191" placeholder="Mis. Dinas Pendidikan Kab. Lampung Tengah">
    <label>Perihal</label><input name="perihal" required maxlength="255">
    <label>Nomor surat pengirim (bila ada)</label><input name="nomor_surat_pengirim" maxlength="96">
    <label>Tanggal surat (bila ada)</label><input name="tanggal_surat" type="date">
    <label>Pindaian surat (PDF/gambar/dokumen, maks 10 MB)</label><input name="berkas" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.odt">
    <div style="margin-top:16px"><button class="btn">Simpan Surat Masuk</button></div></form></div>`));
});

app.post('/surat-masuk', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang mencatat surat masuk.');
  const b = body as any;
  const tanggalTerima = String(b.tanggal_terima || '');
  const pengirim = String(b.pengirim || '').trim();
  const perihal = String(b.perihal || '').trim();
  if (!tanggalValid(tanggalTerima) || !pengirim || !perihal) {
    return alih(set, denganGalat('/surat-masuk/baru', 'Tanggal terima, pengirim, dan perihal wajib diisi.'));
  }
  const tanggalSurat = String(b.tanggal_surat || '');
  let berkas: Awaited<ReturnType<typeof simpanBerkas>> | null = null;
  const unggahan = await ambilUnggahan(b, 'berkas');
  if (unggahan) {
    try {
      berkas = await simpanBerkas(unggahan);
    } catch (e) {
      return alih(set, denganGalat('/surat-masuk/baru', e instanceof Error ? e.message : 'Berkas tidak valid.'));
    }
  }
  const tahun = Number(tanggalTerima.slice(0, 4));
  const conn = await pool.getConnection();
  let idBaru = 0;
  let nomorAgenda = 0;
  try {
    await conn.beginTransaction();
    await conn.query(
      "INSERT INTO penomoran (lingkup, tahun, terakhir) VALUES ('AGENDA', ?, 0) ON DUPLICATE KEY UPDATE terakhir = terakhir",
      [tahun],
    );
    const [rows]: any = await conn.query(
      "SELECT terakhir FROM penomoran WHERE lingkup = 'AGENDA' AND tahun = ? FOR UPDATE", [tahun],
    );
    nomorAgenda = Number(rows[0].terakhir) + 1;
    await conn.query(
      "UPDATE penomoran SET terakhir = ? WHERE lingkup = 'AGENDA' AND tahun = ?", [nomorAgenda, tahun],
    );
    const [r]: any = await conn.query(
      `INSERT INTO surat_masuk (nomor_agenda, tahun, tanggal_terima, tanggal_surat, nomor_surat_pengirim,
         pengirim, perihal, berkas_nama_asli, berkas_path, berkas_mime, berkas_ukuran, dibuat_oleh)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [nomorAgenda, tahun, tanggalTerima, tanggalValid(tanggalSurat) ? tanggalSurat : null,
       String(b.nomor_surat_pengirim || '').trim() || null, pengirim, perihal,
       berkas?.namaAsli ?? null, berkas?.path ?? null, berkas?.mime ?? null, berkas?.ukuran ?? null, u.id],
    );
    idBaru = Number(r.insertId);
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (berkas) await unlink(pathBerkas(berkas.path) || '').catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
  await logAktivitas(u.id, 'surat_masuk_buat', 'surat_masuk', idBaru, null, { nomor_agenda: nomorAgenda, tahun, pengirim, perihal });
  return alih(set, denganPesan(`/surat-masuk/${idBaru}`, `Surat masuk tercatat dengan nomor agenda ${nomorAgenda}/${tahun}.`));
});

async function bolehLihatSuratMasuk(u: User, id: number): Promise<Row | null> {
  const sm = await q1<Row>('SELECT * FROM surat_masuk WHERE id = ?', [id]);
  if (!sm) return null;
  if (isTu(u) || isKepsek(u)) return sm;
  if (u.peran === 'GURU') {
    const d = await q1<Row>('SELECT id FROM disposisi WHERE surat_masuk_id = ? AND ke_id = ?', [id, u.id]);
    if (d) return sm;
  }
  return null;
}

app.get('/surat-masuk/:id', async ({ user, params, query }) => {
  const u = needLogin(user);
  const sm = await bolehLihatSuratMasuk(u, Number(params.id));
  if (!sm) return halamanGalat(u, 'Tidak ditemukan / tidak berwenang', 'Surat masuk itu tidak ada atau tidak ditujukan kepada Anda.', 404);
  const disposisi = await q<Row>(
    `SELECT d.*, dari.nama dari_nama, ke.nama ke_nama FROM disposisi d
     JOIN users dari ON dari.id = d.dari_id JOIN users ke ON ke.id = d.ke_id
     WHERE d.surat_masuk_id = ? ORDER BY d.id`, [sm.id],
  );
  const tujuan = isKepsek(u) ? await daftarTujuanDisposisi() : [];
  return html(layout(isTu(u) || isKepsek(u) ? 'Surat Masuk' : 'Disposisi Saya', u, `${pesanFlash(query)}
    <div class="card"><h1>Agenda ${sm.nomor_agenda}/${sm.tahun} — ${esc(sm.perihal)}</h1>
    <p><span class="pill">Pengirim: ${esc(sm.pengirim)}</span> ${pillStatus(sm.status)}</p>
    <p class="muted">Tanggal terima: ${esc(tanggalIndonesia(tanggalStr(sm.tanggal_terima)))}
    ${sm.tanggal_surat ? ` · Tanggal surat: ${esc(tanggalIndonesia(tanggalStr(sm.tanggal_surat)))}` : ''}
    ${sm.nomor_surat_pengirim ? ` · Nomor pengirim: ${esc(sm.nomor_surat_pengirim)}` : ''}</p>
    ${sm.berkas_path ? `<p><a class="btn ghost" href="/surat-masuk/${sm.id}/berkas">Unduh pindaian (${esc(sm.berkas_nama_asli)}, ${ukuranTampil(Number(sm.berkas_ukuran))})</a></p>` : '<p class="muted">Tanpa pindaian terlampir.</p>'}
    ${isTu(u) ? `<form method="post" action="/surat-masuk/${sm.id}/status"><label>Status tindak lanjut</label>
      <div class="row"><select name="status">
        ${['BARU', 'DIDISPOSISI', 'DIPROSES', 'SELESAI'].map((s) => `<option value="${s}"${sm.status === s ? ' selected' : ''}>${s}</option>`).join('')}
      </select><button class="btn" style="flex:none">Simpan Status</button></div></form>` : ''}
    </div>
    <div class="card"><h2>Disposisi Kepala Sekolah</h2>
    ${disposisi.length ? disposisi.map((d) => `<div style="border-bottom:1px solid var(--line);padding:10px 0">
      <p style="margin:0"><b>${esc(d.dari_nama)}</b> → <b>${esc(d.ke_nama)}</b> ${pillStatus(d.status)}
      ${d.tenggat ? `<span class="pill ${d.status === 'BELUM' && tanggalStr(d.tenggat) < todayStr() ? 'bad' : ''}">Tenggat ${esc(tanggalIndonesia(tanggalStr(d.tenggat)))}</span>` : ''}</p>
      <p style="margin:6px 0">${esc(d.catatan)}</p>
      ${d.status === 'SELESAI' ? `<p class="muted">Selesai: ${esc(d.catatan_selesai || '-')}</p>` : ''}
      ${d.status === 'BELUM' && (d.ke_id === u.id || isTu(u)) ? `<form method="post" action="/disposisi/${d.id}/selesai">
        <label>Catatan tindak lanjut</label><input name="catatan_selesai" required maxlength="500" placeholder="Sudah ditindaklanjuti dengan …">
        <div style="margin-top:8px"><button class="btn ok">Tandai Selesai</button></div></form>` : ''}
      </div>`).join('') : '<p class="muted">Belum ada disposisi.</p>'}
    ${isKepsek(u) ? `<h2 style="margin-top:18px">Beri Disposisi</h2>
      <form method="post" action="/surat-masuk/${sm.id}/disposisi">
      <label>Tujuan (staf TU/guru)</label><select name="ke_id" required>
        ${tujuan.map((t) => `<option value="${t.id}">${esc(t.nama)} — ${esc(labelPeran(t as User))}</option>`).join('')}
      </select>
      <label>Catatan disposisi</label><textarea name="catatan" required maxlength="1000" placeholder="Mis. Tolong siapkan balasan dan arsipkan."></textarea>
      <label>Tenggat (bila ada)</label><input name="tenggat" type="date">
      <div style="margin-top:12px"><button class="btn">Kirim Disposisi</button></div></form>` : ''}
    </div>`));
});

app.get('/surat-masuk/:id/berkas', async ({ user, params }) => {
  const u = needLogin(user);
  const sm = await bolehLihatSuratMasuk(u, Number(params.id));
  if (!sm || !sm.berkas_path) return halamanGalat(u, 'Tidak ditemukan', 'Pindaian surat masuk itu tidak ada.', 404);
  await logAktivitas(u.id, 'surat_masuk_unduh', 'surat_masuk', sm.id);
  return responBerkas(sm.berkas_path, sm.berkas_nama_asli || 'pindaian', sm.berkas_mime);
});

app.post('/surat-masuk/:id/status', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang mengubah status surat masuk.');
  const status = String((body as any).status || '');
  if (!['BARU', 'DIDISPOSISI', 'DIPROSES', 'SELESAI'].includes(status)) {
    return alih(set, denganGalat(`/surat-masuk/${params.id}`, 'Status tidak dikenal.'));
  }
  await q('UPDATE surat_masuk SET status = ? WHERE id = ?', [status, params.id]);
  await logAktivitas(u.id, 'surat_masuk_status', 'surat_masuk', Number(params.id), null, { status });
  return alih(set, denganPesan(`/surat-masuk/${params.id}`, 'Status tindak lanjut disimpan.'));
});

app.post('/surat-masuk/:id/disposisi', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (!isKepsek(u)) return halamanGalat(u, 'Tidak berwenang', 'Disposisi hanya diberikan kepala sekolah (flag kepsek) atau admin.');
  const sm = await q1<Row>('SELECT * FROM surat_masuk WHERE id = ?', [params.id]);
  if (!sm) return halamanGalat(u, 'Tidak ditemukan', 'Surat masuk itu tidak ada.', 404);
  const b = body as any;
  const keId = Number(b.ke_id);
  const catatan = String(b.catatan || '').trim();
  const tenggat = String(b.tenggat || '');
  const tujuan = await q1<Row>(
    "SELECT id, nama FROM users WHERE id = ? AND aktif = 1 AND peran IN ('TU','GURU','ADMIN')", [keId],
  );
  if (!tujuan || !catatan) {
    return alih(set, denganGalat(`/surat-masuk/${sm.id}`, 'Tujuan disposisi dan catatan wajib diisi.'));
  }
  const r: any = await q(
    'INSERT INTO disposisi (surat_masuk_id, dari_id, ke_id, catatan, tenggat) VALUES (?, ?, ?, ?, ?)',
    [sm.id, u.id, keId, catatan, tanggalValid(tenggat) ? tenggat : null],
  );
  if (sm.status === 'BARU') await q("UPDATE surat_masuk SET status = 'DIDISPOSISI' WHERE id = ?", [sm.id]);
  await logAktivitas(u.id, 'disposisi_buat', 'disposisi', Number(r.insertId), null, { surat_masuk_id: sm.id, ke: tujuan.nama });
  return alih(set, denganPesan(`/surat-masuk/${sm.id}`, `Disposisi terkirim ke ${tujuan.nama}.`));
});

app.post('/disposisi/:id/selesai', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  const d = await q1<Row>('SELECT * FROM disposisi WHERE id = ?', [params.id]);
  if (!d) return halamanGalat(u, 'Tidak ditemukan', 'Disposisi itu tidak ada.', 404);
  if (d.ke_id !== u.id && !isTu(u)) {
    return halamanGalat(u, 'Tidak berwenang', 'Hanya penerima disposisi atau staf TU yang menandai selesai.');
  }
  const catatan = String((body as any).catatan_selesai || '').trim();
  if (!catatan) return alih(set, denganGalat(`/surat-masuk/${d.surat_masuk_id}`, 'Catatan tindak lanjut wajib diisi.'));
  await q(
    "UPDATE disposisi SET status = 'SELESAI', catatan_selesai = ?, selesai_pada = NOW() WHERE id = ?",
    [catatan, d.id],
  );
  const sisa = await q1<Row>(
    "SELECT COUNT(*) n FROM disposisi WHERE surat_masuk_id = ? AND status = 'BELUM'", [d.surat_masuk_id],
  );
  if (!Number(sisa?.n ?? 0)) {
    await q("UPDATE surat_masuk SET status = 'SELESAI' WHERE id = ? AND status != 'BARU'", [d.surat_masuk_id]);
  }
  await logAktivitas(u.id, 'disposisi_selesai', 'disposisi', d.id, null, { catatan });
  return alih(set, denganPesan(`/surat-masuk/${d.surat_masuk_id}`, 'Disposisi ditandai selesai.'));
});

// ---------- Surat keluar bertemplat ----------
async function nilaiSistemSurat(surat?: Row | null): Promise<Record<string, string>> {
  const [namaKepsek, nipKepsek] = await Promise.all([
    getSetting('nama_kepsek', ''), getSetting('nip_kepsek', ''),
  ]);
  return {
    nomor_surat: surat?.nomor_surat || '',
    tanggal_surat: surat?.tanggal_surat
      ? tanggalIndonesia(tanggalStr(surat.tanggal_surat))
      : tanggalIndonesia(todayStr()),
    nama_sekolah: namaSekolahTampil(),
    nama_kepsek: namaKepsek,
    nip_kepsek: nipKepsek,
  };
}

function variabelDariBody(body: any, isiTemplat: string): Record<string, string> {
  const nilai: Record<string, string> = {};
  for (const v of variabelIsian(isiTemplat)) {
    nilai[v] = String(body?.[`var_${v}`] ?? '').trim();
  }
  return nilai;
}

function formVariabel(isiTemplat: string, nilai: Record<string, string>): string {
  const daftar = variabelIsian(isiTemplat);
  if (!daftar.length) return '<p class="muted">Templat ini tidak punya variabel isian.</p>';
  return daftar.map((v) => {
    const panjang = /keperluan|alasan|agenda|uraian|catatan/.test(v);
    return `<label>${esc(labelVariabel(v))}</label>${panjang
      ? `<textarea name="var_${esc(v)}">${esc(nilai[v] || '')}</textarea>`
      : `<input name="var_${esc(v)}" value="${esc(nilai[v] || '')}">`}`;
  }).join('');
}

async function bolehLihatSuratKeluar(u: User, id: number): Promise<Row | null> {
  const s = await q1<Row>(
    `SELECT sk.*, t.nama templat_nama FROM surat_keluar sk
     LEFT JOIN templat_surat t ON t.id = sk.templat_id WHERE sk.id = ?`, [id],
  );
  if (!s) return null;
  if (isTu(u) || isKepsek(u)) return s;
  // Pemohon layanan boleh melihat surat hasil permintaannya yang terbit.
  if (s.permintaan_id) {
    const p = await q1<Row>('SELECT peminta_id, status FROM permintaan_surat WHERE id = ?', [s.permintaan_id]);
    if (p && p.peminta_id === u.id && s.status === 'TERBIT') return s;
  }
  return null;
}

app.get('/surat-keluar', async ({ user, query }) => {
  const u = needLogin(user);
  if (!isTu(u) && !isKepsek(u)) return halamanGalat(u, 'Tidak berwenang', 'Surat keluar hanya untuk staf TU dan kepala sekolah.');
  const cari = String(query?.q || '').trim();
  const status = String(query?.status || '').trim();
  const rows = await q<Row>(
    `SELECT sk.*, t.nama templat_nama FROM surat_keluar sk
     LEFT JOIN templat_surat t ON t.id = sk.templat_id
     WHERE (? = '' OR sk.perihal LIKE ? OR sk.nomor_surat LIKE ?)
       AND (? = '' OR sk.status = ?)
     ORDER BY sk.id DESC LIMIT 200`,
    [cari, `%${cari}%`, `%${cari}%`, status, status],
  );
  return html(layout('Surat Keluar', u, `${pesanFlash(query)}
    <div class="card"><h1>Surat Keluar</h1>
    <p class="muted">Alur: draf → diajukan → disetujui kepala sekolah → terbit bernomor. Nomor hanya terbit saat diterbitkan, satu urutan bersama per tahun, jadi tidak bolong.</p>
    <form method="get" action="/surat-keluar"><div class="row">
      <input name="q" value="${esc(cari)}" placeholder="Cari perihal atau nomor surat">
      <select name="status"><option value="">Semua status</option>
      ${['DRAF', 'DIAJUKAN', 'DISETUJUI', 'DITOLAK', 'TERBIT', 'BATAL'].map((s) => `<option value="${s}"${status === s ? ' selected' : ''}>${s}</option>`).join('')}
      </select><button class="btn ghost" style="flex:none">Saring</button>
    </div></form>
    ${isTu(u) ? '<p style="margin-top:12px"><a class="btn" href="/surat-keluar/baru">+ Buat Surat Keluar</a></p>' : ''}
    ${rows.length ? `<div class="tabel-bungkus"><table><tr><th>Nomor</th><th>Perihal</th><th>Templat</th><th>Tanda tangan</th><th>Status</th><th></th></tr>
    ${rows.map((r) => `<tr><td>${esc(r.nomor_surat || '—')}</td><td>${esc(r.perihal)}</td><td>${esc(r.templat_nama || '-')}</td>
      <td>${r.tanda_tangan === 'GAMBAR' ? 'Gambar ditempel' : 'Basah'}</td><td>${pillStatus(r.status)}</td>
      <td><a href="/surat-keluar/${r.id}">Buka</a></td></tr>`).join('')}
    </table></div><p class="muted">Menampilkan ${rows.length} surat${rows.length >= 200 ? ' (dibatasi 200 terbaru)' : ''}.</p>`
    : '<p class="muted">Belum ada surat keluar.</p>'}
    </div>`));
});

app.get('/surat-keluar/baru', async ({ user, query }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang membuat surat keluar.');
  const templat = await q<Row>('SELECT * FROM templat_surat WHERE aktif = 1 ORDER BY kategori, nama');
  const dipilih = templat.find((t) => t.id === Number(query?.templat)) || templat[0];
  const permintaanId = Number(query?.permintaan) || null;
  let permintaan: Row | null = null;
  if (permintaanId) {
    permintaan = await q1<Row>(
      `SELECT p.*, peminta.nama peminta_nama FROM permintaan_surat p
       JOIN users peminta ON peminta.id = p.peminta_id WHERE p.id = ?`, [permintaanId],
    );
  }
  if (!dipilih) {
    return html(layout('Surat Keluar', u, '<div class="card"><h1>Belum ada templat aktif</h1><p class="muted">Admin perlu mengaktifkan templat di menu Templat Surat.</p></div>'));
  }
  return html(layout('Surat Keluar', u, `${pesanFlash(query)}
    <div class="card" style="max-width:720px"><h1>Buat Surat Keluar</h1>
    ${permintaan ? `<p><span class="pill warn">Dari permintaan ${esc(permintaan.peminta_nama)}</span></p><p class="muted">Jenis: ${esc(permintaan.jenis)} · Keperluan: ${esc(permintaan.keperluan)}${permintaan.data_pendukung ? ` · Data pendukung: ${esc(permintaan.data_pendukung)}` : ''}</p>` : ''}
    <form method="get" action="/surat-keluar/baru">
    ${permintaanId ? `<input type="hidden" name="permintaan" value="${permintaanId}">` : ''}
    <label>Templat</label><div class="row"><select name="templat">
      ${templat.map((t) => `<option value="${t.id}"${t.id === dipilih.id ? ' selected' : ''}>${esc(t.nama)} (${esc(t.kategori)})</option>`).join('')}
    </select><button class="btn ghost" style="flex:none">Pakai Templat</button></div></form>
    <form method="post" action="/surat-keluar">
    <input type="hidden" name="templat_id" value="${dipilih.id}">
    ${permintaanId ? `<input type="hidden" name="permintaan_id" value="${permintaanId}">` : ''}
    <label>Perihal surat</label><input name="perihal" required maxlength="255" value="${esc(permintaan?.jenis || dipilih.nama)}">
    ${formVariabel(dipilih.isi, {})}
    <label>Tanda tangan</label><select name="tanda_tangan">
      <option value="BASAH">Basah — cetak, tanda tangan, unggah pindaian hasil</option>
      <option value="GAMBAR">Gambar tanda tangan ditempel di cetakan</option>
    </select>
    <div style="margin-top:16px"><button class="btn">Simpan sebagai Draf</button></div></form>
    <h2 style="margin-top:22px">Isi templat</h2><div class="isi-surat card" style="background:var(--card2)">${esc(dipilih.isi)}</div>
    </div>`));
});

app.post('/surat-keluar', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang membuat surat keluar.');
  const b = body as any;
  const templat = await q1<Row>('SELECT * FROM templat_surat WHERE id = ? AND aktif = 1', [Number(b.templat_id)]);
  const perihal = String(b.perihal || '').trim();
  if (!templat || !perihal) return alih(set, denganGalat('/surat-keluar/baru', 'Templat dan perihal wajib dipilih/diisi.'));
  const nilai = variabelDariBody(b, templat.isi);
  const sistem = await nilaiSistemSurat();
  const { teks } = renderTemplat(templat.isi, nilai, sistem);
  const permintaanId = Number(b.permintaan_id) || null;
  const r: any = await q(
    `INSERT INTO surat_keluar (templat_id, perihal, variabel, isi_templat, isi_final, tanda_tangan, dibuat_oleh, permintaan_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [templat.id, perihal, JSON.stringify(nilai), templat.isi, teks,
     b.tanda_tangan === 'GAMBAR' ? 'GAMBAR' : 'BASAH', u.id, permintaanId],
  );
  const id = Number(r.insertId);
  if (permintaanId) {
    await q(
      "UPDATE permintaan_surat SET surat_keluar_id = ?, status = 'DIPROSES', diproses_oleh = ? WHERE id = ? AND status IN ('DIAJUKAN','DIPROSES')",
      [id, u.id, permintaanId],
    );
  }
  await logAktivitas(u.id, 'surat_keluar_buat', 'surat_keluar', id, null, { perihal, templat: templat.nama });
  return alih(set, denganPesan(`/surat-keluar/${id}`, 'Draf surat keluar tersimpan. Periksa pratinjau, lalu ajukan ke kepala sekolah.'));
});

app.get('/surat-keluar/:id', async ({ user, params, query }) => {
  const u = needLogin(user);
  const s = await bolehLihatSuratKeluar(u, Number(params.id));
  if (!s) return halamanGalat(u, 'Tidak ditemukan / tidak berwenang', 'Surat keluar itu tidak ada atau bukan untuk Anda.', 404);
  const nilai = typeof s.variabel === 'string' ? JSON.parse(s.variabel) : s.variabel;
  const sistem = await nilaiSistemSurat(s);
  const { teks, belumTerisi } = renderTemplat(s.isi_templat, nilai, sistem);
  const bisaUbah = isTu(u) && ['DRAF', 'DITOLAK'].includes(s.status);
  const adaGambarTtd = !!(await getSetting('tanda_tangan_kepsek_path', ''));
  return html(layout('Surat Keluar', u, `${pesanFlash(query)}
    <div class="card"><h1>${esc(s.perihal)}</h1>
    <p>${pillStatus(s.status)} <span class="pill">Nomor: ${esc(s.nomor_surat || 'belum terbit')}</span>
    <span class="pill">Tanda tangan: ${s.tanda_tangan === 'GAMBAR' ? 'gambar ditempel' : 'basah'}</span>
    ${s.templat_nama ? `<span class="pill">Templat: ${esc(s.templat_nama)}</span>` : ''}</p>
    ${s.status === 'DITOLAK' && s.catatan_penolakan ? `<p style="color:var(--bad)">Ditolak kepala sekolah: ${esc(s.catatan_penolakan)}</p>` : ''}
    ${s.status === 'BATAL' && s.alasan_batal ? `<p style="color:var(--bad)">Dibatalkan: ${esc(s.alasan_batal)} (nomor tidak dipakai ulang)</p>` : ''}
    ${belumTerisi.length ? `<p style="color:var(--warn)">Variabel belum terisi: ${belumTerisi.map((v) => esc(labelVariabel(v))).join(', ')}. Lengkapi sebelum diajukan.</p>` : ''}
    ${s.tanda_tangan === 'GAMBAR' && !adaGambarTtd ? '<p style="color:var(--warn)">Gambar tanda tangan kepsek belum diunggah admin (Admin &gt; Pengaturan); cetakan akan tanpa gambar tanda tangan.</p>' : ''}
    <div class="aksi">
      <a class="btn ghost" href="/surat-keluar/${s.id}/cetak" target="_blank" rel="noopener">Pratinjau / Cetak Berkop</a>
      ${s.berkas_tanda_tangan_path ? `<a class="btn ghost" href="/surat-keluar/${s.id}/berkas-tanda-tangan">Unduh pindaian bertanda tangan</a>` : ''}
    </div>
    ${bisaUbah ? `<h2 style="margin-top:20px">Ubah Draf</h2>
      <form method="post" action="/surat-keluar/${s.id}/ubah">
      <label>Perihal surat</label><input name="perihal" required maxlength="255" value="${esc(s.perihal)}">
      ${formVariabel(s.isi_templat, nilai)}
      <label>Tanda tangan</label><select name="tanda_tangan">
        <option value="BASAH"${s.tanda_tangan === 'BASAH' ? ' selected' : ''}>Basah — cetak, tanda tangan, unggah pindaian hasil</option>
        <option value="GAMBAR"${s.tanda_tangan === 'GAMBAR' ? ' selected' : ''}>Gambar tanda tangan ditempel di cetakan</option>
      </select>
      <div class="aksi"><button class="btn">Simpan Perubahan</button></div></form>
      <form method="post" action="/surat-keluar/${s.id}/ajukan" style="margin-top:10px">
      <button class="btn ok">Ajukan ke Kepala Sekolah</button></form>` : ''}
    ${isKepsek(u) && s.status === 'DIAJUKAN' ? `<h2 style="margin-top:20px">Persetujuan Kepala Sekolah</h2>
      <div class="aksi">
      <form method="post" action="/surat-keluar/${s.id}/setujui"><button class="btn ok">Setujui</button></form>
      </div>
      <form method="post" action="/surat-keluar/${s.id}/tolak">
      <label>Catatan penolakan (wajib bila menolak)</label><input name="catatan" maxlength="500" placeholder="Mis. Nama siswa belum sesuai data.">
      <div class="aksi"><button class="btn danger">Tolak dengan Catatan</button></div></form>` : ''}
    ${isTu(u) && s.status === 'DISETUJUI' ? `<h2 style="margin-top:20px">Terbitkan Bernomor</h2>
      <p class="muted">Nomor surat berikutnya diterbitkan transaksional saat tombol ini ditekan.</p>
      <form method="post" action="/surat-keluar/${s.id}/terbitkan"><button class="btn ok">Terbitkan Surat Bernomor</button></form>` : ''}
    ${isTu(u) && s.status === 'TERBIT' && s.tanda_tangan === 'BASAH' ? `<h2 style="margin-top:20px">Unggah Pindaian Bertanda Tangan Basah</h2>
      <form method="post" action="/surat-keluar/${s.id}/unggah-tanda-tangan" enctype="multipart/form-data">
      <label>Pindaian hasil tanda tangan (PDF/gambar, maks 10 MB)</label>
      <input name="berkas" type="file" required accept=".pdf,.jpg,.jpeg,.png,.webp">
      <div class="aksi"><button class="btn">Unggah Pindaian</button></div></form>` : ''}
    ${isTu(u) && s.status === 'TERBIT' ? `<h2 style="margin-top:20px">Batalkan Surat</h2>
      <form method="post" action="/surat-keluar/${s.id}/batal" data-konfirmasi="Batalkan surat ini? Nomornya tidak akan dipakai ulang.">
      <label>Alasan pembatalan</label><input name="alasan" required maxlength="500">
      <div class="aksi"><button class="btn danger">Batalkan Surat</button></div></form>` : ''}
    </div>
    <div class="card"><h2>Pratinjau Isi</h2><div class="isi-surat">${esc(teks)}</div></div>`));
});

app.post('/surat-keluar/:id/ubah', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang mengubah draf.');
  const s = await q1<Row>('SELECT * FROM surat_keluar WHERE id = ?', [params.id]);
  if (!s || !['DRAF', 'DITOLAK'].includes(s.status)) {
    return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Surat ini tidak bisa diubah pada status sekarang.'));
  }
  const b = body as any;
  const perihal = String(b.perihal || '').trim();
  if (!perihal) return alih(set, denganGalat(`/surat-keluar/${s.id}`, 'Perihal wajib diisi.'));
  const nilai = variabelDariBody(b, s.isi_templat);
  const { teks } = renderTemplat(s.isi_templat, nilai, await nilaiSistemSurat(s));
  await q(
    "UPDATE surat_keluar SET perihal = ?, variabel = ?, isi_final = ?, tanda_tangan = ?, status = 'DRAF', catatan_penolakan = NULL WHERE id = ?",
    [perihal, JSON.stringify(nilai), teks, b.tanda_tangan === 'GAMBAR' ? 'GAMBAR' : 'BASAH', s.id],
  );
  await logAktivitas(u.id, 'surat_keluar_ubah', 'surat_keluar', s.id, null, { perihal });
  return alih(set, denganPesan(`/surat-keluar/${s.id}`, 'Draf disimpan.'));
});

app.post('/surat-keluar/:id/ajukan', async ({ user, params, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang mengajukan surat.');
  const s = await q1<Row>('SELECT * FROM surat_keluar WHERE id = ?', [params.id]);
  if (!s || !['DRAF', 'DITOLAK'].includes(s.status)) {
    return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Surat ini tidak bisa diajukan pada status sekarang.'));
  }
  const nilai = typeof s.variabel === 'string' ? JSON.parse(s.variabel) : s.variabel;
  const { belumTerisi } = renderTemplat(s.isi_templat, nilai, await nilaiSistemSurat(s));
  if (belumTerisi.length) {
    return alih(set, denganGalat(`/surat-keluar/${s.id}`, `Variabel belum terisi: ${belumTerisi.map(labelVariabel).join(', ')}. Lengkapi dulu sebelum diajukan.`));
  }
  await q(
    "UPDATE surat_keluar SET status = 'DIAJUKAN', diajukan_oleh = ?, catatan_penolakan = NULL WHERE id = ?",
    [u.id, s.id],
  );
  await logAktivitas(u.id, 'surat_keluar_ajukan', 'surat_keluar', s.id);
  return alih(set, denganPesan(`/surat-keluar/${s.id}`, 'Surat diajukan; menunggu persetujuan kepala sekolah.'));
});

app.post('/surat-keluar/:id/setujui', async ({ user, params, set }) => {
  const u = needLogin(user);
  if (!isKepsek(u)) return halamanGalat(u, 'Tidak berwenang', 'Persetujuan hanya oleh kepala sekolah (flag kepsek) atau admin.');
  const r: any = await q(
    "UPDATE surat_keluar SET status = 'DISETUJUI', disetujui_oleh = ? WHERE id = ? AND status = 'DIAJUKAN'",
    [u.id, params.id],
  );
  if (!Number(r.affectedRows)) {
    return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Surat ini tidak sedang menunggu persetujuan.'));
  }
  await logAktivitas(u.id, 'surat_keluar_setujui', 'surat_keluar', Number(params.id));
  return alih(set, denganPesan(`/surat-keluar/${params.id}`, 'Surat disetujui. Staf TU menerbitkannya bernomor.'));
});

app.post('/surat-keluar/:id/tolak', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (!isKepsek(u)) return halamanGalat(u, 'Tidak berwenang', 'Penolakan hanya oleh kepala sekolah (flag kepsek) atau admin.');
  const catatan = String((body as any).catatan || '').trim();
  if (!catatan) return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Catatan penolakan wajib diisi agar TU tahu yang harus dibetulkan.'));
  const r: any = await q(
    "UPDATE surat_keluar SET status = 'DITOLAK', catatan_penolakan = ? WHERE id = ? AND status = 'DIAJUKAN'",
    [catatan, params.id],
  );
  if (!Number(r.affectedRows)) {
    return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Surat ini tidak sedang menunggu persetujuan.'));
  }
  await logAktivitas(u.id, 'surat_keluar_tolak', 'surat_keluar', Number(params.id), null, { catatan });
  return alih(set, denganPesan(`/surat-keluar/${params.id}`, 'Surat ditolak dengan catatan; TU dapat membetulkan lalu mengajukan lagi.'));
});

app.post('/surat-keluar/:id/terbitkan', async ({ user, params, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang menerbitkan surat bernomor.');
  const s = await q1<Row>('SELECT * FROM surat_keluar WHERE id = ?', [params.id]);
  if (!s || s.status !== 'DISETUJUI') {
    return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Surat hanya bisa diterbitkan sesudah disetujui kepala sekolah.'));
  }
  const tanggal = todayStr();
  const tahun = Number(tanggal.slice(0, 4));
  const pola = await getSetting('format_nomor', '421.3/{urut}/SMPN1P/{tahun}');
  const nilai = typeof s.variabel === 'string' ? JSON.parse(s.variabel) : s.variabel;
  const conn = await pool.getConnection();
  let nomorSurat = '';
  try {
    await conn.beginTransaction();
    const [cek]: any = await conn.query(
      "SELECT status FROM surat_keluar WHERE id = ? FOR UPDATE", [s.id],
    );
    if (!cek.length || cek[0].status !== 'DISETUJUI') {
      await conn.rollback();
      return alih(set, denganGalat(`/surat-keluar/${s.id}`, 'Status surat berubah; muat ulang halaman.'));
    }
    await conn.query(
      "INSERT INTO penomoran (lingkup, tahun, terakhir) VALUES ('KELUAR', ?, 0) ON DUPLICATE KEY UPDATE terakhir = terakhir",
      [tahun],
    );
    const [rows]: any = await conn.query(
      "SELECT terakhir FROM penomoran WHERE lingkup = 'KELUAR' AND tahun = ? FOR UPDATE", [tahun],
    );
    const urut = Number(rows[0].terakhir) + 1;
    await conn.query(
      "UPDATE penomoran SET terakhir = ? WHERE lingkup = 'KELUAR' AND tahun = ?", [urut, tahun],
    );
    nomorSurat = formatNomorSurat(pola, urut, tanggal);
    const sistem = await nilaiSistemSurat({ ...s, nomor_surat: nomorSurat, tanggal_surat: tanggal });
    const { teks } = renderTemplat(s.isi_templat, nilai, sistem);
    await conn.query(
      `UPDATE surat_keluar SET status = 'TERBIT', nomor_urut = ?, tahun = ?, nomor_surat = ?,
         tanggal_surat = ?, isi_final = ?, diterbitkan_oleh = ? WHERE id = ?`,
      [urut, tahun, nomorSurat, tanggal, teks, u.id, s.id],
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
  await logAktivitas(u.id, 'surat_keluar_terbit', 'surat_keluar', s.id, null, { nomor_surat: nomorSurat });
  return alih(set, denganPesan(`/surat-keluar/${s.id}`, `Surat terbit dengan nomor ${nomorSurat}.`));
});

app.post('/surat-keluar/:id/batal', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang membatalkan surat.');
  const alasan = String((body as any).alasan || '').trim();
  if (!alasan) return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Alasan pembatalan wajib diisi.'));
  const r: any = await q(
    "UPDATE surat_keluar SET status = 'BATAL', alasan_batal = ? WHERE id = ? AND status = 'TERBIT'",
    [alasan, params.id],
  );
  if (!Number(r.affectedRows)) {
    return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Hanya surat terbit yang bisa dibatalkan.'));
  }
  await logAktivitas(u.id, 'surat_keluar_batal', 'surat_keluar', Number(params.id), null, { alasan });
  return alih(set, denganPesan(`/surat-keluar/${params.id}`, 'Surat dibatalkan; nomornya tidak dipakai ulang.'));
});

app.post('/surat-keluar/:id/unggah-tanda-tangan', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang mengunggah pindaian bertanda tangan.');
  const s = await q1<Row>('SELECT * FROM surat_keluar WHERE id = ?', [params.id]);
  if (!s || s.status !== 'TERBIT') {
    return alih(set, denganGalat(`/surat-keluar/${params.id}`, 'Pindaian bertanda tangan hanya untuk surat terbit.'));
  }
  const unggahan = await ambilUnggahan(body as any, 'berkas');
  if (!unggahan) return alih(set, denganGalat(`/surat-keluar/${s.id}`, 'Pilih berkas pindaian dulu.'));
  let berkas;
  try {
    berkas = await simpanBerkas(unggahan);
  } catch (e) {
    return alih(set, denganGalat(`/surat-keluar/${s.id}`, e instanceof Error ? e.message : 'Berkas tidak valid.'));
  }
  if (s.berkas_tanda_tangan_path) {
    await unlink(pathBerkas(s.berkas_tanda_tangan_path) || '').catch(() => {});
  }
  await q(
    `UPDATE surat_keluar SET berkas_tanda_tangan_nama = ?, berkas_tanda_tangan_path = ?,
       berkas_tanda_tangan_mime = ?, berkas_tanda_tangan_ukuran = ? WHERE id = ?`,
    [berkas.namaAsli, berkas.path, berkas.mime, berkas.ukuran, s.id],
  );
  await logAktivitas(u.id, 'surat_keluar_pindaian_ttd', 'surat_keluar', s.id, null, { berkas: berkas.namaAsli });
  return alih(set, denganPesan(`/surat-keluar/${s.id}`, 'Pindaian bertanda tangan basah tersimpan sebagai arsip final.'));
});

app.get('/surat-keluar/:id/berkas-tanda-tangan', async ({ user, params }) => {
  const u = needLogin(user);
  const s = await bolehLihatSuratKeluar(u, Number(params.id));
  if (!s || !s.berkas_tanda_tangan_path) return halamanGalat(u, 'Tidak ditemukan', 'Pindaian bertanda tangan itu tidak ada.', 404);
  await logAktivitas(u.id, 'surat_keluar_unduh_ttd', 'surat_keluar', s.id);
  return responBerkas(s.berkas_tanda_tangan_path, s.berkas_tanda_tangan_nama || 'surat-bertanda-tangan', s.berkas_tanda_tangan_mime);
});

// Cetak berkop: halaman HTML siap cetak; PDF lewat "Cetak > Simpan
// sebagai PDF" peramban, tampilannya sama persis.
app.get('/surat-keluar/:id/cetak', async ({ user, params }) => {
  const u = needLogin(user);
  const s = await bolehLihatSuratKeluar(u, Number(params.id));
  if (!s) return halamanGalat(u, 'Tidak ditemukan / tidak berwenang', 'Surat keluar itu tidak ada atau bukan untuk Anda.', 404);
  const [alamat, telepon, email, situs, namaKepsek, nipKepsek, ttdPath] = await Promise.all([
    getSetting('kop_alamat', ''), getSetting('kop_telepon', ''),
    getSetting('kop_email', ''), getSetting('kop_situs', ''),
    getSetting('nama_kepsek', ''), getSetting('nip_kepsek', ''),
    getSetting('tanda_tangan_kepsek_path', ''),
  ]);
  const kontak = [alamat, telepon ? `Telp. ${telepon}` : '', email, situs].filter(Boolean).join(' · ');
  const nilai = typeof s.variabel === 'string' ? JSON.parse(s.variabel) : s.variabel;
  const { teks } = renderTemplat(s.isi_templat, nilai, await nilaiSistemSurat(s));
  const tanggalTampil = s.tanggal_surat ? tanggalIndonesia(tanggalStr(s.tanggal_surat)) : tanggalIndonesia(todayStr());
  const gambarTtd = s.tanda_tangan === 'GAMBAR' && ttdPath
    ? `<img src="/tanda-tangan-kepsek" alt="Tanda tangan kepala sekolah">`
    : '<div class="ruang-ttd"></div>';
  return html(layout('Cetak Surat', u, `
    <div class="noprint" style="max-width:820px;margin:0 auto 12px">
      <button class="btn" onclick="window.print()">Cetak / Simpan PDF</button>
      ${s.status !== 'TERBIT' ? '<span class="pill warn">Belum terbit — nomor belum ada</span>' : ''}
    </div>
    <div class="lembar-cetak">
      <div class="kop"><div class="sekolah">${esc(namaSekolahTampil().toUpperCase())}</div>
      ${kontak ? `<div class="kecil">${esc(kontak)}</div>` : ''}</div>
      <div class="isi-surat">${esc(teks)}</div>
      <div class="ttd"><div class="blok">
        <div>${esc(namaSekolahTampil())}, ${esc(tanggalTampil)}</div>
        <div>Kepala Sekolah,</div>
        ${gambarTtd}
        <div><b>${esc(namaKepsek || '…………………………')}</b></div>
        ${nipKepsek ? `<div>NIP. ${esc(nipKepsek)}</div>` : ''}
      </div></div>
    </div>`));
});

app.get('/tanda-tangan-kepsek', async ({ user }) => {
  const u = needLogin(user);
  if (!isTu(u) && !isKepsek(u) && u.peran !== 'GURU' && u.peran !== 'ORTU') {
    return halamanGalat(u, 'Tidak berwenang', 'Gambar tanda tangan hanya tampil di surat resmi.');
  }
  const ttdPath = await getSetting('tanda_tangan_kepsek_path', '');
  const path = ttdPath ? pathBerkas(ttdPath) : null;
  if (!path || !existsSync(path)) return new Response('Tidak ada', { status: 404 });
  return new Response(Bun.file(path), {
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
});

// ---------- Templat surat (admin mengelola; TU memakai) ----------
app.get('/templat', async ({ user, query }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Templat surat hanya untuk staf TU dan admin.');
  const rows = await q<Row>('SELECT * FROM templat_surat ORDER BY aktif DESC, kategori, nama');
  return html(layout('Templat Surat', u, `${pesanFlash(query)}
    <div class="card"><h1>Templat Surat</h1>
    <p class="muted">Variabel ditulis <code>{{nama_variabel}}</code>. Variabel sistem: <code>{{nomor_surat}}</code>, <code>{{tanggal_surat}}</code>, <code>{{nama_sekolah}}</code>, <code>{{nama_kepsek}}</code>, <code>{{nip_kepsek}}</code> — terisi otomatis. ${isAdmin(u) ? 'Anda admin: boleh menambah, mengubah, menonaktifkan, dan mengimpor templat.' : 'Perubahan templat hanya oleh admin; Anda memakai templat aktif untuk membuat surat keluar.'}</p>
    ${rows.map((t) => `<div style="border-bottom:1px solid var(--line);padding:12px 0">
      <p style="margin:0"><b>${esc(t.nama)}</b> <span class="pill">${esc(t.kategori)}</span>
      ${t.bawaan ? '<span class="pill">Bawaan</span>' : ''}
      ${t.aktif ? '<span class="pill ok">Aktif</span>' : '<span class="pill bad">Nonaktif</span>'}</p>
      <p class="muted" style="margin:6px 0">Variabel: ${deteksiVariabel(t.isi).map((v) => `<code>{{${esc(v)}}}</code>`).join(' ') || 'tidak ada'}</p>
      <div class="aksi">
        ${t.aktif ? `<a class="btn ghost" href="/surat-keluar/baru?templat=${t.id}">Buat Surat dari Templat Ini</a>` : ''}
        ${isAdmin(u) ? `<a class="btn ghost" href="/templat/${t.id}/ubah">Ubah</a>
        <form method="post" action="/templat/${t.id}/${t.aktif ? 'nonaktifkan' : 'aktifkan'}">
          <button class="btn ${t.aktif ? 'danger' : 'ok'}">${t.aktif ? 'Nonaktifkan' : 'Aktifkan'}</button></form>` : ''}
      </div></div>`).join('') || '<p class="muted">Belum ada templat.</p>'}
    </div>
    ${isAdmin(u) ? `<div class="card"><h2>Tambah Templat</h2>
      <form method="post" action="/templat">
      <label>Nama templat</label><input name="nama" required maxlength="128">
      <label>Kategori</label><input name="kategori" maxlength="64" placeholder="Mis. Keterangan, Undangan, Tugas">
      <label>Isi templat (dengan variabel {{...}})</label><textarea name="isi" required style="min-height:180px" placeholder="SURAT KETERANGAN&#10;Nomor: {{nomor_surat}}&#10;&#10;Menerangkan bahwa {{nama}} …"></textarea>
      <div style="margin-top:12px"><button class="btn">Tambah Templat</button></div></form></div>
    <div class="card"><h2>Impor Templat dari CSV</h2>
      <p class="muted">Header persis <code>nama,kategori,isi</code> (koma, bukan titik koma). Di dalam isi, <code>\\n</code> menjadi baris baru. Nama yang sudah ada dilaporkan gagal, tidak ditimpa diam-diam.</p>
      <p><a class="btn ghost" href="/templat/template.csv">Unduh Templat CSV</a></p>
      <form method="post" action="/templat/impor" enctype="multipart/form-data">
      <label>Unggah berkas CSV (cara utama)</label><input name="berkas_csv" type="file" accept=".csv,text/csv">
      <label>atau tempel teks CSV</label><textarea name="csv" placeholder="nama,kategori,isi"></textarea>
      <div style="margin-top:12px"><button class="btn">Impor Templat</button></div></form></div>` : ''}`));
});

app.get('/templat/template.csv', async ({ user }) => {
  const u = needLogin(user);
  if (!isAdmin(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya admin yang mengimpor templat.');
  return new Response(TEMPLATE_TEMPLAT_CSV, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="templat-surat.csv"' },
  });
});

app.post('/templat', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (!isAdmin(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya admin yang menambah templat.');
  const b = body as any;
  const nama = String(b.nama || '').trim();
  const kategori = String(b.kategori || '').trim() || 'Umum';
  const isi = String(b.isi || '').trim();
  if (!nama || !isi) return alih(set, denganGalat('/templat', 'Nama dan isi templat wajib diisi.'));
  const ada = await q1<Row>('SELECT id FROM templat_surat WHERE nama = ?', [nama]);
  if (ada) return alih(set, denganGalat('/templat', `Templat bernama "${nama}" sudah ada; pakai nama lain atau ubah yang lama.`));
  const r: any = await q(
    'INSERT INTO templat_surat (nama, kategori, isi) VALUES (?, ?, ?)', [nama, kategori, isi],
  );
  await logAktivitas(u.id, 'templat_buat', 'templat_surat', Number(r.insertId), null, { nama });
  return alih(set, denganPesan('/templat', `Templat "${nama}" ditambahkan dengan variabel: ${deteksiVariabel(isi).join(', ') || 'tidak ada'}.`));
});

app.get('/templat/:id/ubah', async ({ user, params, query }) => {
  const u = needLogin(user);
  if (!isAdmin(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya admin yang mengubah templat.');
  const t = await q1<Row>('SELECT * FROM templat_surat WHERE id = ?', [params.id]);
  if (!t) return halamanGalat(u, 'Tidak ditemukan', 'Templat itu tidak ada.', 404);
  return html(layout('Templat Surat', u, `${pesanFlash(query)}
    <div class="card" style="max-width:720px"><h1>Ubah Templat</h1>
    <p class="muted">Surat yang sudah dibuat tidak ikut berubah; perubahan berlaku untuk surat baru.</p>
    <form method="post" action="/templat/${t.id}/ubah">
    <label>Nama templat</label><input name="nama" required maxlength="128" value="${esc(t.nama)}">
    <label>Kategori</label><input name="kategori" maxlength="64" value="${esc(t.kategori)}">
    <label>Isi templat</label><textarea name="isi" required style="min-height:260px">${esc(t.isi)}</textarea>
    <p class="muted">Variabel terdeteksi: ${deteksiVariabel(t.isi).map((v) => `<code>{{${esc(v)}}}</code>`).join(' ') || 'tidak ada'}</p>
    <div style="margin-top:12px"><button class="btn">Simpan Templat</button> <a class="btn ghost" href="/templat">Kembali</a></div>
    </form></div>`));
});

app.post('/templat/:id/ubah', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (!isAdmin(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya admin yang mengubah templat.');
  const b = body as any;
  const nama = String(b.nama || '').trim();
  const kategori = String(b.kategori || '').trim() || 'Umum';
  const isi = String(b.isi || '').trim();
  if (!nama || !isi) return alih(set, denganGalat(`/templat/${params.id}/ubah`, 'Nama dan isi templat wajib diisi.'));
  const bentrok = await q1<Row>('SELECT id FROM templat_surat WHERE nama = ? AND id != ?', [nama, params.id]);
  if (bentrok) return alih(set, denganGalat(`/templat/${params.id}/ubah`, `Nama "${nama}" sudah dipakai templat lain.`));
  await q('UPDATE templat_surat SET nama = ?, kategori = ?, isi = ? WHERE id = ?', [nama, kategori, isi, params.id]);
  await logAktivitas(u.id, 'templat_ubah', 'templat_surat', Number(params.id), null, { nama });
  return alih(set, denganPesan('/templat', `Templat "${nama}" disimpan.`));
});

for (const aksi of ['nonaktifkan', 'aktifkan'] as const) {
  app.post(`/templat/:id/${aksi}`, async ({ user, params, set }) => {
    const u = needLogin(user);
    if (!isAdmin(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya admin yang mengubah status templat.');
    await q('UPDATE templat_surat SET aktif = ? WHERE id = ?', [aksi === 'aktifkan' ? 1 : 0, params.id]);
    await logAktivitas(u.id, `templat_${aksi}`, 'templat_surat', Number(params.id));
    return alih(set, denganPesan('/templat', aksi === 'aktifkan' ? 'Templat diaktifkan.' : 'Templat dinonaktifkan; surat lama tetap utuh.'));
  });
}

app.post('/templat/impor', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (!isAdmin(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya admin yang mengimpor templat.');
  let teks = '';
  try {
    teks = await csvDariForm(body as any);
  } catch (e) {
    return alih(set, denganGalat('/templat', e instanceof Error ? e.message : 'CSV tidak terbaca.'));
  }
  if (!teks.trim()) return alih(set, denganGalat('/templat', 'Unggah berkas CSV atau tempel teks CSV dulu.'));
  const { templat, gagal } = parseTemplatCsv(teks);
  const gagalSemua: BarisGagal[] = [...gagal];
  let dibuat = 0;
  for (const t of templat) {
    const ada = await q1<Row>('SELECT id FROM templat_surat WHERE nama = ?', [t.nama]);
    if (ada) {
      gagalSemua.push({ baris: 0, kunci: t.nama, pesan: 'Nama templat sudah ada di GezyTU; tidak ditimpa. Ubah lewat tombol Ubah bila memang mau diganti.' });
      continue;
    }
    const r: any = await q(
      'INSERT INTO templat_surat (nama, kategori, isi) VALUES (?, ?, ?)', [t.nama, t.kategori, t.isi],
    );
    await logAktivitas(u.id, 'templat_impor', 'templat_surat', Number(r.insertId), null, { nama: t.nama });
    dibuat++;
  }
  const ringkasan = `Impor selesai: ${dibuat} templat dibuat, ${gagalSemua.length} baris gagal.`;
  const rincian = gagalSemua.length
    ? `<div class="card"><h1>Laporan Impor Templat</h1><p>${esc(ringkasan)}</p>
       <h2>Baris Gagal (${gagalSemua.length})</h2>
       <div class="tabel-bungkus"><table><tr><th>Baris</th><th>Nama</th><th>Alasan</th></tr>
       ${gagalSemua.map((g) => `<tr><td>${g.baris || '-'}</td><td>${esc(g.kunci)}</td><td>${esc(g.pesan)}</td></tr>`).join('')}
       </table></div><p><a class="btn" href="/templat">Kembali ke Templat</a></p></div>`
    : `<div class="card"><h1>Laporan Impor Templat</h1><p>${esc(ringkasan)}</p><p><a class="btn" href="/templat">Kembali ke Templat</a></p></div>`;
  return html(layout('Templat Surat', u, rincian));
});

// ---------- Arsip digital ----------
const HAK_ARSIP: Record<string, string> = {
  ADMIN: 'Admin saja',
  ADMIN_TU: 'Admin + staf TU',
  STAF: 'Admin, TU, guru',
  SEMUA: 'Semua pengguna login',
};

function bolehLihatArsip(u: User, hak: string): boolean {
  if (u.peran === 'ADMIN') return true;
  if (hak === 'ADMIN') return false;
  if (hak === 'ADMIN_TU') return u.peran === 'TU';
  if (hak === 'STAF') return u.peran === 'TU' || u.peran === 'GURU';
  return true; // SEMUA
}

app.get('/arsip', async ({ user, query }) => {
  const u = needLogin(user);
  const cari = String(query?.q || '').trim();
  const kategori = String(query?.kategori || '').trim();
  const tahun = String(query?.tahun || '').trim();
  const semua = await q<Row>(
    `SELECT a.*, pengunggah.nama pengunggah_nama FROM arsip a
     LEFT JOIN users pengunggah ON pengunggah.id = a.diunggah_oleh
     WHERE (? = '' OR a.judul LIKE ? OR a.kata_kunci LIKE ?)
       AND (? = '' OR a.kategori = ?)
       AND (? = '' OR a.tahun = ?)
     ORDER BY a.tahun DESC, a.id DESC LIMIT 300`,
    [cari, `%${cari}%`, `%${cari}%`, kategori, kategori, tahun, Number(tahun) || 0],
  );
  const rows = semua.filter((r) => bolehLihatArsip(u, r.hak_akses));
  const kategoriAda = await q<Row>('SELECT DISTINCT kategori FROM arsip ORDER BY kategori');
  const tahunIni = new Date().getFullYear();
  return html(layout('Arsip Digital', u, `${pesanFlash(query)}
    <div class="card"><h1>Arsip Digital</h1>
    <form method="get" action="/arsip"><div class="row">
      <input name="q" value="${esc(cari)}" placeholder="Cari judul atau kata kunci">
      <select name="kategori"><option value="">Semua kategori</option>
      ${kategoriAda.map((k) => `<option value="${esc(k.kategori)}"${kategori === k.kategori ? ' selected' : ''}>${esc(k.kategori)}</option>`).join('')}
      </select>
      <input name="tahun" value="${esc(tahun)}" placeholder="Tahun" inputmode="numeric" style="max-width:120px">
      <button class="btn ghost" style="flex:none">Cari</button>
    </div></form>
    ${rows.length ? `<div class="tabel-bungkus"><table><tr><th>Judul</th><th>Kategori</th><th>Tahun</th><th>Hak akses</th><th>Berkas</th><th></th></tr>
    ${rows.map((r) => `<tr><td>${esc(r.judul)}${r.kata_kunci ? `<br><span class="muted">${esc(r.kata_kunci)}</span>` : ''}</td>
      <td>${esc(r.kategori)}</td><td>${r.tahun}</td><td>${esc(HAK_ARSIP[r.hak_akses] || r.hak_akses)}</td>
      <td>${esc(r.berkas_nama_asli)}<br><span class="muted">${ukuranTampil(Number(r.berkas_ukuran))}</span></td>
      <td><a href="/arsip/${r.id}/unduh">Unduh</a>
      ${isTu(u) ? `<form method="post" action="/arsip/${r.id}/hapus" data-konfirmasi="Hapus arsip ini beserta berkasnya?" style="display:inline"><button class="btn danger" style="padding:6px 10px;min-height:36px">Hapus</button></form>` : ''}</td></tr>`).join('')}
    </table></div><p class="muted">Menampilkan ${rows.length} arsip yang boleh Anda lihat${semua.length >= 300 ? ' (hasil dibatasi 300; persempit pencarian)' : ''}.</p>`
    : '<p class="muted">Tidak ada arsip yang cocok / boleh Anda lihat.</p>'}
    </div>
    ${isTu(u) ? `<div class="card"><h2>Unggah Arsip</h2>
      <form method="post" action="/arsip" enctype="multipart/form-data">
      <label>Judul dokumen</label><input name="judul" required maxlength="255">
      <div class="row"><div><label>Kategori</label><input name="kategori" required maxlength="96" list="daftar-kategori" placeholder="Mis. SK, Ijazah, Surat Keputusan">
      <datalist id="daftar-kategori">${kategoriAda.map((k) => `<option value="${esc(k.kategori)}">`).join('')}</datalist></div>
      <div><label>Tahun</label><input name="tahun" type="number" required value="${tahunIni}" min="1990" max="2100"></div></div>
      <label>Kata kunci (bila ada)</label><input name="kata_kunci" maxlength="255" placeholder="Mis. nama pegawai, nomor SK">
      <label>Hak akses</label><select name="hak_akses">
        ${Object.entries(HAK_ARSIP).map(([k, label]) => `<option value="${k}"${k === 'ADMIN_TU' ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
      <label>Berkas (PDF/gambar/dokumen, maks 10 MB)</label>
      <input name="berkas" type="file" required accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.odt">
      <div style="margin-top:12px"><button class="btn">Unggah ke Arsip</button></div></form></div>` : ''}`));
});

app.post('/arsip', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang mengunggah arsip.');
  const b = body as any;
  const judul = String(b.judul || '').trim();
  const kategori = String(b.kategori || '').trim();
  const tahun = Number(b.tahun);
  const hak = HAK_ARSIP[String(b.hak_akses)] ? String(b.hak_akses) : 'ADMIN_TU';
  if (!judul || !kategori || !Number.isInteger(tahun) || tahun < 1990 || tahun > 2100) {
    return alih(set, denganGalat('/arsip', 'Judul, kategori, dan tahun yang masuk akal wajib diisi.'));
  }
  const unggahan = await ambilUnggahan(b, 'berkas');
  if (!unggahan) return alih(set, denganGalat('/arsip', 'Pilih berkas arsip dulu.'));
  let berkas;
  try {
    berkas = await simpanBerkas(unggahan);
  } catch (e) {
    return alih(set, denganGalat('/arsip', e instanceof Error ? e.message : 'Berkas tidak valid.'));
  }
  const r: any = await q(
    `INSERT INTO arsip (kategori, judul, tahun, kata_kunci, hak_akses, berkas_nama_asli, berkas_path, berkas_mime, berkas_ukuran, diunggah_oleh)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [kategori, judul, tahun, String(b.kata_kunci || '').trim() || null, hak,
     berkas.namaAsli, berkas.path, berkas.mime, berkas.ukuran, u.id],
  );
  await logAktivitas(u.id, 'arsip_unggah', 'arsip', Number(r.insertId), null, { judul, kategori, tahun, hak_akses: hak });
  return alih(set, denganPesan('/arsip', `Arsip "${judul}" tersimpan.`));
});

app.get('/arsip/:id/unduh', async ({ user, params }) => {
  const u = needLogin(user);
  const a = await q1<Row>('SELECT * FROM arsip WHERE id = ?', [params.id]);
  if (!a || !bolehLihatArsip(u, a.hak_akses)) {
    return halamanGalat(u, 'Tidak ditemukan / tidak berwenang', 'Arsip itu tidak ada atau hak aksesnya bukan untuk Anda.', 404);
  }
  await logAktivitas(u.id, 'arsip_unduh', 'arsip', a.id, null, { judul: a.judul });
  return responBerkas(a.berkas_path, a.berkas_nama_asli, a.berkas_mime);
});

app.post('/arsip/:id/hapus', async ({ user, params, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang menghapus arsip.');
  const a = await q1<Row>('SELECT * FROM arsip WHERE id = ?', [params.id]);
  if (!a) return alih(set, denganGalat('/arsip', 'Arsip itu tidak ada.'));
  await q('DELETE FROM arsip WHERE id = ?', [a.id]);
  await unlink(pathBerkas(a.berkas_path) || '').catch(() => {});
  await logAktivitas(u.id, 'arsip_hapus', 'arsip', a.id, { judul: a.judul }, null);
  return alih(set, denganPesan('/arsip', `Arsip "${a.judul}" dihapus.`));
});

// ---------- Layanan permintaan surat ----------
app.get('/layanan', async ({ user, query }) => {
  const u = needLogin(user);
  const tu = isTu(u);
  const rows = tu
    ? await q<Row>(
        `SELECT p.*, peminta.nama peminta_nama, peminta.peran peminta_peran,
           sk.nomor_surat, sk.status surat_status
         FROM permintaan_surat p JOIN users peminta ON peminta.id = p.peminta_id
         LEFT JOIN surat_keluar sk ON sk.id = p.surat_keluar_id
         ORDER BY FIELD(p.status, 'DIAJUKAN','DIPROSES','SELESAI','DITOLAK'), p.id DESC LIMIT 200`,
      )
    : await q<Row>(
        `SELECT p.*, sk.nomor_surat, sk.status surat_status
         FROM permintaan_surat p LEFT JOIN surat_keluar sk ON sk.id = p.surat_keluar_id
         WHERE p.peminta_id = ? ORDER BY p.id DESC LIMIT 200`, [u.id],
      );
  return html(layout(tu ? 'Layanan Surat' : 'Permintaan Surat', u, `${pesanFlash(query)}
    <div class="card"><h1>${tu ? 'Antrean Layanan Permintaan Surat' : 'Permintaan Surat Saya'}</h1>
    ${!tu ? '<p><a class="btn" href="/layanan/baru">+ Ajukan Permintaan Surat</a></p>' : ''}
    ${rows.length ? rows.map((p) => `<div style="border-bottom:1px solid var(--line);padding:12px 0">
      <p style="margin:0"><b>${esc(p.jenis)}</b> ${pillStatus(p.status)}
      ${tu ? `<span class="pill">${esc(p.peminta_nama)} (${esc(p.peminta_peran)})</span>` : ''}
      ${p.nomor_surat ? `<span class="pill ok">Nomor ${esc(p.nomor_surat)}</span>` : ''}</p>
      <p class="muted" style="margin:6px 0">Keperluan: ${esc(p.keperluan)}${p.data_pendukung ? `<br>Data pendukung: ${esc(p.data_pendukung)}` : ''}
      <br>Diajukan: ${esc(tanggalIndonesia(tanggalStr(p.created_at)))}</p>
      ${p.status === 'DITOLAK' && p.alasan_tolak ? `<p style="color:var(--bad)">Ditolak: ${esc(p.alasan_tolak)}</p>` : ''}
      <div class="aksi">
      ${p.status === 'SELESAI' && p.surat_keluar_id ? `<a class="btn ok" href="/layanan/${p.id}/unduh-hasil">Unduh / Cetak Surat Hasil</a>` : ''}
      ${tu && ['DIAJUKAN', 'DIPROSES'].includes(p.status) ? `
        ${!p.surat_keluar_id ? `<a class="btn" href="/surat-keluar/baru?permintaan=${p.id}">Buat Surat dari Permintaan Ini</a>` : `<a class="btn ghost" href="/surat-keluar/${p.surat_keluar_id}">Buka Surat Terkait (${esc(p.surat_status || '')})</a>`}
        <form method="post" action="/layanan/${p.id}/status">
          <input type="hidden" name="status" value="DIPROSES"><button class="btn ghost">Tandai Diproses</button></form>
        <form method="post" action="/layanan/${p.id}/status">
          <input type="hidden" name="status" value="SELESAI"><button class="btn ok">Tandai Selesai</button></form>
        <form method="post" action="/layanan/${p.id}/status" style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="hidden" name="status" value="DITOLAK">
          <input name="alasan_tolak" placeholder="Alasan penolakan (wajib)" style="width:240px">
          <button class="btn danger">Tolak</button></form>` : ''}
      </div></div>`).join('')
    : '<p class="muted">Belum ada permintaan surat.</p>'}
    </div>`));
});

app.get('/layanan/baru', async ({ user, query }) => {
  const u = needLogin(user);
  if (isTu(u)) return halamanGalat(u, 'Untuk guru/orang tua', 'Permintaan surat diajukan guru/orang tua; staf TU memprosesnya dari antrean Layanan Surat.');
  const templat = await q<Row>("SELECT nama FROM templat_surat WHERE aktif = 1 ORDER BY kategori, nama");
  return html(layout('Permintaan Surat', u, `${pesanFlash(query)}
    <div class="card" style="max-width:640px"><h1>Ajukan Permintaan Surat</h1>
    <p class="muted">Staf TU memproses permintaan Anda; statusnya bisa dipantau di halaman ini dan surat hasil bisa diunduh bila selesai.</p>
    <form method="post" action="/layanan">
    <label>Jenis surat</label><input name="jenis" required maxlength="128" list="daftar-jenis" placeholder="Mis. Keterangan Aktif Siswa">
    <datalist id="daftar-jenis">${templat.map((t) => `<option value="${esc(t.nama)}">`).join('')}</datalist>
    <label>Keperluan</label><textarea name="keperluan" required maxlength="1000" placeholder="Mis. Untuk pengajuan beasiswa anak saya."></textarea>
    <label>Data pendukung (nama siswa, kelas, NIS, dsb.)</label>
    <textarea name="data_pendukung" maxlength="1000" placeholder="Mis. Nama: …; Kelas: 8.2; NIS: …"></textarea>
    <div style="margin-top:14px"><button class="btn">Kirim Permintaan</button></div></form></div>`));
});

app.post('/layanan', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (isTu(u)) return halamanGalat(u, 'Untuk guru/orang tua', 'Staf TU tidak mengajukan permintaan surat untuk dirinya di sini.');
  const b = body as any;
  const jenis = String(b.jenis || '').trim();
  const keperluan = String(b.keperluan || '').trim();
  if (!jenis || !keperluan) return alih(set, denganGalat('/layanan/baru', 'Jenis surat dan keperluan wajib diisi.'));
  const r: any = await q(
    'INSERT INTO permintaan_surat (peminta_id, jenis, keperluan, data_pendukung) VALUES (?, ?, ?, ?)',
    [u.id, jenis, keperluan, String(b.data_pendukung || '').trim() || null],
  );
  await logAktivitas(u.id, 'layanan_ajukan', 'permintaan_surat', Number(r.insertId), null, { jenis });
  return alih(set, denganPesan('/layanan', 'Permintaan surat terkirim ke staf TU. Pantau statusnya di sini.'));
});

app.post('/layanan/:id/status', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (!isTu(u)) return halamanGalat(u, 'Tidak berwenang', 'Hanya staf TU/admin yang memproses permintaan surat.');
  const p = await q1<Row>('SELECT * FROM permintaan_surat WHERE id = ?', [params.id]);
  if (!p) return alih(set, denganGalat('/layanan', 'Permintaan itu tidak ada.'));
  const b = body as any;
  const status = String(b.status || '');
  if (!['DIPROSES', 'SELESAI', 'DITOLAK'].includes(status)) {
    return alih(set, denganGalat('/layanan', 'Status tidak dikenal.'));
  }
  if (status === 'DITOLAK' && !String(b.alasan_tolak || '').trim()) {
    return alih(set, denganGalat('/layanan', 'Penolakan wajib beralasan agar pemohon tahu sebabnya.'));
  }
  if (status === 'SELESAI' && p.surat_keluar_id) {
    const sk = await q1<Row>('SELECT status, nomor_surat FROM surat_keluar WHERE id = ?', [p.surat_keluar_id]);
    if (sk && sk.status !== 'TERBIT') {
      return alih(set, denganGalat('/layanan', `Surat terkait belum terbit (status ${sk.status}); selesaikan persetujuan + penerbitan dulu, baru tandai permintaan selesai.`));
    }
  }
  await q(
    'UPDATE permintaan_surat SET status = ?, alasan_tolak = ?, diproses_oleh = ? WHERE id = ?',
    [status, status === 'DITOLAK' ? String(b.alasan_tolak).trim() : null, u.id, p.id],
  );
  await logAktivitas(u.id, 'layanan_status', 'permintaan_surat', p.id, { status: p.status }, { status });
  return alih(set, denganPesan('/layanan', `Permintaan ditandai ${status.toLowerCase()}.`));
});

app.get('/layanan/:id/unduh-hasil', async ({ user, params, set }) => {
  const u = needLogin(user);
  const p = await q1<Row>('SELECT * FROM permintaan_surat WHERE id = ?', [params.id]);
  if (!p || (p.peminta_id !== u.id && !isTu(u))) {
    return halamanGalat(u, 'Tidak ditemukan / tidak berwenang', 'Permintaan itu tidak ada atau bukan milik Anda.', 404);
  }
  if (p.status !== 'SELESAI' || !p.surat_keluar_id) {
    return halamanGalat(u, 'Belum selesai', 'Surat hasil baru bisa diunduh bila permintaan berstatus selesai dan suratnya sudah terbit.', 409);
  }
  const sk = await q1<Row>('SELECT * FROM surat_keluar WHERE id = ?', [p.surat_keluar_id]);
  if (!sk || sk.status !== 'TERBIT') {
    return halamanGalat(u, 'Belum terbit', 'Surat terkait belum terbit bernomor.', 409);
  }
  await logAktivitas(u.id, 'layanan_unduh_hasil', 'permintaan_surat', p.id, null, { nomor_surat: sk.nomor_surat });
  // Pindaian bertanda tangan basah adalah hasil final bila ada;
  // selain itu cetakan berkop (PDF lewat cetak peramban).
  if (sk.berkas_tanda_tangan_path) {
    return responBerkas(sk.berkas_tanda_tangan_path, sk.berkas_tanda_tangan_nama || 'surat-hasil', sk.berkas_tanda_tangan_mime);
  }
  return alih(set, `/surat-keluar/${sk.id}/cetak`);
});

// ---------- Admin ----------
function needAdmin(u: User): Response | null {
  return isAdmin(u) ? null : halamanGalat(u, 'Tidak berwenang', 'Halaman ini hanya untuk admin pengelola aplikasi.');
}

app.get('/admin', async ({ user, query }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const [pengguna, pending, syncTerakhir] = await Promise.all([
    q1<Row>('SELECT COUNT(*) n FROM users WHERE aktif = 1'),
    q1<Row>("SELECT COUNT(*) n FROM sso_tautan_pending WHERE status = 'PENDING'"),
    q1<Row>('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1'),
  ]);
  const ubin: [string, string, string][] = [
    ['/admin/pengguna', 'Pengguna', `${pengguna?.n ?? 0} pengguna aktif; atur peran, flag kepsek, reset sandi.`],
    ['/admin/sinkronisasi', 'Sinkronisasi', syncTerakhir
      ? `Terakhir: ${syncTerakhir.mode} — ${syncTerakhir.status}. Tarik guru, TU, murid, ortu, kelas dari GezyLogin.`
      : 'Belum pernah sinkron. Tarik guru, TU, murid, ortu, kelas dari GezyLogin.'],
    ['/admin/tautan-sso', 'Tautan SSO', `${pending?.n ?? 0} antrean tautan pending (admin pusat tidak dibuat otomatis).`],
    ['/admin/pengaturan', 'Pengaturan', 'Kop surat, format nomor, nama/NIP kepsek, gambar tanda tangan.'],
    ['/admin/log', 'Log Aktivitas', 'Siapa mengubah/mengunduh apa.'],
    ['/admin/backup', 'Backup & Restore', 'Satu berkas JSON; restore bergerbang ketik RESTORE.'],
  ];
  return html(layout('Admin', u, `${pesanFlash(query)}${subnavAdmin('ringkasan')}
    <div class="kisi-admin">${ubin.map(([href, judul, teks]) =>
      `<div class="card"><h2>${esc(judul)}</h2><p class="muted">${esc(teks)}</p><a class="btn ghost" href="${href}">Buka</a></div>`).join('')}
    </div>`));
});

app.get('/admin/pengguna', async ({ user, query }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const cari = String(query?.q || '').trim();
  const rows = await q<Row>(
    `SELECT * FROM users WHERE (? = '' OR nama LIKE ? OR username LIKE ?)
     ORDER BY aktif DESC, peran, nama LIMIT 300`,
    [cari, `%${cari}%`, `%${cari}%`],
  );
  return html(layout('Pengguna', u, `${pesanFlash(query)}${subnavAdmin('pengguna')}
    <div class="card"><h1>Pengguna</h1>
    <p class="muted">Username = NIP untuk guru/TU. Flag <b>Kepsek</b> hanya pada guru: pemegangnya memberi disposisi dan menyetujui surat keluar. Pengguna dari sinkronisasi/SSO tidak perlu dibuat manual.</p>
    <form method="get" action="/admin/pengguna"><div class="row">
      <input name="q" value="${esc(cari)}" placeholder="Cari nama atau username/NIP">
      <button class="btn ghost" style="flex:none">Cari</button></div></form>
    <div class="tabel-bungkus"><table><tr><th>Nama</th><th>Username</th><th>Peran</th><th>Kepsek</th><th>SSO</th><th>Status</th><th>Aksi</th></tr>
    ${rows.map((r) => `<tr><td>${esc(r.nama)}</td><td>${esc(r.username)}</td><td>${esc(labelPeran(r as User))}</td>
      <td>${r.peran === 'GURU' ? `<form method="post" action="/admin/pengguna/${r.id}/kepsek">
        <input type="hidden" name="kepsek" value="${r.kepsek ? '0' : '1'}">
        <button class="btn ${r.kepsek ? 'ok' : 'ghost'}" style="padding:6px 10px;min-height:36px">${r.kepsek ? 'Kepsek ✓' : 'Jadikan Kepsek'}</button></form>` : '-'}</td>
      <td>${r.gezylogin_sub ? 'Tertaut' : 'Lokal'}</td>
      <td>${r.aktif ? '<span class="pill ok">Aktif</span>' : '<span class="pill bad">Nonaktif</span>'}</td>
      <td><div class="aksi" style="margin:0">
        <form method="post" action="/admin/pengguna/${r.id}/aktif">
          <input type="hidden" name="aktif" value="${r.aktif ? '0' : '1'}">
          <button class="btn ghost" style="padding:6px 10px;min-height:36px">${r.aktif ? 'Nonaktifkan' : 'Aktifkan'}</button></form>
        <form method="post" action="/admin/pengguna/${r.id}/reset-sandi" data-konfirmasi="Reset kata sandi ${esc(r.nama)} ke sandi awal acak yang ditampilkan sekali?">
          <button class="btn ghost" style="padding:6px 10px;min-height:36px">Reset Sandi</button></form>
      </div></td></tr>`).join('')}
    </table></div><p class="muted">Menampilkan ${rows.length} pengguna${rows.length >= 300 ? ' (dibatasi 300; gunakan pencarian)' : ''}.</p></div>
    <div class="card"><h2>Buat Akun Lokal</h2>
    <form method="post" action="/admin/pengguna">
    <div class="row"><div><label>Nama</label><input name="nama" required maxlength="128"></div>
    <div><label>Username (NIP)</label><input name="username" required maxlength="64"></div></div>
    <div class="row"><div><label>Peran</label><select name="peran">
      <option value="TU">Staf TU</option><option value="GURU">Guru</option>
      <option value="ADMIN">Admin</option><option value="ORTU">Orang tua</option></select></div>
    <div><label>Kata sandi awal (min. 8, wajib diganti)</label><span class="pw-wrap"><input name="password" type="password" required minlength="8" autocomplete="new-password" data-pw-field>${PW_EYE_BUTTON}</span></div></div>
    <label class="check"><input type="checkbox" name="kepsek" value="1"> Flag kepala sekolah (hanya berlaku untuk guru)</label>
    <div style="margin-top:12px"><button class="btn">Buat Akun</button></div></form></div>`));
});

app.post('/admin/pengguna', async ({ user, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const b = body as any;
  const nama = String(b.nama || '').trim();
  const username = String(b.username || '').trim();
  const peran = ['ADMIN', 'TU', 'GURU', 'ORTU'].includes(b.peran) ? b.peran : 'TU';
  const password = String(b.password || '');
  if (!nama || !username || password.length < 8) {
    return alih(set, denganGalat('/admin/pengguna', 'Nama, username, dan kata sandi awal min. 8 karakter wajib diisi.'));
  }
  const ada = await q1<Row>('SELECT id FROM users WHERE username = ?', [username]);
  if (ada) return alih(set, denganGalat('/admin/pengguna', `Username "${username}" sudah dipakai.`));
  const r: any = await q(
    'INSERT INTO users (username, password_hash, nama, peran, kepsek, harus_ganti_sandi) VALUES (?, ?, ?, ?, ?, 1)',
    [username, await hashPassword(password), nama, peran, peran === 'GURU' && b.kepsek === '1' ? 1 : 0],
  );
  await logAktivitas(u.id, 'pengguna_buat', 'users', Number(r.insertId), null, { username, peran });
  return alih(set, denganPesan('/admin/pengguna', `Akun ${nama} (${username}, ${peran}) dibuat; kata sandi awal wajib diganti saat login pertama.`));
});

app.post('/admin/pengguna/:id/kepsek', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const target = await q1<Row>('SELECT * FROM users WHERE id = ?', [params.id]);
  if (!target || target.peran !== 'GURU') {
    return alih(set, denganGalat('/admin/pengguna', 'Flag kepsek hanya untuk akun guru.'));
  }
  const kepsek = (body as any).kepsek === '1' ? 1 : 0;
  await q('UPDATE users SET kepsek = ? WHERE id = ?', [kepsek, target.id]);
  await logAktivitas(u.id, 'pengguna_kepsek', 'users', target.id, { kepsek: target.kepsek }, { kepsek });
  return alih(set, denganPesan('/admin/pengguna', kepsek
    ? `${target.nama} kini berflag kepala sekolah (disposisi + persetujuan surat keluar).`
    : `Flag kepala sekolah ${target.nama} dicabut.`));
});

app.post('/admin/pengguna/:id/aktif', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const target = await q1<Row>('SELECT * FROM users WHERE id = ?', [params.id]);
  if (!target) return alih(set, denganGalat('/admin/pengguna', 'Pengguna itu tidak ada.'));
  if (target.id === u.id && (body as any).aktif !== '1') {
    return alih(set, denganGalat('/admin/pengguna', 'Anda tidak bisa menonaktifkan akun sendiri.'));
  }
  const aktif = (body as any).aktif === '1' ? 1 : 0;
  await q('UPDATE users SET aktif = ? WHERE id = ?', [aktif, target.id]);
  if (!aktif) await q('DELETE FROM sessions WHERE user_id = ?', [target.id]);
  await logAktivitas(u.id, 'pengguna_aktif', 'users', target.id, { aktif: target.aktif }, { aktif });
  return alih(set, denganPesan('/admin/pengguna', `${target.nama} ${aktif ? 'diaktifkan' : 'dinonaktifkan (tidak dihapus; riwayatnya utuh)'}.`));
});

app.post('/admin/pengguna/:id/reset-sandi', async ({ user, params }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const target = await q1<Row>('SELECT * FROM users WHERE id = ?', [params.id]);
  if (!target) return halamanGalat(u, 'Tidak ditemukan', 'Pengguna itu tidak ada.', 404);
  const sandiBaru = randomBytes(6).toString('base64url');
  await q(
    'UPDATE users SET password_hash = ?, harus_ganti_sandi = 1 WHERE id = ?',
    [await hashPassword(sandiBaru), target.id],
  );
  await q('DELETE FROM sessions WHERE user_id = ?', [target.id]);
  await logAktivitas(u.id, 'pengguna_reset_sandi', 'users', target.id);
  return html(layout('Pengguna', u, `${subnavAdmin('pengguna')}
    <div class="card" style="max-width:560px"><h1>Kata Sandi Direset</h1>
    <p>Kata sandi awal baru untuk <b>${esc(target.nama)}</b> (username <b>${esc(target.username)}</b>):</p>
    <p class="big" style="font-size:28px">${esc(sandiBaru)}</p>
    <p class="muted">Tampilkan sekali ini saja — sampaikan langsung ke yang bersangkutan. Ia wajib menggantinya saat login pertama.</p>
    <p><a class="btn" href="/admin/pengguna">Kembali ke Pengguna</a></p></div>`));
});

// ---------- Sinkronisasi ----------
const LABEL_GRUP_SYNC: Record<string, string> = {
  periode: 'Periode', kelas: 'Kelas', guru: 'Guru', tu: 'Staf TU',
  murid: 'Murid', ortu: 'Orang tua', penugasan: 'Penugasan', relasi: 'Relasi ortu-anak',
};

function formatWaktuWib(v: Date | string | null | undefined): string {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d).replace(/\./g, ':') + ' WIB';
}

const LABEL_STATUS_OTOMATIS: Record<string, string> = {
  menunggu: 'Menunggu (konfigurasi / sinkronisasi awal manual)',
  berhasil: 'Berhasil',
  sebagian: 'Sebagian (ada Baris Gagal)',
  gagal: 'Gagal',
};

// Kartu status sinkronisasi otomatis (0.2.0): mode, versi, cek/sinkron
// terakhir, status + Baris Gagal, perkiraan cek berikut, saklar
// Otomatis/Manual. Otomatis hanya berjalan sesudah konfigurasi terisi
// + Sinkronkan Sekarang bersih pernah berhasil (gerbang).
function kartuSyncOtomatis(keadaan: KeadaanSyncOtomatis | null): string {
  if (!keadaan) {
    return `<div class="card"><h2>Sinkronisasi Otomatis</h2>
    <p><span class="pill warn">Belum siap</span> <span class="muted">Keadaan sinkronisasi otomatis tidak bisa dibaca — jalankan <code>bun run migrate</code> (migrasi 002) lalu restart layanan. Sinkronisasi manual di atas tetap bisa dipakai.</span></p></div>`;
  }
  const dimatikan = autoSyncDimatikan();
  const menitCek = [0, 15, 30, 45].map((m) => `:${String(m + OFFSET_MENIT_BERKALA).padStart(2, '0')}`).join(', ');
  const cekBerikut = keadaan.mode === 'otomatis' ? perkiraanCekBerikutnya(new Date()) : null;
  const statusPill = keadaan.status === 'berhasil'
    ? '<span class="pill ok">Berhasil</span>'
    : keadaan.status === 'menunggu'
      ? '<span class="pill warn">Menunggu</span>'
      : keadaan.status === 'sebagian'
        ? '<span class="pill warn">Sebagian</span>'
        : '<span class="pill bad">Gagal</span>';
  const modeTampil = dimatikan
    ? 'Dimatikan lewat GEZYLOGIN_AUTO_SYNC=0'
    : keadaan.mode === 'otomatis' ? 'Otomatis' : 'Manual';
  return `<div class="card"><h2>Sinkronisasi Otomatis</h2>
  <p class="muted">Data master ditarik sendiri dari GezyLogin saat pusat mengetuk (webhook), dicek berkala tiap 15 menit (menit ${menitCek} WIB), dan dipaksa sekali sehari 01:00 WIB — jalur terapkan yang sama persis dengan Sinkronkan Sekarang, flag kepsek dan data surat/arsip/layanan tidak disentuh. Otomatis hanya berjalan sesudah konfigurasi secret terisi dan sinkronisasi manual berhasil bersih pernah terjadi${keadaan.gerbangLolos ? ' (gerbang sudah lolos)' : ' (<b>gerbang belum lolos</b> — isi secret, restart, lalu jalankan Sinkronkan Sekarang sekali dan pastikan tanpa Baris Gagal)'}. Baris Gagal membuat status Sebagian dan versi tidak maju, putaran berikutnya mencoba lagi.</p>
  <div class="tabel-bungkus"><table>
  <tr><th>Mode</th><td><b>${esc(modeTampil)}</b>${dimatikan ? ' <span class="muted">(saklar di bawah tidak berpengaruh sampai env itu dihapus/diubah lalu restart)</span>' : ''}</td></tr>
  <tr><th>Versi data master terakhir</th><td>${keadaan.versiTerakhir === null ? 'belum diketahui (cek otomatis pertama akan menyinkronkan sekali untuk menetapkannya)' : esc(keadaan.versiTerakhir)}</td></tr>
  <tr><th>Cek terakhir</th><td>${esc(formatWaktuWib(keadaan.cekTerakhirAt))}</td></tr>
  <tr><th>Sinkron terakhir</th><td>${esc(formatWaktuWib(keadaan.sinkronTerakhirAt))}</td></tr>
  <tr><th>Status</th><td>${statusPill} ${esc(LABEL_STATUS_OTOMATIS[keadaan.status] ?? keadaan.status)}${keadaan.jumlahGagal > 0 ? ` · <b>${keadaan.jumlahGagal} Baris Gagal</b>` : ''}</td></tr>
  ${keadaan.pesan ? `<tr><th>Pesan</th><td>${esc(keadaan.pesan)}</td></tr>` : ''}
  <tr><th>Perkiraan cek berikutnya</th><td>${dimatikan || keadaan.mode === 'manual'
    ? '— (mode Manual/dimatikan; ketukan dan cek berkala tidak menerapkan apa pun)'
    : `${esc(formatWaktuWib(cekBerikut))} <span class="muted">(berkala; ketukan pusat bisa lebih dulu, paksa harian ${esc(formatWaktuWib(jadwalHarianBerikutnya(new Date())))})</span>`}</td></tr>
  </table></div>
  <form method="post" action="/admin/sinkronisasi/mode" style="margin-top:12px">
    <label>Mode sinkronisasi
      <select name="mode">
        <option value="otomatis"${keadaan.mode === 'otomatis' ? ' selected' : ''}>Otomatis (ketukan + berkala + harian)</option>
        <option value="manual"${keadaan.mode === 'manual' ? ' selected' : ''}>Manual (hanya Sinkronkan Sekarang)</option>
      </select>
    </label>
    <button class="btn" style="margin-top:10px">Simpan Mode</button>
  </form></div>`;
}

app.get('/admin/sinkronisasi', async ({ user, query }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const [runs, berjalan] = await Promise.all([listSyncRuns(10), getRunningRun()]);
  const keadaanOtomatis = await ambilKeadaanSyncOtomatis().catch(() => null);
  const terkonfigurasi = syncConfigured();
  return html(layout('Sinkronisasi', u, `${pesanFlash(query)}${subnavAdmin('sinkronisasi')}
    <div class="card"><h1>Sinkronisasi Data Master GezyLogin</h1>
    <p class="muted">Satu arah pusat → GezyTU: guru, staf TU, murid, orang tua, kelas, penugasan, nama sekolah, dan teks footer. Pusat menang untuk data master; surat, arsip, dan layanan tidak disentuh. Yang hilang dari pusat dinonaktifkan, tidak dihapus.</p>
    ${terkonfigurasi ? '' : `<p style="color:var(--warn)"><b>Belum dikonfigurasi:</b> GEZYLOGIN_CLIENT_SECRET kosong. Di Panel Admin GezyLogin → Klien Aplikasi → GezyTU, jadikan klien confidential (scope directory:read), buat client_secret, salin ke .env GezyTU, lalu restart layanan.</p>`}
    ${berjalan ? `<p><span class="pill warn">Sinkronisasi ${esc(berjalan.mode)} sedang berjalan sejak ${esc(String(berjalan.started_at))}</span> Muat ulang halaman ini untuk melihat hasilnya.</p>` : ''}
    <div class="aksi">
      <form method="post" action="/admin/sinkronisasi/simulasi"><button class="btn ghost" ${berjalan ? 'disabled' : ''}>Simulasi (tanpa menulis)</button></form>
      <form method="post" action="/admin/sinkronisasi/terapkan" data-konfirmasi="Sinkronkan sekarang? Data master lokal akan mengikuti GezyLogin pusat.">
        <button class="btn" ${berjalan ? 'disabled' : ''}>Sinkronkan Sekarang</button></form>
    </div></div>
    ${kartuSyncOtomatis(keadaanOtomatis)}
    ${runs.map((r) => `<div class="card"><h2>${esc(r.mode)} — ${esc(r.status)} <span class="muted">${esc(String(r.started_at))}</span></h2>
      ${r.counts ? `<div class="tabel-bungkus"><table><tr><th>Kelompok</th><th>Dibuat</th><th>Diperbarui</th><th>Dilewati</th><th>Gagal</th></tr>
      ${SYNC_GROUPS.map((g) => {
        const c = r.counts[g] || { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 };
        return `<tr><td>${esc(LABEL_GRUP_SYNC[g] || g)}</td><td>${c.dibuat}</td><td>${c.diperbarui}</td><td>${c.dilewati}</td><td>${c.gagal}</td></tr>`;
      }).join('')}</table></div>` : '<p class="muted">Belum ada hitungan.</p>'}
      ${Array.isArray(r.catatan) && r.catatan.length ? `<h2 style="margin-top:14px">Catatan</h2><ul>${r.catatan.map((c: string) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
      ${Array.isArray(r.errors) && r.errors.length ? `<h2 style="margin-top:14px">Baris Gagal (${r.errors.length})</h2>
        <div class="tabel-bungkus"><table><tr><th>Kelompok</th><th>Kunci</th><th>Alasan</th></tr>
        ${r.errors.map((e: any) => `<tr><td>${esc(LABEL_GRUP_SYNC[e.entitas] || e.entitas)}</td><td>${esc(e.kunci)}</td><td>${esc(e.pesan)}</td></tr>`).join('')}
        </table></div>` : ''}
    </div>`).join('') || '<div class="card"><p class="muted">Belum pernah sinkronisasi. Jalankan Simulasi dulu untuk melihat laporannya.</p></div>'}`));
});

async function mulaiSinkronisasi(u: User, mode: 'simulasi' | 'terapkan', set: any) {
  const hasil = await startSync({
    mode,
    triggeredBy: { id: u.id, nama: u.nama },
    // Terapkan manual yang berhasil bersih meloloskan gerbang
    // sinkronisasi otomatis + melaporkan status 'manual' ke pusat
    // (0.2.0). Simulasi tidak dicatat.
    onSelesai: mode === 'terapkan'
      ? (report) => catatHasilSinkronisasiManual(report)
      : undefined,
  });
  if (!hasil.started) {
    return alih(set, denganGalat('/admin/sinkronisasi', 'Sinkronisasi lain sedang berjalan; tunggu selesai dulu (anti dobel).'));
  }
  return alih(set, denganPesan('/admin/sinkronisasi', `Sinkronisasi ${mode} berjalan di latar belakang. Muat ulang halaman ini untuk melihat laporan dibuat/diperbarui/dilewati/gagal.`));
}

app.post('/admin/sinkronisasi/simulasi', async ({ user, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  return mulaiSinkronisasi(u, 'simulasi', set);
});
app.post('/admin/sinkronisasi/terapkan', async ({ user, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  return mulaiSinkronisasi(u, 'terapkan', set);
});

// Saklar Otomatis/Manual sinkronisasi otomatis (0.2.0). Beralih ke
// Otomatis langsung meminta satu cek (trigger 'mulai'); gerbang wajib
// tetap berlaku — sebelum konfigurasi + sinkronisasi manual awal
// bersih, tidak ada yang diterapkan.
app.post('/admin/sinkronisasi/mode', async ({ user, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const mode = String((body as any)?.mode || '');
  if (mode !== 'otomatis' && mode !== 'manual') {
    return alih(set, denganGalat('/admin/sinkronisasi', 'Mode sinkronisasi tidak dikenal; pilih Otomatis atau Manual.'));
  }
  try {
    await aturModeSyncOtomatis(mode);
  } catch {
    return alih(set, denganGalat('/admin/sinkronisasi', 'Mode gagal disimpan — jalankan bun run migrate (migrasi 002) lalu restart layanan.'));
  }
  await logAktivitas(u.id, 'sinkronisasi_otomatis_mode', 'sync_otomatis_state', 1, null, { mode });
  if (mode === 'otomatis') void mintaCekSyncOtomatis('mulai').catch(() => {});
  return alih(set, denganPesan('/admin/sinkronisasi', mode === 'otomatis'
    ? 'Mode sinkronisasi Otomatis disimpan. Cek versi berjalan di latar belakang.'
    : 'Mode sinkronisasi Manual disimpan. Ketukan dan cek berkala tidak akan menerapkan apa pun.'));
});

// ---------- Tautan SSO pending ----------
app.get('/admin/tautan-sso', async ({ user, query }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const pending = await q<Row>('SELECT * FROM sso_tautan_pending ORDER BY status, terakhir_terlihat DESC');
  const lokal = await q<Row>(
    'SELECT id, nama, username, peran FROM users WHERE gezylogin_sub IS NULL AND aktif = 1 ORDER BY peran, nama',
  );
  return html(layout('Tautan SSO', u, `${pesanFlash(query)}${subnavAdmin('tautan-sso')}
    <div class="card"><h1>Antrean Tautan SSO</h1>
    <p class="muted">Login SSO admin/superadmin pusat yang belum dikenal masuk antrean ini — akun admin tidak pernah dibuat otomatis. Tautkan ke pengguna lokal yang benar lewat dropdown nama (bukan ID mentah), atau tolak.</p>
    ${pending.length ? pending.map((p) => {
      const roles = typeof p.roles === 'string' ? JSON.parse(p.roles) : p.roles;
      return `<div style="border-bottom:1px solid var(--line);padding:12px 0">
      <p style="margin:0"><b>${esc(p.nama)}</b> (${esc(p.username)}) <span class="pill">${esc((roles || []).join(', '))}</span>
      ${p.status === 'DITOLAK' ? '<span class="pill bad">Ditolak</span>' : '<span class="pill warn">Pending</span>'}</p>
      <p class="muted">Pertama terlihat ${esc(String(p.pertama_terlihat))} · terakhir ${esc(String(p.terakhir_terlihat))}</p>
      ${p.status === 'PENDING' ? `<form method="post" action="/admin/tautan-sso/tautkan">
        <input type="hidden" name="pending_id" value="${p.id}">
        <label>Tautkan ke pengguna lokal</label><div class="row">
        <select name="user_id" required>
          ${lokal.map((l) => `<option value="${l.id}">${esc(l.nama)} — ${esc(l.username)} (${esc(l.peran)})</option>`).join('')}
        </select><button class="btn" style="flex:none">Tautkan</button></div></form>
        <form method="post" action="/admin/tautan-sso/tolak" style="margin-top:8px">
        <input type="hidden" name="pending_id" value="${p.id}">
        <button class="btn danger">Tolak Tautan Ini</button></form>`
      : `<form method="post" action="/admin/tautan-sso/hapus">
        <input type="hidden" name="pending_id" value="${p.id}">
        <button class="btn ghost">Hapus dari Antrean (buka lagi)</button></form>`}
      </div>`;
    }).join('') : '<p class="muted">Antrean kosong.</p>'}
    </div>`));
});

app.post('/admin/tautan-sso/tautkan', async ({ user, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const b = body as any;
  const pending = await q1<Row>('SELECT * FROM sso_tautan_pending WHERE id = ?', [Number(b.pending_id)]);
  const target = await q1<Row>('SELECT * FROM users WHERE id = ?', [Number(b.user_id)]);
  if (!pending || !target) return alih(set, denganGalat('/admin/tautan-sso', 'Antrean atau pengguna lokal tidak ditemukan.'));
  if (target.gezylogin_sub) {
    return alih(set, denganGalat('/admin/tautan-sso', `${target.nama} sudah tertaut ke akun GezyLogin lain.`));
  }
  const r: any = await q(
    'UPDATE users SET gezylogin_sub = ? WHERE id = ? AND gezylogin_sub IS NULL',
    [pending.gezylogin_sub, target.id],
  );
  if (!Number(r.affectedRows)) return alih(set, denganGalat('/admin/tautan-sso', 'Pengguna lokal baru saja tertaut ke akun lain; muat ulang.'));
  await q('DELETE FROM sso_tautan_pending WHERE id = ?', [pending.id]);
  await logAktivitas(u.id, 'taut_sso_admin', 'users', target.id, null, { username_pusat: pending.username });
  return alih(set, denganPesan('/admin/tautan-sso', `Akun GezyLogin ${pending.nama} tertaut ke ${target.nama}. Ia bisa masuk lewat SSO sekarang.`));
});

app.post('/admin/tautan-sso/tolak', async ({ user, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  await q("UPDATE sso_tautan_pending SET status = 'DITOLAK' WHERE id = ?", [Number((body as any).pending_id)]);
  await logAktivitas(u.id, 'taut_sso_tolak', 'sso_tautan_pending', Number((body as any).pending_id));
  return alih(set, denganPesan('/admin/tautan-sso', 'Tautan ditolak; login SSO berikutnya dari akun itu tidak menghidupkan antrean lagi.'));
});

app.post('/admin/tautan-sso/hapus', async ({ user, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  await q('DELETE FROM sso_tautan_pending WHERE id = ?', [Number((body as any).pending_id)]);
  return alih(set, denganPesan('/admin/tautan-sso', 'Baris antrean dihapus; login SSO berikutnya akan masuk antrean lagi.'));
});

// ---------- Pengaturan kop / nomor / tanda tangan ----------
app.get('/admin/pengaturan', async ({ user, query }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const [formatNomor, alamat, telepon, email, situs, namaKepsek, nipKepsek, ttdPath] = await Promise.all([
    getSetting('format_nomor', '421.3/{urut}/SMPN1P/{tahun}'),
    getSetting('kop_alamat', ''), getSetting('kop_telepon', ''),
    getSetting('kop_email', ''), getSetting('kop_situs', ''),
    getSetting('nama_kepsek', ''), getSetting('nip_kepsek', ''),
    getSetting('tanda_tangan_kepsek_path', ''),
  ]);
  const contoh = formatNomorSurat(formatNomor, 7, todayStr());
  return html(layout('Pengaturan', u, `${pesanFlash(query)}${subnavAdmin('pengaturan')}
    <div class="card"><h1>Pengaturan Kop, Nomor &amp; Tanda Tangan</h1>
    <p class="muted">Nama sekolah pada kop berasal dari GezyLogin pusat (kini: <b>${esc(namaSekolahTampil())}</b>); alamat/kontak kop diatur di sini.</p>
    <form method="post" action="/admin/pengaturan">
    <label>Format nomor surat keluar</label><input name="format_nomor" required maxlength="96" value="${esc(formatNomor)}">
    <p class="muted">Penanda: <code>{urut}</code> atau <code>{urut:3}</code> (007), <code>{bulan_romawi}</code>, <code>{bulan}</code>, <code>{tahun}</code>. Contoh nomor ke-7 hari ini: <b>${esc(contoh)}</b>. Satu urutan bersama per tahun.</p>
    <label>Alamat kop</label><input name="kop_alamat" maxlength="255" value="${esc(alamat)}" placeholder="Mis. Jl. Pendidikan No. 1, Punggur, Lampung Tengah">
    <div class="row"><div><label>Telepon kop</label><input name="kop_telepon" maxlength="64" value="${esc(telepon)}"></div>
    <div><label>Email kop</label><input name="kop_email" maxlength="128" value="${esc(email)}"></div>
    <div><label>Situs kop</label><input name="kop_situs" maxlength="128" value="${esc(situs)}"></div></div>
    <div class="row"><div><label>Nama kepala sekolah (blok tanda tangan)</label><input name="nama_kepsek" maxlength="128" value="${esc(namaKepsek)}"></div>
    <div><label>NIP kepala sekolah</label><input name="nip_kepsek" maxlength="64" value="${esc(nipKepsek)}"></div></div>
    <div style="margin-top:14px"><button class="btn">Simpan Pengaturan</button></div></form></div>
    <div class="card"><h2>Gambar Tanda Tangan Kepala Sekolah</h2>
    <p class="muted">Dipakai surat keluar yang memilih tanda tangan "gambar ditempel". Surat "basah" tidak memakai gambar ini. ${ttdPath ? 'Gambar saat ini sudah terunggah:' : 'Belum ada gambar terunggah.'}</p>
    ${ttdPath ? '<p><img src="/tanda-tangan-kepsek" alt="Tanda tangan kepsek" style="max-height:100px;background:#fff;border-radius:8px;padding:6px"></p>' : ''}
    <form method="post" action="/admin/pengaturan/tanda-tangan" enctype="multipart/form-data">
    <label>Unggah gambar tanda tangan (PNG/JPG/WebP, maks 2 MB)</label>
    <input name="berkas" type="file" required accept=".png,.jpg,.jpeg,.webp">
    <div style="margin-top:12px"><button class="btn">Unggah Gambar Tanda Tangan</button></div></form></div>`));
});

app.post('/admin/pengaturan', async ({ user, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const b = body as any;
  const formatNomor = String(b.format_nomor || '').trim();
  if (!polaNomorValid(formatNomor)) {
    return alih(set, denganGalat('/admin/pengaturan', 'Format nomor harus memuat {urut} (atau {urut:3}), mis. 421.3/{urut}/SMPN1P/{tahun}.'));
  }
  const pasangan: [string, string][] = [
    ['format_nomor', formatNomor],
    ['kop_alamat', String(b.kop_alamat || '').trim()],
    ['kop_telepon', String(b.kop_telepon || '').trim()],
    ['kop_email', String(b.kop_email || '').trim()],
    ['kop_situs', String(b.kop_situs || '').trim()],
    ['nama_kepsek', String(b.nama_kepsek || '').trim()],
    ['nip_kepsek', String(b.nip_kepsek || '').trim()],
  ];
  for (const [k, v] of pasangan) await setSetting(k, v);
  await logAktivitas(u.id, 'pengaturan_ubah', 'pengaturan', null, null, { format_nomor: formatNomor });
  return alih(set, denganPesan('/admin/pengaturan', `Pengaturan disimpan. Contoh nomor berikutnya: ${formatNomorSurat(formatNomor, 7, todayStr())}.`));
});

app.post('/admin/pengaturan/tanda-tangan', async ({ user, body, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const unggahan = await ambilUnggahan(body as any, 'berkas');
  if (!unggahan) return alih(set, denganGalat('/admin/pengaturan', 'Pilih gambar tanda tangan dulu.'));
  let berkas;
  try {
    berkas = await simpanBerkas(unggahan, { gambarSaja: true, maksBytes: 2 * 1024 * 1024 });
  } catch (e) {
    return alih(set, denganGalat('/admin/pengaturan', e instanceof Error ? e.message : 'Berkas tidak valid.'));
  }
  const lama = await getSetting('tanda_tangan_kepsek_path', '');
  if (lama) await unlink(pathBerkas(lama) || '').catch(() => {});
  await setSetting('tanda_tangan_kepsek_path', berkas.path);
  await logAktivitas(u.id, 'tanda_tangan_kepsek_unggah', 'pengaturan', null, null, { berkas: berkas.namaAsli });
  return alih(set, denganPesan('/admin/pengaturan', 'Gambar tanda tangan kepala sekolah tersimpan.'));
});

// ---------- Log aktivitas ----------
app.get('/admin/log', async ({ user, query }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const rows = await q<Row>(
    `SELECT l.*, pengguna.nama pengguna_nama FROM log_aktivitas l
     LEFT JOIN users pengguna ON pengguna.id = l.user_id
     ORDER BY l.id DESC LIMIT 200`,
  );
  return html(layout('Log Aktivitas', u, `${pesanFlash(query)}${subnavAdmin('log')}
    <div class="card"><h1>Log Aktivitas</h1>
    <p class="muted">Mutasi dan unduhan dokumen tercatat. Menampilkan 200 terakhir.</p>
    <div class="tabel-bungkus"><table><tr><th>Waktu</th><th>Pengguna</th><th>Aksi</th><th>Entitas</th><th>Rincian</th></tr>
    ${rows.map((r) => `<tr><td>${esc(String(r.created_at))}</td><td>${esc(r.pengguna_nama || '-')}</td>
      <td>${esc(r.aksi)}</td><td>${esc(r.entitas || '')}${r.entitas_id ? ` #${r.entitas_id}` : ''}</td>
      <td class="muted">${esc(r.sesudah ? (typeof r.sesudah === 'string' ? r.sesudah : JSON.stringify(r.sesudah)) : '')}</td></tr>`).join('')}
    </table></div></div>`));
});

// ---------- Backup & restore ----------
app.get('/admin/backup', async ({ user, query }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  return html(layout('Backup & Restore', u, `${pesanFlash(query)}${subnavAdmin('backup')}
    <div class="card"><h1>Backup</h1>
    <p class="muted">Satu berkas JSON berisi semua tabel GezyTU (pengguna, surat, arsip metadata, layanan, pengaturan) + daftar berkas unggahan. Berkas pindaian/arsip sendiri <b>tidak</b> ikut di JSON — cadangkan juga direktori <code>data/berkas</code> di server bersama berkas ini.</p>
    <form method="post" action="/admin/backup/unduh"><button class="btn">Unduh Backup JSON</button></form></div>
    <div class="card bahaya"><h1>Restore</h1>
    <p class="muted">Restore <b>mengganti seluruh isi tabel</b> dengan isi backup dan mengeluarkan semua sesi login. Berkas di <code>data/berkas</code> tidak dihapus/ditulis ulang — pastikan direktori itu sesuai dengan backupnya.</p>
    <form method="post" action="/admin/backup/restore" enctype="multipart/form-data">
    <label>Berkas backup JSON GezyTU</label><input name="berkas_backup" type="file" required accept=".json,application/json">
    <label>Ketik RESTORE untuk mengonfirmasi</label><input name="konfirmasi" required placeholder="RESTORE" autocomplete="off">
    <div style="margin-top:12px"><button class="btn danger">Restore Sekarang</button></div></form></div>`));
});

app.post('/admin/backup/unduh', async ({ user }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const backup = await buatBackup(APP_VERSION);
  await logAktivitas(u.id, 'backup_unduh', 'backup', null, null, {
    tabel: Object.fromEntries(Object.entries(backup.tabel).map(([k, v]) => [k, v.length])),
    berkas: backup.berkas.length,
  });
  return new Response(JSON.stringify(backup, null, 2), {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="gezytu-backup-${todayStr()}.json"`,
      'Cache-Control': 'private, no-store',
    },
  });
});

app.post('/admin/backup/restore', async ({ user, body, cookie, set }) => {
  const u = needLogin(user);
  const tolak = needAdmin(u);
  if (tolak) return tolak;
  const b = body as any;
  if (String(b.konfirmasi || '').trim() !== 'RESTORE') {
    return alih(set, denganGalat('/admin/backup', 'Ketik RESTORE persis untuk mengonfirmasi restore.'));
  }
  const berkas = await ambilUnggahan(b, 'berkas_backup');
  if (!berkas) return alih(set, denganGalat('/admin/backup', 'Pilih berkas backup JSON dulu.'));
  if (berkas.size > 50 * 1024 * 1024) {
    return alih(set, denganGalat('/admin/backup', 'Berkas backup lebih dari 50 MB; periksa berkasnya.'));
  }
  let backup;
  try {
    backup = validasiBackup(JSON.parse(await berkas.text()));
  } catch (e) {
    return alih(set, denganGalat('/admin/backup', e instanceof Error ? e.message : 'Berkas backup tidak valid.'));
  }
  const hasil = await restoreBackup(backup);
  await muatNamaSekolahTersimpan();
  // Sesi semua pengguna terhapus restore, termasuk admin ini.
  (cookie as any).sesi.remove();
  console.log('Restore backup GezyTU selesai:', hasil);
  return html(layout('Backup & Restore', null, `<div class="card" style="max-width:560px;margin:30px auto">
    <h1>Restore Selesai</h1>
    <p>Isi tabel diganti dari backup versi ${esc(backup.versi)} (${esc(backup.dibuat_pada)}).
    Pengguna: ${hasil.users} · Surat masuk: ${hasil.surat_masuk} · Surat keluar: ${hasil.surat_keluar} ·
    Arsip: ${hasil.arsip} · Permintaan: ${hasil.permintaan_surat}.</p>
    <p class="muted">Semua sesi login dikeluarkan. Masuk lagi untuk melanjutkan.</p>
    <p><a class="btn" href="/login">Masuk Lagi</a></p></div>`));
});

// ---------- Startup ----------
await muatNamaSekolahTersimpan().catch(() => {});
await failStaleRuns().catch(() => {});
segarkanNamaSekolahDiLatar();
setInterval(segarkanNamaSekolahDiLatar, 6 * 60 * 60 * 1000).unref?.();
// Sinkronisasi otomatis (0.2.0): cek saat mulai berjeda singkat,
// berkala 15 menit menit :14/:29/:44/:59 WIB, paksa harian 01.00
// WIB. GEZYLOGIN_AUTO_SYNC=0 mematikan. Belum terkonfigurasi /
// gerbang belum lolos: diam berstatus menunggu. Semua latar belakang.
mulaiPenjadwalSyncOtomatis();

app.listen(PORT, () => console.log(`GezyTU ${APP_VERSION} jalan di http://127.0.0.1:${PORT}`));
