import { esc, type Row } from './db';
import { ssoConfig } from './sso';
import { namaSekolahTampil, teksFooterTampil } from './sekolah';
import { labelPeran, type User } from './auth';

// Aturan versioning (semver): patch untuk perbaikan, minor untuk
// fitur baru yang terlihat pengguna, mayor untuk perubahan pemutus
// kompatibilitas. APP_VERSION satu-satunya sumber kebenaran versi
// (footer + /health); package.json mengikuti angka yang sama.
export const APP_VERSION = '0.1.1';

// Tombol mata lihat/sembunyikan kata sandi (0.1.1, permintaan Pak Gun
// 14 Des 2026: semua field kata sandi di semua aplikasi Gezy diberi
// mata). Pola pemakaian: bungkus field dalam <span class="pw-wrap">,
// beri input atribut data-pw-field, lalu taruh tombol ini sesudahnya.
// Perilaku (public/app.js, delegasi klik): type password<->text,
// nilai tidak berubah, type=button (tidak ikut submit), fokus tetap
// di field, ikon mata <-> mata coret, aria-label "Tampilkan kata
// sandi"/"Sembunyikan kata sandi". Markup + perilaku sama dengan
// GezyLogin 1.39.1 — ubah keduanya bersama.
export const PW_EYE_BUTTON = `<button type="button" class="pw-eye" data-pw-toggle aria-label="Tampilkan kata sandi" aria-pressed="false" title="Tampilkan kata sandi"><svg class="pw-eye-open" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg><svg class="pw-eye-closed" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><path d="M3 3l18 18"/><path d="M10.6 5.2A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 3.9M6.6 6.9A16.9 16.9 0 0 0 2 12s3.5 7 10 7c1.5 0 2.9-.4 4.1-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg></button>`;

export const CSS = `
:root{--bg:#0b0f1a;--card:#161c2e;--card2:#1d2540;--text:#f1f3f9;--muted:#9aa3b8;--line:#2a3352;--accent:#7c5cff;--accent2:#9d8cff;--ok:#22c55e;--warn:#f59e0b;--bad:#ef4444;--input:#0f1526}
[data-theme="light"]{--bg:#f4f6fb;--card:#ffffff;--card2:#eef1f8;--text:#171c2b;--muted:#5b6478;--line:#dbe1ee;--accent:#6a4dff;--accent2:#7c5cff;--ok:#16a34a;--warn:#b45309;--bad:#dc2626;--input:#ffffff}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text);min-height:100vh}
a{color:var(--accent2)}button,input,select,textarea{font:inherit;color:var(--text)}
.sidebar{display:flex;flex-direction:column;position:fixed;left:0;top:0;bottom:0;width:232px;background:var(--card);border-right:1px solid var(--line);z-index:20;padding:16px 12px}
.side-logo{font-size:19px;font-weight:800;padding:4px 10px 14px;border-bottom:1px solid var(--line);margin-bottom:12px}
.side-sekolah{font-size:12.5px;font-weight:600;color:var(--muted);margin-top:2px;line-height:1.35;overflow-wrap:anywhere}
.top-sekolah{font-size:13px;font-weight:600;color:var(--muted)}
.side-nav{display:flex;flex-direction:column;gap:4px;flex:1}
.side-link{display:flex;align-items:center;gap:11px;padding:10px 12px;border-radius:10px;color:var(--text);text-decoration:none;font-size:15px}
.side-link svg{flex:none}
.side-link.on{background:var(--accent);color:#fff}
.side-bottom{border-top:1px solid var(--line);padding-top:12px;display:flex;flex-direction:column;gap:10px}
.side-user{display:flex;align-items:center;gap:10px}
.avatar{width:38px;height:38px;border-radius:50%;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;flex:none}
.side-user .nama{font-size:14px;font-weight:700;line-height:1.3}
.side-user .peran{font-size:12px;color:var(--muted)}
.side-user .keluar{margin-left:auto;color:var(--muted);text-decoration:none;font-size:13px;flex:none}
.main{margin-left:232px;min-height:100vh;display:flex;flex-direction:column}
.main .wrap{flex:1;width:100%}
.topbar{position:sticky;top:0;z-index:15;display:flex;align-items:center;gap:6px;background:var(--card);border-bottom:1px solid var(--line);padding:8px 16px}
.top-kiri{flex:1;font-size:17px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.top-logo{display:none}
.top-btn{background:none;border:0;color:var(--text);width:44px;height:44px;border-radius:10px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex:none;font-size:19px}
.top-btn:hover{background:var(--card2)}
.top-notif{position:relative;display:flex}
.notif-panel{position:absolute;right:0;top:calc(100% + 8px);width:260px;max-width:80vw;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;box-shadow:0 8px 24px rgba(0,0,0,.35);z-index:30}
.notif-panel p{margin:0}
.top-aplikasi{position:relative;display:flex}
.aplikasi-panel{position:absolute;right:0;top:calc(100% + 8px);width:308px;max-width:calc(100vw - 24px);background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px;box-shadow:0 8px 24px rgba(0,0,0,.35);z-index:30}
.aplikasi-judul{font-size:13px;font-weight:700;color:var(--muted);margin:2px 4px 10px}
.aplikasi-kisi{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.aplikasi-ubin{display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 4px 10px;border-radius:12px;border:1px solid transparent;color:var(--text);text-decoration:none;text-align:center;min-height:44px}
a.aplikasi-ubin:hover{background:var(--card2)}
.aplikasi-ubin.di-sini{background:var(--card2);border-color:var(--accent)}
.aplikasi-ikon{width:44px;height:44px;border-radius:12px;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:800;overflow:hidden;flex:none}
.aplikasi-ikon img{width:100%;height:100%;object-fit:cover}
.aplikasi-nama{font-size:13px;line-height:1.25;overflow-wrap:anywhere}
.aplikasi-badge{font-size:11px;font-weight:700;color:var(--accent2)}
.aplikasi-portal{display:block;margin-top:10px;padding:11px 12px;border-top:1px solid var(--line);color:var(--text);text-decoration:none;font-size:14px;text-align:center;min-height:44px}
.aplikasi-portal:hover{background:var(--card2);border-radius:0 0 10px 10px}
.aplikasi-status{margin:4px;color:var(--muted);font-size:14px;text-align:center;padding:10px 0}
.bottombar{display:none}
.tema-mengambang{position:fixed;right:16px;bottom:16px;z-index:20;background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:999px;padding:10px 14px;cursor:pointer}
.wrap{max-width:1080px;margin:0 auto;padding:16px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px}
h1{font-size:22px;margin:4px 0 12px}h2{font-size:17px;margin:0 0 10px}.muted{color:var(--muted);font-size:14px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.row>*{flex:1;min-width:140px}
input,select,textarea{background:var(--input);border:1px solid var(--line);border-radius:10px;padding:10px 12px;width:100%}
label{display:block;font-size:13px;color:var(--muted);margin:10px 0 4px}
/* Tombol mata kata sandi (0.1.1): field dibungkus .pw-wrap, tombol
   44x44px di kanan, padding-right tetap supaya teks sandi tidak
   tertutup tombol saat tersembunyi maupun tampil; warna variabel
   tema jadi ikut gelap/terang. */
.pw-wrap{position:relative;display:block;max-width:100%}
.pw-wrap>input{padding-right:52px;min-height:44px}
.pw-eye{position:absolute;right:2px;top:50%;transform:translateY(-50%);width:44px;height:44px;min-width:44px;min-height:44px;display:flex;align-items:center;justify-content:center;border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;padding:0}
.pw-eye:hover{color:var(--text)}
.pw-eye:focus-visible{outline:2px solid var(--accent2);outline-offset:-2px}
.pw-eye svg[hidden]{display:none}
.btn{display:inline-block;background:var(--accent);color:#fff;border:0;border-radius:10px;padding:11px 18px;cursor:pointer;text-decoration:none;text-align:center;min-height:44px}
.btn.ghost{background:var(--card2);color:var(--text);border:1px solid var(--line)}
.btn.danger{background:var(--bad)}.btn.ok{background:var(--ok)}
table{width:100%;border-collapse:collapse}td,th{padding:9px 6px;border-bottom:1px solid var(--line);text-align:left;font-size:15px}
th{color:var(--muted);font-size:13px}
.pill{display:inline-block;padding:3px 10px;border-radius:999px;font-size:13px;background:var(--card2);border:1px solid var(--line)}
.pill.ok{background:var(--ok);color:#fff;border-color:var(--ok)}.pill.warn{background:var(--warn);color:#fff;border-color:var(--warn)}
.pill.bad{background:var(--bad);color:#fff;border-color:var(--bad)}
.subnav{display:flex;gap:8px;overflow-x:auto;padding:4px 2px 12px;margin-bottom:6px;scrollbar-width:thin}
.subnav a{flex:none;display:inline-flex;align-items:center;min-height:44px;padding:9px 16px;border-radius:999px;background:var(--card);border:1px solid var(--line);color:var(--text);text-decoration:none;font-size:15px}
.subnav a.on{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:700}
.kisi-admin{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px}
.kisi-admin .card{margin-bottom:0}
.tabel-gulir{max-height:520px;overflow:auto}
.aksi-baris{display:flex;gap:8px;flex-wrap:wrap;align-items:center;min-width:230px}.aksi-baris form{display:flex;gap:8px;align-items:center;margin:0}.aksi-baris select{width:auto;min-height:44px}.aksi-baris .btn{padding:11px 14px}
.tabel-gulir th{position:sticky;top:0;background:var(--card)}
.check{display:flex;gap:10px;align-items:flex-start;margin:12px 0;font-size:15px;color:var(--text)}
.check input{width:auto;margin-top:3px;flex:none}
.footer{max-width:1080px;margin:8px auto 24px;padding:12px 16px;border-top:1px solid var(--line);color:var(--muted);font-size:13px;text-align:center;line-height:1.6}
.footer b{color:var(--text)}
@media(max-width:640px){.wrap{padding:10px}td,th{font-size:14px}
.sidebar{display:none}
.main{margin-left:0;padding-bottom:64px}
.bottombar{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:20;background:var(--card);border-top:1px solid var(--line);padding:6px 4px calc(6px + env(safe-area-inset-bottom));justify-content:space-around;align-items:center}
.bottom-link{display:flex;align-items:center;justify-content:center;flex:1;min-width:0;max-width:48px;height:44px;border-radius:12px;color:var(--muted);text-decoration:none}
.bottom-link.on{background:var(--accent);color:#fff}
.topbar{padding:8px 12px}.top-judul{display:none}.top-logo{display:inline}
/* Panel aplikasi di HP: lembar selebar layar di bawah topbar —
   tombol grid bukan tombol paling kanan, panel 308px yang menempel
   ke tombol akan meluber keluar layar kiri. */
.aplikasi-panel{position:fixed;left:12px;right:12px;width:auto;top:68px}}
@media print{.sidebar,.topbar,.bottombar,.noprint,.footer,.tema-mengambang,.pw-eye{display:none!important}.main{margin-left:0}body{background:#fff;color:#000}.card{border:1px solid #999;break-inside:avoid}}

.tabel-bungkus{overflow-x:auto}
textarea{min-height:90px;resize:vertical}
.isi-surat{white-space:pre-wrap;line-height:1.65;font-size:15.5px}
.kop{text-align:center;border-bottom:3px double #111;padding-bottom:10px;margin-bottom:18px}
.kop .sekolah{font-size:21px;font-weight:800;letter-spacing:.02em}
.kop .kecil{font-size:13px;color:#333}
.lembar-cetak{background:#fff;color:#111;border:1px solid var(--line);border-radius:8px;padding:28px;max-width:820px;margin:0 auto}
.lembar-cetak .isi-surat{font-family:Georgia,'Times New Roman',serif}
.ttd{margin-top:36px;display:flex;justify-content:flex-end}
.ttd .blok{width:260px;text-align:left}
.ttd img{max-height:90px;max-width:230px;display:block}
.ruang-ttd{height:84px}
.aksi{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.aksi form{margin:0}
.bahaya{border-color:var(--bad)}
.stat-kisi{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px}
.stat-kisi .card{margin-bottom:0}
.stat-angka{font-size:34px;font-weight:800;line-height:1.1}
@media print{.lembar-cetak{border:0;padding:0;max-width:none}.wrap{padding:0}}
`;

const IKON: Record<string, string> = {
  beranda: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  'surat-masuk': '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  'surat-keluar': '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  templat: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  arsip: '<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/>',
  layanan: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
  admin: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  aplikasi: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  keluar: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
};

function ikon(nama: string): string {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IKON[nama] || ''}</svg>`;
}

interface MenuItem {
  kunci: string;
  label: string;
  href: string;
}

function menuUntuk(user: User | null): MenuItem[] {
  if (!user) return [];
  const m: MenuItem[] = [{ kunci: 'beranda', label: 'Beranda', href: '/' }];
  const tu = user.peran === 'TU' || user.peran === 'ADMIN';
  const kepsek = user.peran === 'ADMIN' || (user.peran === 'GURU' && !!user.kepsek);
  if (tu || kepsek) m.push({ kunci: 'surat-masuk', label: 'Surat Masuk', href: '/surat-masuk' });
  else if (user.peran === 'GURU') m.push({ kunci: 'surat-masuk', label: 'Disposisi Saya', href: '/surat-masuk' });
  if (tu || kepsek) m.push({ kunci: 'surat-keluar', label: 'Surat Keluar', href: '/surat-keluar' });
  if (tu) m.push({ kunci: 'templat', label: 'Templat Surat', href: '/templat' });
  m.push({ kunci: 'arsip', label: 'Arsip Digital', href: '/arsip' });
  m.push({
    kunci: 'layanan',
    label: tu ? 'Layanan Surat' : 'Permintaan Surat',
    href: '/layanan',
  });
  if (user.peran === 'ADMIN') m.push({ kunci: 'admin', label: 'Admin', href: '/admin' });
  return m;
}

const KUNCI_JUDUL: Record<string, string> = {
  Beranda: 'beranda',
  'Surat Masuk': 'surat-masuk',
  'Disposisi Saya': 'surat-masuk',
  'Surat Keluar': 'surat-keluar',
  'Templat Surat': 'templat',
  'Arsip Digital': 'arsip',
  'Layanan Surat': 'layanan',
  'Permintaan Surat': 'layanan',
  Admin: 'admin',
  Pengguna: 'admin',
  Sinkronisasi: 'admin',
  'Tautan SSO': 'admin',
  Pengaturan: 'admin',
  'Log Aktivitas': 'admin',
  'Backup & Restore': 'admin',
};

export function layout(title: string, user: User | null, body: string, extra = '', namaSekolah = namaSekolahTampil()): string {
  const menu = menuUntuk(user);
  const aktif = KUNCI_JUDUL[title] || '';
  const tautan = (item: MenuItem, cls: string, denganLabel: boolean) =>
    `<a class="${cls}${item.kunci === aktif ? ' on' : ''}" href="${item.href}" aria-label="${esc(item.label)}"${item.kunci === aktif ? ' aria-current="page"' : ''}>${ikon(item.kunci)}${denganLabel ? `<span>${esc(item.label)}</span>` : ''}</a>`;
  const sidebar = user
    ? `<aside class="sidebar"><div class="side-logo">GezyTU<div class="side-sekolah">${esc(namaSekolah)}</div></div>
    <nav class="side-nav">${menu.map((m) => tautan(m, 'side-link', true)).join('')}</nav>
    <div class="side-bottom">
      <div class="side-user"><span class="avatar">${esc((user.nama || '?').trim().charAt(0).toUpperCase())}</span>
      <span><span class="nama">${esc(user.nama)}</span><br><span class="peran">${esc(labelPeran(user))}</span></span>
      <a class="keluar" href="/logout">Keluar</a></div>
    </div></aside>`
    : '';
  // HP: bottombar hanya ikon navigasi + keluar; toggle tema di topbar.
  // Tanpa pengguna login (halaman login), toggle tema mengambang.
  const bottombar = user
    ? `<nav class="bottombar">${menu.map((m) => tautan(m, 'bottom-link', false)).join('')}<a class="bottom-link" href="/logout" aria-label="Keluar">${ikon('keluar')}</a></nav>`
    : `<button class="tema-mengambang noprint tema-ikon" onclick="toggleTema()" aria-label="Ganti tema">☀️</button>`;
  const portal = `${ssoConfig().baseUrl}/portal`;
  const topbar = user
    ? `<header class="topbar"><div class="top-kiri"><span class="top-judul">${esc(title || 'GezyTU')}</span><span class="top-logo">GezyTU <span class="top-sekolah">· ${esc(namaSekolah)}</span></span></div>
    <div class="top-aplikasi"><button class="top-btn" id="aplikasiBtn" onclick="toggleAplikasi(event)" aria-label="Aplikasi" aria-haspopup="true" aria-expanded="false">${ikon('aplikasi')}</button>
    <div class="aplikasi-panel" id="aplikasiPanel" hidden><div class="aplikasi-judul">Aplikasi Gezy</div>
    <div id="aplikasiIsi"><p class="aplikasi-status">Memuat aplikasi…</p></div>
    <a class="aplikasi-portal" id="aplikasiPortal" href="${esc(portal)}">Portal GezyLogin</a></div></div>
    <button class="top-btn tema-ikon" onclick="toggleTema()" aria-label="Ganti tema">☀️</button></header>`
    : '';
  return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — GezyTU</title><link rel="manifest" href="/public/manifest.json?v=${APP_VERSION}"><style>${CSS}</style></head>
<body>${sidebar}${bottombar}
<div class="main">${topbar}<div class="wrap">${body}</div>
<footer class="footer"><div>${esc(teksFooterTampil())}</div><div>Versi ${APP_VERSION}</div></footer></div>
<script>
function temaAwal(){try{return localStorage.getItem('gezytu-tema')||(matchMedia('(prefers-color-scheme: light)').matches?'light':'gelap')}catch(e){return 'gelap'}}
function segarkanIkonTema(){var terang=document.documentElement.getAttribute('data-theme')==='light';document.querySelectorAll('.tema-ikon').forEach(function(el){el.textContent=terang?'🌙':'☀️';});}
document.documentElement.setAttribute('data-theme',temaAwal()==='light'?'light':'dark');
segarkanIkonTema();
function toggleTema(){var t=document.documentElement.getAttribute('data-theme')==='light'?'gelap':'light';document.documentElement.setAttribute('data-theme',t==='light'?'light':'dark');try{localStorage.setItem('gezytu-tema',t)}catch(e){}segarkanIkonTema();}
// Pengalih aplikasi: daftar diambil sekali dari /api/aplikasi
// (server yang bicara ke GezyLogin; secret/token tidak ke peramban).
// Gagal ambil -> panel tetap hanya tautan Portal GezyLogin.
var aplikasiDimuat=false;
function tutupAplikasi(){var p=document.getElementById('aplikasiPanel');if(p)p.hidden=true;var b=document.getElementById('aplikasiBtn');if(b)b.setAttribute('aria-expanded','false');}
function toggleAplikasi(ev){if(ev)ev.stopPropagation();var p=document.getElementById('aplikasiPanel');if(!p)return;var buka=p.hidden;p.hidden=!buka;var b=document.getElementById('aplikasiBtn');if(b)b.setAttribute('aria-expanded',String(buka));if(buka)muatAplikasi();}
function ubinAplikasi(a){var el=document.createElement(a.di_sini||!a.href?'div':'a');el.className='aplikasi-ubin'+(a.di_sini?' di-sini':'');if(el.tagName==='A')el.href=a.href;if(a.di_sini)el.setAttribute('aria-current','true');
var ikon=document.createElement('span');ikon.className='aplikasi-ikon';
if(a.icon&&/^https?:\\/\\//.test(a.icon)){var img=document.createElement('img');img.src=a.icon;img.alt='';img.loading='lazy';ikon.appendChild(img);}
else ikon.textContent=a.icon||(a.name||'?').trim().charAt(0).toUpperCase();
var nama=document.createElement('span');nama.className='aplikasi-nama';nama.textContent=a.name||'';
el.appendChild(ikon);el.appendChild(nama);
if(a.di_sini){var badge=document.createElement('span');badge.className='aplikasi-badge';badge.textContent='Di sini';el.appendChild(badge);}
return el;}
function muatAplikasi(){if(aplikasiDimuat)return;aplikasiDimuat=true;var isi=document.getElementById('aplikasiIsi');if(!isi)return;
fetch('/api/aplikasi',{headers:{'Accept':'application/json'}}).then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(function(d){
var portal=document.getElementById('aplikasiPortal');if(portal&&d.portal)portal.href=d.portal;
isi.textContent='';
if(!d.apps||!d.apps.length){var s=document.createElement('p');s.className='aplikasi-status';s.textContent='Daftar aplikasi belum tersedia.';isi.appendChild(s);return;}
var kisi=document.createElement('div');kisi.className='aplikasi-kisi';
d.apps.forEach(function(a){kisi.appendChild(ubinAplikasi(a));});isi.appendChild(kisi);
}).catch(function(){isi.textContent='';var s=document.createElement('p');s.className='aplikasi-status';s.textContent='Daftar aplikasi belum tersedia.';isi.appendChild(s);});}
document.addEventListener('click',function(ev){var ap=document.getElementById('aplikasiPanel');if(ap&&!ap.hidden&&!ap.contains(ev.target))tutupAplikasi();});
document.addEventListener('keydown',function(ev){if(ev.key==='Escape')tutupAplikasi();});
</script><script src="/public/app.js?v=${APP_VERSION}"></script>${extra}</body></html>`;
}

export function loginPage(pesan = '', namaSekolah = namaSekolahTampil()): string {
  return layout(
    'Masuk',
    null,
    `<div class="card" style="max-width:420px;margin:40px auto"><h1>Masuk GezyTU</h1>
    <p class="muted">${esc(namaSekolah)} — persuratan, arsip digital, dan layanan surat tata usaha. Masuk dengan akun GezyLogin, atau username (NIP) + kata sandi lokal.</p>
    ${pesan ? `<p style="color:var(--bad)">${esc(pesan)}</p>` : ''}
    <form method="post" action="/login">
    <label>Username (NIP)</label><input name="username" autocomplete="username" required>
    <label>Kata sandi</label><span class="pw-wrap"><input name="password" type="password" autocomplete="current-password" required data-pw-field>${PW_EYE_BUTTON}</span>
    <div style="margin-top:14px"><button class="btn" style="width:100%">Masuk</button></div></form>
    <p class="muted" style="text-align:center;margin:14px 0 8px">atau</p>
    <a class="btn ghost" style="width:100%" href="/auth/sso/start">Masuk dengan GezyLogin</a>
    <p class="muted">Guru dan orang tua mengajukan permintaan surat lewat GezyLogin. Murid tidak memakai GezyTU.</p></div>`,
    '',
    namaSekolah,
  );
}

export function pillStatus(status: string): string {
  const kelas: Record<string, string> = {
    BARU: 'warn', DIDISPOSISI: '', DIPROSES: '', SELESAI: 'ok',
    DRAF: '', DIAJUKAN: 'warn', DISETUJUI: '', DITOLAK: 'bad',
    TERBIT: 'ok', BATAL: 'bad', BELUM: 'warn',
  };
  const label: Record<string, string> = {
    BARU: 'Baru', DIDISPOSISI: 'Didisposisi', DIPROSES: 'Diproses', SELESAI: 'Selesai',
    DRAF: 'Draf', DIAJUKAN: 'Menunggu persetujuan', DISETUJUI: 'Disetujui, belum terbit',
    DITOLAK: 'Ditolak', TERBIT: 'Terbit', BATAL: 'Batal', BELUM: 'Belum selesai',
  };
  return `<span class="pill ${kelas[status] || ''}">${esc(label[status] || status)}</span>`;
}

export function subnavAdmin(aktif: string): string {
  const item: [string, string][] = [
    ['ringkasan', 'Ringkasan'], ['pengguna', 'Pengguna'], ['sinkronisasi', 'Sinkronisasi'],
    ['tautan-sso', 'Tautan SSO'], ['pengaturan', 'Pengaturan'],
    ['log', 'Log Aktivitas'], ['backup', 'Backup & Restore'],
  ];
  const href = (k: string) => (k === 'ringkasan' ? '/admin' : `/admin/${k}`);
  return `<nav class="subnav">${item.map(([k, label]) =>
    `<a href="${href(k)}"${k === aktif ? ' class="on"' : ''}>${label}</a>`).join('')}</nav>`;
}

export type { Row };
