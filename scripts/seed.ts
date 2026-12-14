import { pool, q, q1 } from '../src/db';
import { hashPassword } from '../src/auth';
import { TEMPLAT_BAWAAN } from '../src/surat';

// Seed awal idempoten: admin awal (wajib ganti sandi) + 5 templat
// bawaan. Data master guru/TU/murid/ortu datang dari sinkronisasi
// GezyLogin; akun TU/guru/ortu juga lahir JIT saat login SSO pertama.
const existing = await q1('SELECT id FROM users WHERE username = ?', ['admin']);
if (!existing) {
  const hash = await hashPassword('admin123');
  await q(
    "INSERT INTO users (username, password_hash, nama, peran, harus_ganti_sandi) VALUES ('admin', ?, 'Administrator', 'ADMIN', 1)",
    [hash],
  );
  console.log('admin dibuat: admin / admin123 (wajib ganti sandi saat login pertama)');
} else {
  console.log('admin sudah ada, dilewati');
}

for (const t of TEMPLAT_BAWAAN) {
  const ada = await q1('SELECT id FROM templat_surat WHERE nama = ?', [t.nama]);
  if (ada) {
    console.log('templat sudah ada, dilewati:', t.nama);
    continue;
  }
  await q(
    'INSERT INTO templat_surat (nama, kategori, isi, bawaan) VALUES (?, ?, ?, 1)',
    [t.nama, t.kategori, t.isi],
  );
  console.log('templat bawaan dibuat:', t.nama);
}
await pool.end();
