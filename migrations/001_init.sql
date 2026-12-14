-- GezyTU 001_init (0.1.0) — skema fase 1: persuratan + arsip + layanan.
-- Charset utf8mb4, waktu disimpan WIB mengikuti zona waktu server aplikasi.
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.

CREATE TABLE IF NOT EXISTS users (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  nama VARCHAR(128) NOT NULL,
  peran ENUM('ADMIN','TU','GURU','ORTU') NOT NULL,
  kepsek TINYINT(1) NOT NULL DEFAULT 0,
  aktif TINYINT(1) NOT NULL DEFAULT 1,
  harus_ganti_sandi TINYINT(1) NOT NULL DEFAULT 0,
  gezylogin_sub VARCHAR(64) NULL UNIQUE,
  phone VARCHAR(32) NULL,
  jenis_kelamin ENUM('L','P') NULL,
  terakhir_login DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sessions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  user_id BIGINT NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pengaturan (
  kunci VARCHAR(64) PRIMARY KEY,
  nilai TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS log_aktivitas (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NULL,
  aksi VARCHAR(64) NOT NULL,
  entitas VARCHAR(64) NULL,
  entitas_id BIGINT NULL,
  sebelum JSON NULL,
  sesudah JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Antrean login SSO admin/superadmin pusat yang belum dikenal:
-- TIDAK dibuatkan akun otomatis (tanpa JIT untuk admin); admin lokal
-- menautkannya manual dengan dropdown nama di Admin > Tautan SSO.
CREATE TABLE IF NOT EXISTS sso_tautan_pending (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  gezylogin_sub VARCHAR(64) NOT NULL UNIQUE,
  username VARCHAR(191) NOT NULL,
  nama VARCHAR(191) NOT NULL DEFAULT '',
  roles JSON NOT NULL,
  status ENUM('PENDING','DITOLAK') NOT NULL DEFAULT 'PENDING',
  pertama_terlihat DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  terakhir_terlihat DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sync_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  mode ENUM('simulasi','terapkan') NOT NULL,
  status ENUM('berjalan','selesai','gagal') NOT NULL DEFAULT 'berjalan',
  counts JSON NULL,
  errors JSON NULL,
  catatan JSON NULL,
  started_by BIGINT NULL,
  started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (started_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Data master tersinkron dari GezyLogin (pusat menang; data kerja
-- surat/arsip/layanan tidak pernah disentuh sinkronisasi).
CREATE TABLE IF NOT EXISTS kelas (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  central_id BIGINT NULL UNIQUE,
  kode VARCHAR(32) NOT NULL,
  nama VARCHAR(64) NOT NULL,
  tahun_ajaran VARCHAR(16) NOT NULL DEFAULT '',
  wali_kelas_id BIGINT NULL,
  aktif TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (wali_kelas_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS murid (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  central_id BIGINT NULL UNIQUE,
  nis VARCHAR(32) NOT NULL UNIQUE,
  nama VARCHAR(128) NOT NULL,
  kelas_id BIGINT NULL,
  aktif TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (kelas_id) REFERENCES kelas(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ortu_murid (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  ortu_user_id BIGINT NOT NULL,
  murid_id BIGINT NOT NULL,
  hubungan VARCHAR(32) NOT NULL DEFAULT 'Wali',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ortu_murid (ortu_user_id, murid_id),
  FOREIGN KEY (ortu_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (murid_id) REFERENCES murid(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS penugasan (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  guru_id BIGINT NOT NULL,
  kelas_id BIGINT NULL,
  mapel VARCHAR(96) NOT NULL DEFAULT '',
  aktif TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_penugasan (guru_id, kelas_id, mapel),
  FOREIGN KEY (guru_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (kelas_id) REFERENCES kelas(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Penomoran transaksional: satu urutan bersama surat keluar per
-- tahun + nomor agenda surat masuk per tahun. Baris dikunci
-- SELECT ... FOR UPDATE saat nomor diterbitkan.
CREATE TABLE IF NOT EXISTS penomoran (
  lingkup ENUM('KELUAR','AGENDA') NOT NULL,
  tahun INT NOT NULL,
  terakhir INT NOT NULL DEFAULT 0,
  PRIMARY KEY (lingkup, tahun)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS surat_masuk (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  nomor_agenda INT NOT NULL,
  tahun INT NOT NULL,
  tanggal_terima DATE NOT NULL,
  tanggal_surat DATE NULL,
  nomor_surat_pengirim VARCHAR(96) NULL,
  pengirim VARCHAR(191) NOT NULL,
  perihal VARCHAR(255) NOT NULL,
  berkas_nama_asli VARCHAR(255) NULL,
  berkas_path VARCHAR(255) NULL,
  berkas_mime VARCHAR(96) NULL,
  berkas_ukuran BIGINT NULL,
  status ENUM('BARU','DIDISPOSISI','DIPROSES','SELESAI') NOT NULL DEFAULT 'BARU',
  dibuat_oleh BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_agenda (tahun, nomor_agenda),
  FOREIGN KEY (dibuat_oleh) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS disposisi (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  surat_masuk_id BIGINT NOT NULL,
  dari_id BIGINT NOT NULL,
  ke_id BIGINT NOT NULL,
  catatan TEXT NOT NULL,
  tenggat DATE NULL,
  status ENUM('BELUM','SELESAI') NOT NULL DEFAULT 'BELUM',
  catatan_selesai TEXT NULL,
  selesai_pada DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (surat_masuk_id) REFERENCES surat_masuk(id) ON DELETE CASCADE,
  FOREIGN KEY (dari_id) REFERENCES users(id),
  FOREIGN KEY (ke_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS templat_surat (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  nama VARCHAR(128) NOT NULL UNIQUE,
  kategori VARCHAR(64) NOT NULL DEFAULT 'Umum',
  isi TEXT NOT NULL,
  bawaan TINYINT(1) NOT NULL DEFAULT 0,
  aktif TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS surat_keluar (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  templat_id BIGINT NULL,
  perihal VARCHAR(255) NOT NULL,
  variabel JSON NOT NULL,
  isi_templat TEXT NOT NULL DEFAULT '',
  isi_final TEXT NOT NULL DEFAULT '',
  status ENUM('DRAF','DIAJUKAN','DISETUJUI','DITOLAK','TERBIT','BATAL') NOT NULL DEFAULT 'DRAF',
  tanda_tangan ENUM('BASAH','GAMBAR') NOT NULL DEFAULT 'BASAH',
  tanggal_surat DATE NULL,
  nomor_urut INT NULL,
  tahun INT NULL,
  nomor_surat VARCHAR(128) NULL,
  berkas_tanda_tangan_nama VARCHAR(255) NULL,
  berkas_tanda_tangan_path VARCHAR(255) NULL,
  berkas_tanda_tangan_mime VARCHAR(96) NULL,
  berkas_tanda_tangan_ukuran BIGINT NULL,
  catatan_penolakan TEXT NULL,
  alasan_batal TEXT NULL,
  dibuat_oleh BIGINT NULL,
  diajukan_oleh BIGINT NULL,
  disetujui_oleh BIGINT NULL,
  diterbitkan_oleh BIGINT NULL,
  permintaan_id BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_nomor_keluar (tahun, nomor_urut),
  FOREIGN KEY (templat_id) REFERENCES templat_surat(id) ON DELETE SET NULL,
  FOREIGN KEY (dibuat_oleh) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (diajukan_oleh) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (disetujui_oleh) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (diterbitkan_oleh) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS permintaan_surat (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  peminta_id BIGINT NOT NULL,
  jenis VARCHAR(128) NOT NULL,
  keperluan TEXT NOT NULL,
  data_pendukung TEXT NULL,
  status ENUM('DIAJUKAN','DIPROSES','SELESAI','DITOLAK') NOT NULL DEFAULT 'DIAJUKAN',
  alasan_tolak TEXT NULL,
  surat_keluar_id BIGINT NULL,
  diproses_oleh BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (peminta_id) REFERENCES users(id),
  FOREIGN KEY (surat_keluar_id) REFERENCES surat_keluar(id) ON DELETE SET NULL,
  FOREIGN KEY (diproses_oleh) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS arsip (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  kategori VARCHAR(96) NOT NULL,
  judul VARCHAR(255) NOT NULL,
  tahun INT NOT NULL,
  kata_kunci VARCHAR(255) NULL,
  hak_akses ENUM('ADMIN','ADMIN_TU','STAF','SEMUA') NOT NULL DEFAULT 'ADMIN_TU',
  berkas_nama_asli VARCHAR(255) NOT NULL,
  berkas_path VARCHAR(255) NOT NULL,
  berkas_mime VARCHAR(96) NOT NULL,
  berkas_ukuran BIGINT NOT NULL,
  diunggah_oleh BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (diunggah_oleh) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO pengaturan (kunci, nilai) VALUES
  ('format_nomor', '421.3/{urut}/SMPN1P/{tahun}'),
  ('kop_alamat', ''),
  ('kop_telepon', ''),
  ('kop_email', ''),
  ('kop_situs', ''),
  ('nama_kepsek', ''),
  ('nip_kepsek', ''),
  ('tanda_tangan_kepsek_path', ''),
  ('tema_default', 'gelap');
