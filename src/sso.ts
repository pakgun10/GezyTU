// SSO GezyLogin (0.1.0) — logika murni, tanpa akses database, supaya
// bisa diuji unit di tests/sso.test.ts.
//
// Alur: OAuth2 authorization code + PKCE S256 + state sekali pakai,
// server-side. client_id gezytu; redirect_uri bawaan
// https://tu.pakgun.web.id/auth/callback. Secret dikirim saat tukar
// code hanya bila GEZYLOGIN_CLIENT_SECRET diisi (klien confidential
// untuk sinkronisasi Directory). Token GezyLogin dibuang sesudah
// userinfo diambil — sesi GezyTU tetap sesi lokal biasa.
//
// Pemetaan akun (keputusan Pak Gun 14 Des 2026):
// - sub tertaut -> masuk.
// - username cocok + peran cocok -> auto-taut, lalu masuk.
// - username cocok tapi peran beda / sub lain -> konflik 409.
// - tak dikenal: peran tu/guru/ortu -> JIT akun lokal (sandi acak
//   tak terpakai); admin/superadmin pusat TIDAK JIT -> antrean
//   tautan pending diselesaikan admin dengan dropdown nama.
// - murid ditolak jelas (layanan GezyTU untuk guru/orang tua).

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type PeranLokal = 'ADMIN' | 'TU' | 'GURU' | 'ORTU';

export interface SsoConfig {
  baseUrl: string;
  clientId: string;
  redirectUri: string;
}

export function ssoConfig(env: Record<string, string | undefined> = process.env): SsoConfig {
  return {
    baseUrl: (env.GEZYLOGIN_BASE_URL || 'https://sso.pakgun.web.id').replace(/\/+$/, ''),
    clientId: env.GEZYLOGIN_CLIENT_ID || 'gezytu',
    redirectUri: env.GEZYLOGIN_REDIRECT_URI || 'https://tu.pakgun.web.id/auth/callback',
  };
}

/** Identitas dari GET /oauth/userinfo GezyLogin. */
export interface GezyLoginUser {
  sub: string;
  username: string;
  name: string;
  roles: string[];
}

/** Peran lokal yang setara dengan peran-peran GezyLogin seseorang. */
export function peranLokalDariRoles(roles: string[]): PeranLokal[] {
  const hasil = new Set<PeranLokal>();
  for (const r of roles) {
    if (r === 'admin' || r === 'superadmin') hasil.add('ADMIN');
    else if (r === 'tu') hasil.add('TU');
    else if (r === 'guru') hasil.add('GURU');
    else if (r === 'ortu') hasil.add('ORTU');
    // murid dan peran lain tidak memberi peran lokal GezyTU.
  }
  return [...hasil];
}

export function peranCocok(peranLokal: string, roles: string[]): boolean {
  return peranLokalDariRoles(roles).includes(peranLokal as PeranLokal);
}

/**
 * Peran JIT untuk akun tak dikenal: tu > guru > ortu (wewenang
 * tertinggi yang memang boleh dibuat otomatis). Admin/superadmin
 * tidak pernah JIT; murid tidak pernah JIT.
 */
export function peranJit(roles: string[]): 'TU' | 'GURU' | 'ORTU' | null {
  if (roles.includes('admin') || roles.includes('superadmin')) return null;
  if (roles.includes('tu')) return 'TU';
  if (roles.includes('guru')) return 'GURU';
  if (roles.includes('ortu')) return 'ORTU';
  return null;
}

export interface PenggunaLokalSso {
  id: number;
  username: string;
  peran: string;
  aktif: number;
  gezylogin_sub?: string | null;
}

export type KeputusanSso =
  | { jenis: 'masuk-tertaut'; user: PenggunaLokalSso }
  | { jenis: 'tautkan'; user: PenggunaLokalSso }
  | { jenis: 'jit'; peran: 'TU' | 'GURU' | 'ORTU' }
  | { jenis: 'konflik'; user: PenggunaLokalSso; alasan: string }
  | { jenis: 'nonaktif'; user: PenggunaLokalSso }
  | { jenis: 'murid-ditolak' }
  | { jenis: 'pending' };

export function decideSsoLink(input: {
  sub: string;
  roles: string[];
  linkedUser: PenggunaLokalSso | null;
  usernameUser: PenggunaLokalSso | null;
}): KeputusanSso {
  const { sub, roles, linkedUser, usernameUser } = input;
  if (linkedUser) {
    if (!linkedUser.aktif) return { jenis: 'nonaktif', user: linkedUser };
    return { jenis: 'masuk-tertaut', user: linkedUser };
  }
  if (usernameUser) {
    if (!usernameUser.aktif) return { jenis: 'nonaktif', user: usernameUser };
    if (usernameUser.gezylogin_sub && usernameUser.gezylogin_sub !== sub) {
      return {
        jenis: 'konflik',
        user: usernameUser,
        alasan: 'Pengguna lokal dengan username itu sudah tertaut ke akun GezyLogin lain.',
      };
    }
    if (!peranCocok(usernameUser.peran, roles)) {
      return {
        jenis: 'konflik',
        user: usernameUser,
        alasan: `Peran GezyLogin (${roles.join(', ') || 'tidak ada'}) tidak cocok dengan peran GezyTU (${usernameUser.peran}) untuk username yang sama.`,
      };
    }
    return { jenis: 'tautkan', user: usernameUser };
  }
  const jit = peranJit(roles);
  if (jit) return { jenis: 'jit', peran: jit };
  if (roles.includes('murid') && peranLokalDariRoles(roles).length === 0) {
    return { jenis: 'murid-ditolak' };
  }
  // Admin/superadmin pusat (atau peran tak dikenal): antrean pending,
  // admin lokal menautkan manual — tidak ada akun admin otomatis.
  return { jenis: 'pending' };
}

// ---------- PKCE & state ----------

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function newSsoState(): string {
  return base64url(randomBytes(32));
}

export function newCodeVerifier(): string {
  return base64url(randomBytes(32));
}

export function pkceChallenge(verifier: string): string {
  return base64url(createHash('sha256').update(verifier).digest());
}

export function stateCocok(dariCookie: string | undefined | null, dariQuery: string | undefined | null): boolean {
  if (!dariCookie || !dariQuery) return false;
  const a = Buffer.from(dariCookie);
  const b = Buffer.from(dariQuery);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function authorizeUrl(cfg: SsoConfig, state: string, codeChallenge: string): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: 'openid',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${cfg.baseUrl}/oauth/authorize?${q.toString()}`;
}

/** Validasi bentuk respons userinfo; null bila tidak lengkap. */
export function parseUserinfo(data: unknown): GezyLoginUser | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const sub = d.sub === undefined || d.sub === null ? '' : String(d.sub);
  const username = typeof d.username === 'string' ? d.username : '';
  if (!sub || !username) return null;
  return {
    sub,
    username,
    name: typeof d.name === 'string' ? d.name : username,
    roles: Array.isArray(d.roles) ? d.roles.map(String) : [],
  };
}
