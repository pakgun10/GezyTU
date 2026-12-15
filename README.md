# GezyTU

Aplikasi staf tata usaha SMP keluarga Gezy: **persuratan** (surat masuk + disposisi kepsek, surat keluar bertemplat dengan penomoran otomatis satu urutan bersama per tahun dan persetujuan kepsek), **arsip digital** (kategori, pencarian, hak akses per peran), dan **layanan permintaan surat** (guru/orang tua mengajukan lewat SSO, TU memproses, hasil diunduh pemohon).

- Stack: Bun + Elysia + MariaDB (mysql2), server-rendered ringan, tema gelap/terang tersimpan, responsif laptop/tablet/HP (sidebar + header/footer fixed di laptop, bar ikon bawah + footer mengalir di HP).
- Domain: `tu.pakgun.web.id` · Port usulan: **3110** (3100–3106 dipakai aplikasi Gezy lain) · Database: `gezy_tu` · Versi: **0.2.0** (semver; `APP_VERSION` di `src/views.ts` satu sumber kebenaran, `package.json` mengikuti).
- 0.2.0: sinkronisasi otomatis data master GezyLogin — ketukan webhook pusat (`POST /api/directory-sync/knock`, HMAC `X-Gezy-Signature` bila `GEZYLOGIN_WEBHOOK_SECRET` terisi), cek berkala 15 menit (menit :14/:29/:44/:59 WIB), paksa harian 01.00 WIB, memakai jalur terapkan yang sama persis dengan Sinkronkan Sekarang (flag kepsek + data surat/arsip/layanan tidak disentuh; yang hilang dari pusat dinonaktifkan, tidak dihapus). Gerbang wajib: otomatis hanya sesudah `GEZYLOGIN_CLIENT_SECRET` terisi DAN sinkronisasi manual berhasil bersih pernah terjadi; sebelum itu diam berstatus menunggu di kartu Sinkronisasi Otomatis (mode, versi, cek/sinkron terakhir, status + Baris Gagal, perkiraan cek berikut, saklar Otomatis/Manual). Baris Gagal = status Sebagian dan versi tidak maju. `GEZYLOGIN_AUTO_SYNC=0` mematikan. Migrasi `002_sinkronisasi_otomatis` (tabel `sync_otomatis_state`) — jalankan `bun run migrate` saat deploy.
- 0.1.1: tombol mata lihat/sembunyikan kata sandi di semua field sandi (login, ganti sandi, kata sandi awal buat akun lokal) — mata/mata coret SVG 44×44px, aria-label "Tampilkan kata sandi"/"Sembunyikan kata sandi", nilai utuh, fokus tetap di field, gelap/terang, HP tanpa overflow.
- Login: username NIP + kata sandi lokal (argon2id, cookie httpOnly) **dan** SSO GezyLogin (`GET /auth/sso/start`, `GET /auth/callback`, OAuth2 PKCE S256, `client_id` `gezytu`). Peran lokal ADMIN/TU/GURU/ORTU + flag kepsek pada guru. Murid ditolak jelas. Admin/superadmin pusat tidak dibuatkan akun otomatis (antrean tautan pending); tu/guru/ortu tak dikenal dibuat JIT.
- Tanda tangan pilihan per surat: **basah** (cetak, tanda tangan, unggah pindaian hasil) atau **gambar ditempel** (gambar tanda tangan kepsek diunggah admin di Admin → Pengaturan).
- Cetak berkop lewat halaman cetak HTML; PDF dari menu Cetak → Simpan sebagai PDF peramban (tampilan sama persis).

## Urutan deploy (sesudah GezyLogin siap)

GezyTU bergantung pada GezyLogin pusat. Urutan yang benar:

1. **GezyLogin dulu**: tambah peran `tu`, daftarkan klien `gezytu` (confidential, scope `directory:read`, redirect `https://tu.pakgun.web.id/auth/callback`, sso_start_url `https://tu.pakgun.web.id/auth/sso/start`), izinkan peran tu/guru/ortu/admin, buat `client_secret`.
2. Deploy GezyTU (langkah di bawah), isi `.env` termasuk `GEZYLOGIN_CLIENT_SECRET`.
3. Login admin awal, ganti sandi, atur kop/format nomor/nama+NIP kepsek, unggah gambar tanda tangan bila dipakai.
4. Sinkronisasi pertama: Admin → Sinkronisasi → **Simulasi** dulu, baca laporan Baris Gagal, lalu **Sinkronkan Sekarang**.
5. Atur flag kepsek: Admin → Pengguna → centang Kepsek pada akun guru kepala sekolah.
6. Uji login SSO staf TU/guru/orang tua dan kartu GezyTU di portal/pengalih aplikasi.

## Deploy VPS (native, tanpa Docker)

Satu perintah per baris; berhenti dan periksa bila ada hasil yang tidak sesuai harapan.

```bash
cd /opt
```

```bash
git clone git@github-gezytu:pakgun10/GezyTU.git gezytu
```

```bash
cd /opt/gezytu
```

```bash
bun install
```

```bash
cp .env.example .env
```

```bash
nano .env
```

Isi `.env`: `PORT=3110`, kredensial database `gezy_tu`, `DATA_DIR=/var/lib/gezytu` (direktori persisten di luar repo), dan `GEZYLOGIN_CLIENT_SECRET` dari Panel Admin GezyLogin. Lalu:

```bash
mkdir -p /var/lib/gezytu/berkas
```

```bash
chmod 600 .env
```

```bash
bun run migrate
```

Hasil yang diharapkan: `migrasi selesai: gezy_tu`.

```bash
bun run seed
```

Hasil yang diharapkan: admin awal dibuat (`admin` / `admin123`, wajib ganti sandi) + 5 templat bawaan. Seed aman diulang (idempoten).

```bash
cp gezytu.service /etc/systemd/system/gezytu.service
```

Sesuaikan `WorkingDirectory`/`ExecStart` di unit bila direktori/letak Bun berbeda, lalu:

```bash
systemctl daemon-reload
```

```bash
systemctl enable --now gezytu
```

```bash
curl -s http://127.0.0.1:3110/health
```

Hasil yang diharapkan: `{"ok":true,"aplikasi":"gezytu","versi":"0.2.0"}`.

Pasang nginx dari `nginx-gezytu.conf.example` (domain `tu.pakgun.web.id`, proxy ke `127.0.0.1:3110`, `client_max_body_size 12m`), terbitkan sertifikat, lalu buka `https://tu.pakgun.web.id/login`.

### Pembaruan versi berikutnya

```bash
cd /opt/gezytu
```

```bash
git pull
```

```bash
bun install
```

```bash
bun run migrate
```

```bash
systemctl restart gezytu
```

Migrasi aditif bernomor dan idempoten; jalankan setiap pembaruan.

## Pengembangan lokal

```bash
bun install
```

```bash
bun run migrate
```

```bash
bun run seed
```

```bash
bun test
```

```bash
bun run dev
```

Aplikasi jalan di `http://127.0.0.1:3110` (atau `PORT` dari `.env`).

## Catatan data & backup

- Berkas unggahan (pindaian surat masuk, pindaian bertanda tangan, arsip, gambar tanda tangan) disimpan bernama acak di `DATA_DIR/berkas` (bawaan `./data/berkas`), diunduh hanya lewat endpoint berizin — tidak ada tautan publik langsung.
- Backup dalam aplikasi (Admin → Backup & Restore): satu JSON berisi semua tabel + daftar berkas. Berkas unggahan sendiri tidak ikut JSON; cadangkan direktori `data/berkas` bersama berkas backup. Restore bergerbang ketik `RESTORE`, mengganti isi tabel, dan mengeluarkan semua sesi.
- Sinkronisasi satu arah pusat → lokal; data kerja surat/arsip/layanan tidak pernah ditimpa. Yang hilang dari pusat dinonaktifkan, tidak dihapus.
- Impor CSV (templat) mendukung unggah berkas sebagai cara utama + tempel teks, dengan laporan Baris Gagal beralasan.
