import { describe, expect, test } from 'bun:test';
import {
  ssoConfig, peranLokalDariRoles, peranJit, decideSsoLink,
  authorizeUrl, pkceChallenge, parseUserinfo, stateCocok,
} from '../src/sso';

describe('konfigurasi SSO bawaan', () => {
  test('client gezytu, issuer sso, redirect tu.pakgun.web.id', () => {
    const cfg = ssoConfig({});
    expect(cfg.clientId).toBe('gezytu');
    expect(cfg.baseUrl).toBe('https://sso.pakgun.web.id');
    expect(cfg.redirectUri).toBe('https://tu.pakgun.web.id/auth/callback');
    const url = authorizeUrl(cfg, 'state1', pkceChallenge('verifier'));
    expect(url).toContain('code_challenge_method=S256');
    expect(url).toContain('client_id=gezytu');
  });
});

describe('pemetaan peran', () => {
  test('tu/guru/ortu/admin terpetakan, murid tidak', () => {
    expect(peranLokalDariRoles(['tu'])).toEqual(['TU']);
    expect(peranLokalDariRoles(['guru', 'ortu'])).toEqual(['GURU', 'ORTU']);
    expect(peranLokalDariRoles(['superadmin'])).toEqual(['ADMIN']);
    expect(peranLokalDariRoles(['murid'])).toEqual([]);
  });
  test('JIT: tu > guru > ortu; admin dan murid tidak JIT', () => {
    expect(peranJit(['tu'])).toBe('TU');
    expect(peranJit(['guru', 'tu'])).toBe('TU');
    expect(peranJit(['ortu'])).toBe('ORTU');
    expect(peranJit(['admin'])).toBeNull();
    expect(peranJit(['admin', 'tu'])).toBeNull();
    expect(peranJit(['murid'])).toBeNull();
  });
});

const lokal = (peran: string, sub: string | null = null, aktif = 1) => ({
  id: 1, username: '198001012005011001', peran, aktif, gezylogin_sub: sub,
});

describe('keputusan tautan SSO', () => {
  test('sub tertaut masuk; nonaktif ditolak', () => {
    expect(decideSsoLink({ sub: '9', roles: ['tu'], linkedUser: lokal('TU', '9'), usernameUser: null }).jenis)
      .toBe('masuk-tertaut');
    expect(decideSsoLink({ sub: '9', roles: ['tu'], linkedUser: lokal('TU', '9', 0), usernameUser: null }).jenis)
      .toBe('nonaktif');
  });
  test('username cocok + peran cocok auto-taut', () => {
    expect(decideSsoLink({ sub: '9', roles: ['tu'], linkedUser: null, usernameUser: lokal('TU') }).jenis)
      .toBe('tautkan');
  });
  test('username cocok peran beda konflik 409', () => {
    const k = decideSsoLink({ sub: '9', roles: ['guru'], linkedUser: null, usernameUser: lokal('TU') });
    expect(k.jenis).toBe('konflik');
  });
  test('username sudah tertaut sub lain konflik', () => {
    expect(decideSsoLink({ sub: '9', roles: ['tu'], linkedUser: null, usernameUser: lokal('TU', '7') }).jenis)
      .toBe('konflik');
  });
  test('tak dikenal tu/guru/ortu JIT', () => {
    expect(decideSsoLink({ sub: '9', roles: ['tu'], linkedUser: null, usernameUser: null }))
      .toEqual({ jenis: 'jit', peran: 'TU' });
    expect(decideSsoLink({ sub: '9', roles: ['ortu'], linkedUser: null, usernameUser: null }))
      .toEqual({ jenis: 'jit', peran: 'ORTU' });
  });
  test('admin pusat tak dikenal pending, bukan JIT', () => {
    expect(decideSsoLink({ sub: '9', roles: ['superadmin'], linkedUser: null, usernameUser: null }).jenis)
      .toBe('pending');
  });
  test('murid ditolak jelas', () => {
    expect(decideSsoLink({ sub: '9', roles: ['murid'], linkedUser: null, usernameUser: null }).jenis)
      .toBe('murid-ditolak');
  });
});

describe('userinfo + state', () => {
  test('parse userinfo valid dan tidak lengkap', () => {
    expect(parseUserinfo({ sub: 5, username: 'x', name: 'X', roles: ['tu'] })?.sub).toBe('5');
    expect(parseUserinfo({ username: 'x' })).toBeNull();
    expect(parseUserinfo(null)).toBeNull();
  });
  test('state cocok persis saja', () => {
    expect(stateCocok('abc', 'abc')).toBe(true);
    expect(stateCocok('abc', 'abd')).toBe(false);
    expect(stateCocok(undefined, 'abc')).toBe(false);
  });
});
