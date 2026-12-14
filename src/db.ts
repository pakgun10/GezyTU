import mysql from 'mysql2/promise';

export const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'gezy_tu',
  waitForConnections: true,
  connectionLimit: 10,
  timezone: '+07:00',
});

export type Row = Record<string, any>;

export async function q<T = Row>(sql: string, params: any[] = []): Promise<T[]> {
  const [rows] = await pool.query(sql, params);
  return rows as T[];
}

export async function q1<T = Row>(sql: string, params: any[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}

export async function getSetting(key: string, fallback: string): Promise<string> {
  const row = await q1<{ nilai: string }>('SELECT nilai FROM pengaturan WHERE kunci = ?', [key]);
  return row ? row.nilai : fallback;
}

export async function setSetting(key: string, nilai: string): Promise<void> {
  await q(
    'INSERT INTO pengaturan (kunci, nilai) VALUES (?, ?) ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)',
    [key, nilai],
  );
}

/**
 * Tanggal 'YYYY-MM-DD' dari string atau objek Date. Date yang dibaca
 * dari database (kolom DATE) adalah tengah malam WIB, jadi digeser
 * +7 jam dulu baru diambil komponen UTC-nya — tanpa itu, proses yang
 * berjalan di zona UTC akan membaca tanggalnya mundur sehari.
 */
export function tanggalStr(t: string | Date): string {
  if (typeof t === 'string') return t.slice(0, 10);
  const wib = new Date(t.getTime() + 7 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${wib.getUTCFullYear()}-${p(wib.getUTCMonth() + 1)}-${p(wib.getUTCDate())}`;
}

/** WIB hari ini sebagai YYYY-MM-DD (server berjalan di zona WIB). */
export function todayStr(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
