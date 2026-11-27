/**
 * Absensi Siswa - Face Recognition (prototype)
 * Server HTTP minimal tanpa framework, database SQLite bawaan Node.
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3400);
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'absensi.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nis TEXT NOT NULL UNIQUE,
    nama TEXT NOT NULL,
    kelas TEXT NOT NULL DEFAULT '',
    descriptor TEXT NOT NULL,
    photo TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES students(id),
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'hadir',
    created_at TEXT NOT NULL,
    UNIQUE(student_id, date)
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(date);
`);

/* ---------------- helpers ---------------- */

const nowDate = () => new Date().toISOString().slice(0, 10);
const nowTime = () => new Date().toTimeString().slice(0, 8);

function getSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, String(value));
}

const DEFAULTS = {
  school_name: 'SMP Nusa Bangsa',
  threshold: '0.50',
  late_after: '07:15',
  auto_mark: '1',
};

for (const [k, v] of Object.entries(DEFAULTS)) {
  if (!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(k)) setSetting(k, v);
}

function json(res, code, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Payload terlalu besar'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.bin': 'application/octet-stream',
};

function serveStatic(req, res, urlPath) {
  const safe = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    // SPA fallback untuk navigasi halaman
    if (!urlPath.startsWith('/api/')) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    } else {
      return json(res, 404, { success: false, message: 'Tidak ditemukan' });
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=604800',
  });
  fs.createReadStream(filePath).pipe(res);
}

/* ---------------- API routes ---------------- */

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

route('GET', /^\/api\/health$/, (req, res) => {
  json(res, 200, { success: true, status: 'ok', time: new Date().toISOString() });
});

/* --- siswa --- */
route('GET', /^\/api\/students$/, (req, res) => {
  const rows = db
    .prepare(
      `SELECT s.id, s.nis, s.nama, s.kelas, s.active, s.created_at, s.photo,
              (SELECT COUNT(*) FROM attendance a WHERE a.student_id = s.id) AS total_hadir
       FROM students s ORDER BY s.kelas, s.nama`,
    )
    .all();
  json(res, 200, { success: true, data: rows });
});

route('GET', /^\/api\/students\/descriptors$/, (req, res) => {
  const rows = db
    .prepare('SELECT id, nama, kelas, descriptor, photo FROM students WHERE active = 1')
    .all();
  json(res, 200, {
    success: true,
    data: rows.map((r) => ({
      id: r.id,
      nama: r.nama,
      kelas: r.kelas,
      photo: r.photo,
      descriptor: JSON.parse(r.descriptor),
    })),
  });
});

route('POST', /^\/api\/students$/, async (req, res) => {
  const body = await readBody(req);
  const nis = String(body.nis || '').trim();
  const nama = String(body.nama || '').trim();
  const kelas = String(body.kelas || '').trim();
  const descriptor = body.descriptor;

  if (!nis || !nama) return json(res, 422, { success: false, message: 'NIS dan nama wajib diisi' });
  if (!Array.isArray(descriptor) || descriptor.length !== 128) {
    return json(res, 422, {
      success: false,
      message: 'Descriptor wajah tidak valid — ulangi pengambilan foto',
    });
  }
  if (db.prepare('SELECT 1 FROM students WHERE nis = ?').get(nis)) {
    return json(res, 409, { success: false, message: `NIS ${nis} sudah terdaftar` });
  }

  const info = db
    .prepare(
      'INSERT INTO students (nis, nama, kelas, descriptor, photo, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(nis, nama, kelas, JSON.stringify(descriptor), body.photo || null, new Date().toISOString());

  json(res, 201, {
    success: true,
    data: { id: Number(info.lastInsertRowid), nis, nama, kelas },
  });
});

route('DELETE', /^\/api\/students\/(\d+)$/, (req, res, m) => {
  const id = Number(m[1]);
  db.prepare('DELETE FROM attendance WHERE student_id = ?').run(id);
  const info = db.prepare('DELETE FROM students WHERE id = ?').run(id);
  if (!info.changes) return json(res, 404, { success: false, message: 'Siswa tidak ditemukan' });
  json(res, 200, { success: true, message: 'Siswa dihapus' });
});

/* --- absensi --- */
route('POST', /^\/api\/attendance$/, async (req, res) => {
  const body = await readBody(req);
  const studentId = Number(body.student_id);
  if (!studentId) return json(res, 422, { success: false, message: 'student_id wajib' });

  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(studentId);
  if (!student) return json(res, 404, { success: false, message: 'Siswa tidak ditemukan' });

  const date = nowDate();
  const time = nowTime();
  const lateAfter = getSetting('late_after', '07:15');
  const status = time > `${lateAfter}:00` ? 'terlambat' : 'hadir';

  const existing = db
    .prepare('SELECT * FROM attendance WHERE student_id = ? AND date = ?')
    .get(studentId, date);

  if (existing) {
    return json(res, 200, {
      success: true,
      duplicate: true,
      message: `${student.nama} sudah absen hari ini pukul ${existing.time}`,
      data: { ...existing, nama: student.nama, kelas: student.kelas },
    });
  }

  const confidence = Number(body.confidence) || 0;
  const info = db
    .prepare(
      'INSERT INTO attendance (student_id, date, time, confidence, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(studentId, date, time, confidence, status, new Date().toISOString());

  json(res, 201, {
    success: true,
    message: `${student.nama} tercatat ${status}`,
    data: {
      id: Number(info.lastInsertRowid),
      student_id: studentId,
      nama: student.nama,
      kelas: student.kelas,
      date,
      time,
      status,
      confidence,
    },
  });
});

route('GET', /^\/api\/attendance$/, (req, res, m, url) => {
  const date = url.searchParams.get('date') || nowDate();
  const rows = db
    .prepare(
      `SELECT a.*, s.nama, s.kelas, s.nis
       FROM attendance a JOIN students s ON s.id = a.student_id
       WHERE a.date = ? ORDER BY a.time DESC`,
    )
    .all(date);
  json(res, 200, { success: true, date, data: rows });
});

route('DELETE', /^\/api\/attendance\/(\d+)$/, (req, res, m) => {
  const info = db.prepare('DELETE FROM attendance WHERE id = ?').run(Number(m[1]));
  if (!info.changes) return json(res, 404, { success: false, message: 'Data tidak ditemukan' });
  json(res, 200, { success: true, message: 'Absensi dibatalkan' });
});

/* --- laporan --- */
route('GET', /^\/api\/reports$/, (req, res, m, url) => {
  const from = url.searchParams.get('from') || nowDate();
  const to = url.searchParams.get('to') || nowDate();

  const summary = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'hadir' THEN 1 ELSE 0 END) AS hadir,
         SUM(CASE WHEN status = 'terlambat' THEN 1 ELSE 0 END) AS terlambat,
         COUNT(*) AS total
       FROM attendance WHERE date BETWEEN ? AND ?`,
    )
    .get(from, to);

  const daily = db
    .prepare(
      `SELECT date,
              SUM(CASE WHEN status = 'hadir' THEN 1 ELSE 0 END) AS hadir,
              SUM(CASE WHEN status = 'terlambat' THEN 1 ELSE 0 END) AS terlambat,
              COUNT(*) AS total
       FROM attendance WHERE date BETWEEN ? AND ?
       GROUP BY date ORDER BY date DESC`,
    )
    .all(from, to);

  const perStudent = db
    .prepare(
      `SELECT s.id, s.nis, s.nama, s.kelas,
              SUM(CASE WHEN a.status = 'hadir' THEN 1 ELSE 0 END) AS hadir,
              SUM(CASE WHEN a.status = 'terlambat' THEN 1 ELSE 0 END) AS terlambat,
              COUNT(a.id) AS total_absen
       FROM students s LEFT JOIN attendance a
         ON a.student_id = s.id AND a.date BETWEEN ? AND ?
       GROUP BY s.id ORDER BY s.kelas, s.nama`,
    )
    .all(from, to);

  const totalStudents = db.prepare('SELECT COUNT(*) AS n FROM students').get().n;

  json(res, 200, {
    success: true,
    from,
    to,
    summary: {
      hadir: summary.hadir || 0,
      terlambat: summary.terlambat || 0,
      total: summary.total || 0,
      total_siswa: totalStudents,
    },
    daily,
    perStudent,
  });
});

route('GET', /^\/api\/reports\/export$/, (req, res, m, url) => {
  const from = url.searchParams.get('from') || nowDate();
  const to = url.searchParams.get('to') || nowDate();
  const rows = db
    .prepare(
      `SELECT a.date, a.time, a.status, s.nis, s.nama, s.kelas
       FROM attendance a JOIN students s ON s.id = a.student_id
       WHERE a.date BETWEEN ? AND ? ORDER BY a.date, a.time`,
    )
    .all(from, to);

  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [
    ['Tanggal', 'Jam', 'NIS', 'Nama', 'Kelas', 'Status'].map(esc).join(','),
    ...rows.map((r) => [r.date, r.time, r.nis, r.nama, r.kelas, r.status].map(esc).join(',')),
  ].join('\r\n');

  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="absensi_${from}_${to}.csv"`,
  });
  res.end('\ufeff' + csv);
});

/* --- pengaturan --- */
route('GET', /^\/api\/settings$/, (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  json(res, 200, { success: true, data: out });
});

route('PUT', /^\/api\/settings$/, async (req, res) => {
  const body = await readBody(req);
  const allowed = ['school_name', 'threshold', 'late_after', 'auto_mark'];
  const changed = {};
  for (const k of allowed) {
    if (body[k] !== undefined) {
      setSetting(k, body[k]);
      changed[k] = String(body[k]);
    }
  }
  json(res, 200, { success: true, message: 'Pengaturan disimpan', data: changed });
});

/* --- ringkasan dasbor --- */
route('GET', /^\/api\/summary$/, (req, res) => {
  const date = nowDate();
  const today = db
    .prepare(
      `SELECT SUM(CASE WHEN status='hadir' THEN 1 ELSE 0 END) AS hadir,
              SUM(CASE WHEN status='terlambat' THEN 1 ELSE 0 END) AS terlambat,
              COUNT(*) AS total
       FROM attendance WHERE date = ?`,
    )
    .get(date);
  const totalStudents = db.prepare('SELECT COUNT(*) AS n FROM students').get().n;
  const recent = db
    .prepare(
      `SELECT a.time, a.status, s.nama, s.kelas FROM attendance a
       JOIN students s ON s.id = a.student_id
       WHERE a.date = ? ORDER BY a.time DESC LIMIT 8`,
    )
    .all(date);

  json(res, 200, {
    success: true,
    data: {
      date,
      total_siswa: totalStudents,
      hadir: today.hadir || 0,
      terlambat: today.terlambat || 0,
      tercatat: today.total || 0,
      belum: Math.max(0, totalStudents - (today.total || 0)),
      recent,
    },
  });
});

/* ---------------- server ---------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const match = pathname.match(r.pattern);
        if (match) {
          await r.handler(req, res, match, url);
          return;
        }
      }
      return json(res, 404, { success: false, message: 'Endpoint tidak ditemukan' });
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[error]', err.message);
    if (!res.headersSent) json(res, 500, { success: false, message: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Absensi server berjalan di http://${HOST}:${PORT}`);
});
