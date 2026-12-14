// Tes tombol mata kata sandi (0.1.1): semua field sandi GezyTU diberi
// mata — login (1, src/views.ts), ganti sandi (1) dan kata sandi awal
// buat akun lokal (1, keduanya src/index.ts). Total 3 field.
// Murni markup/CSS/JS, tanpa DB.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_VERSION, CSS, PW_EYE_BUTTON, loginPage } from '../src/views';

const root = join(import.meta.dir, '..');
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe('tombol mata kata sandi', () => {
  test('versi patch 0.1.1', () => {
    expect(APP_VERSION).toBe('0.1.1');
  });

  test('tombol mata: type=button, aria-label, ikon mata + mata coret', () => {
    expect(PW_EYE_BUTTON).toContain('type="button"');
    expect(PW_EYE_BUTTON).toContain('class="pw-eye"');
    expect(PW_EYE_BUTTON).toContain('data-pw-toggle');
    expect(PW_EYE_BUTTON).toContain('aria-label="Tampilkan kata sandi"');
    expect(PW_EYE_BUTTON).toContain('aria-pressed="false"');
    expect(PW_EYE_BUTTON).toContain('pw-eye-open');
    expect(PW_EYE_BUTTON).toContain('pw-eye-closed');
  });

  test('halaman login: tepat 1 field sandi bermata + footer Versi 0.1.1', () => {
    const html = loginPage();
    expect(count(html, 'type="password"')).toBe(1);
    expect(count(html, 'data-pw-field')).toBe(1);
    expect(count(html, 'data-pw-toggle')).toBe(1);
    expect(html).toContain('Versi 0.1.1');
    expect(html).toContain('/public/app.js?v=0.1.1');
  });

  test('index.ts: ganti sandi + buat akun lokal, tepat 2 field bermata', () => {
    const index = readFileSync(join(root, 'src', 'index.ts'), 'utf8');
    expect(count(index, 'type="password"')).toBe(2);
    expect(count(index, 'data-pw-field')).toBe(2);
    expect(count(index, '${PW_EYE_BUTTON}')).toBe(2);
  });

  test('CSS: target mata 44x44, padding kanan field tetap, ikon hidden', () => {
    expect(CSS).toContain('.pw-eye{');
    expect(CSS).toContain('width:44px;height:44px');
    expect(CSS).toContain('padding-right:52px');
    expect(CSS).toContain('.pw-eye svg[hidden]{display:none}');
  });

  test('app.js: toggle type, label berganti, fokus kembali ke field', () => {
    const appJs = readFileSync(join(root, 'public', 'app.js'), 'utf8');
    expect(appJs).toContain('input.type=show?"text":"password"');
    expect(appJs).toContain('"Sembunyikan kata sandi"');
    expect(appJs).toContain('"Tampilkan kata sandi"');
    expect(appJs).toContain('input.focus()');
    expect(appJs).toContain('e.preventDefault()');
  });
});
