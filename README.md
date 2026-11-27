# Absensi Siswa — Face Recognition

Aplikasi absensi siswa berbasis pengenalan wajah. Berjalan sepenuhnya tanpa
dependensi npm: server memakai modul bawaan Node (HTTP + `node:sqlite`), dan
pengenalan wajah dijalankan di browser dengan face-api.js.

## Fitur

- **Live Absen** — kamera mendeteksi wajah, mencocokkan dengan data siswa, lalu
  mencatat kehadiran otomatis. Absen ganda ditolak, dengan jeda 6 detik agar satu
  wajah tidak tercatat berkali-kali.
- **Laporan** — rekap harian dan per siswa, filter rentang tanggal, ekspor CSV.
- **Pengaturan** — nama sekolah, batas jam terlambat, ambang kecocokan wajah,
  serta pendaftaran siswa dengan pengambilan wajah langsung dari kamera.

## Menjalankan

Prasyarat: Node.js 22+ (memakai `node:sqlite`).

```bash
node server.js
```

Server berjalan di `http://127.0.0.1:3400`. Variabel lingkungan:

| Variabel | Default | Keterangan |
|---|---|---|
| `PORT` | `3400` | Port HTTP |
| `HOST` | `127.0.0.1` | Alamat bind |

## Catatan penting

- **Kamera browser hanya aktif di HTTPS** (atau `localhost`). Akses lewat IP
  biasa dengan `http://` tidak akan bisa membuka kamera.
- Data siswa disimpan di `data/absensi.db` dan **tidak** ikut repo.
- Foto wajah tidak pernah dikirim ke server — hanya descriptor 128 angka.

## Teknis

- `server.js` — HTTP server + REST API + SQLite
- `public/index.html`, `style.css`, `app.js` — antarmuka (tanpa build step)
- `public/face-api.js` + `public/models/` — model pengenalan wajah (client-side)

Threshold kecocokan default 0.50 (jarak Euclidean descriptor). Semakin kecil,
semakin ketat.
