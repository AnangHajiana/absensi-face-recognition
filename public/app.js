/* ===========================================================
   Absensi Siswa — logika aplikasi
   Face recognition berjalan penuh di browser (face-api.js),
   server hanya menyimpan descriptor & mencatat kehadiran.
   =========================================================== */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  threshold: 0.5,
  autoMark: true,
  mirror: true,
  students: [],          // { id, nama, kelas, descriptor: Float32Array, photo }
  modelReady: false,
  liveStream: null,
  enrollStream: null,
  liveLoop: null,
  enrollLoop: null,
  captured: null,        // { descriptor: number[], photo: dataURL }
  lastHit: { id: null, at: 0 },
  cooldownMs: 6000,
};

/* ---------------- util ---------------- */

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
  return body;
}

function toast(msg, isErr = false) {
  let wrap = document.querySelector('.toast-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'toast-wrap';
    document.body.appendChild(wrap);
  }
  const el = document.createElement('div');
  el.className = 'toast' + (isErr ? ' err' : '');
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function setClock() {
  const d = new Date();
  $('#clockTime').textContent = d.toTimeString().slice(0, 8);
  const opts = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
  $('#clockDate').textContent = d.toLocaleDateString('id-ID', opts);
}

/* ---------------- tab ---------------- */

$$('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    $$('.tab').forEach((t) => t.classList.remove('is-active'));
    $$('.view').forEach((v) => v.classList.remove('is-active'));
    tab.classList.add('is-active');
    $(`#view-${tab.dataset.view}`).classList.add('is-active');
    if (tab.dataset.view === 'report') loadReport();
    if (tab.dataset.view === 'settings') { loadSettings(); loadStudents(); }
  });
});

/* ---------------- model ---------------- */

async function loadModels() {
  const url = '/models';
  await Promise.all([
    faceapi.nets.ssdMobilenetv1.loadFromUri(url),
    faceapi.nets.faceLandmark68Net.loadFromUri(url),
    faceapi.nets.faceRecognitionNet.loadFromUri(url),
  ]);
  state.modelReady = true;
  setCamStatus('model siap', 'ok');
}

function setCamStatus(text, cls = '') {
  const el = $('#camStatus');
  el.textContent = text;
  el.className = 'status-pill' + (cls ? ' ' + cls : '');
}

/* ---------------- kamera live ---------------- */

function drawDetections(canvas, video, detections, label) {
  const displaySize = { width: video.clientWidth, height: video.clientHeight };
  faceapi.matchDimensions(canvas, displaySize);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!detections || !detections.length) return;

  const resized = faceapi.resizeResults(detections, displaySize);
  resized.forEach((det) => {
    const box = det.detection.box;
    const isHit = label && label.hit;
    ctx.lineWidth = 2;
    ctx.strokeStyle = isHit ? '#5fd0bd' : '#c8c2b0';
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    if (label) {
      const text = label.text;
      ctx.font = '600 13px "IBM Plex Mono", monospace';
      const pad = 6;
      const w = ctx.measureText(text).width + pad * 2;
      const y = Math.max(0, box.y - 22);
      ctx.fillStyle = isHit ? 'rgba(29, 74, 69, .92)' : 'rgba(35, 32, 28, .82)';
      ctx.fillRect(box.x, y, w, 20);
      ctx.fillStyle = isHit ? '#d9f5ef' : '#efe8d8';
      ctx.fillText(text, box.x + pad, y + 14);
    }
  });
}

async function startLive() {
  if (!state.modelReady) return toast('Model belum siap, tunggu sebentar', true);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 960 }, facingMode: 'user' },
      audio: false,
    });
    state.liveStream = stream;
    const video = $('#video');
    video.srcObject = stream;
    await video.play();
    $('#stagePlaceholder').classList.add('hidden');
    $('#btnStart').disabled = true;
    $('#btnStop').disabled = false;
    setCamStatus('kamera aktif', 'ok');
    state.liveLoop = setInterval(analyzeLive, 700);
    toast('Kamera aktif — arahkan wajah siswa');
  } catch (err) {
    toast('Gagal membuka kamera: ' + err.message, true);
  }
}

function stopLive() {
  if (state.liveLoop) clearInterval(state.liveLoop);
  state.liveLoop = null;
  if (state.liveStream) state.liveStream.getTracks().forEach((t) => t.stop());
  state.liveStream = null;
  $('#video').srcObject = null;
  $('#stagePlaceholder').classList.remove('hidden');
  $('#btnStart').disabled = false;
  $('#btnStop').disabled = true;
  $('#overlay').getContext('2d').clearRect(0, 0, 9999, 9999);
  setCamStatus('kamera mati');
}

function bestMatch(descriptor) {
  if (!state.students.length) return null;
  let best = { dist: Infinity, student: null };
  for (const s of state.students) {
    const d = faceapi.euclideanDistance(descriptor, s.descriptor);
    if (d < best.dist) best = { dist: d, student: s };
  }
  return best.student && best.dist <= state.threshold
    ? { student: best.student, distance: best.dist }
    : null;
}

async function analyzeLive() {
  const video = $('#video');
  if (!video.videoWidth) return;

  const det = await faceapi
    .detectSingleFace(video, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
    .withFaceLandmarks()
    .withFaceDescriptor();

  if (!det) {
    drawDetections($('#overlay'), video, []);
    return;
  }

  const match = bestMatch(det.descriptor);
  const label = match
    ? { text: `${match.student.nama} · ${Math.round((1 - match.distance) * 100)}%`, hit: true }
    : { text: 'Tidak dikenali', hit: false };

  drawDetections($('#overlay'), video, [det], label);

  if (match && state.autoMark) {
    const now = Date.now();
    if (state.lastHit.id === match.student.id && now - state.lastHit.at < state.cooldownMs) return;
    state.lastHit = { id: match.student.id, at: now };
    await recordAttendance(match.student.id, 1 - match.distance);
  }
}

async function recordAttendance(studentId, confidence) {
  try {
    const res = await api('/api/attendance', {
      method: 'POST',
      body: JSON.stringify({
        student_id: studentId,
        confidence: Number(confidence.toFixed(4)),
      }),
    });
    const d = res.data;
    pushFlash(
      res.duplicate
        ? `${d.nama} — sudah absen (${d.time})`
        : `${d.nama} (${d.kelas}) — ${d.status} ${d.time}`,
      res.duplicate ? 'dup' : 'hit',
    );
    if (!res.duplicate) toast(res.message);
    loadSummary();
  } catch (err) {
    pushFlash('Gagal mencatat: ' + err.message, 'dup');
  }
}

function pushFlash(text, cls) {
  const log = $('#flashLog');
  const empty = log.querySelector('.flash-empty');
  if (empty) empty.remove();
  const row = document.createElement('div');
  row.className = 'flash-item ' + (cls || '');
  row.innerHTML = `<span>${text}</span><span class="flash-time">${new Date().toTimeString().slice(0, 8)}</span>`;
  log.prepend(row);
  while (log.children.length > 12) log.lastElementChild.remove();
}

/* ---------------- ringkasan ---------------- */

async function loadSummary() {
  try {
    const { data } = await api('/api/summary');
    $('#statHadir').textContent = data.hadir;
    $('#statTerlambat').textContent = data.terlambat;
    $('#statBelum').textContent = data.belum;
    const pct = data.total_siswa ? Math.round((data.tercatat / data.total_siswa) * 100) : 0;
    $('#progressFill').style.width = pct + '%';
    $('#progressNote').textContent = `${data.tercatat} dari ${data.total_siswa} siswa tercatat (${pct}%)`;

    const list = $('#attList');
    if (!data.recent.length) {
      list.innerHTML = '<li class="att-empty">Belum ada absensi hari ini.</li>';
    } else {
      list.innerHTML = data.recent
        .map(
          (r) => `<li>
            <span class="att-dot ${r.status === 'terlambat' ? 'late' : ''}"></span>
            <span class="att-name">${r.nama}</span>
            <span class="att-meta">${r.kelas} · ${r.time.slice(0, 5)}</span>
          </li>`,
        )
        .join('');
    }
  } catch (err) {
    console.error(err);
  }
}

/* ---------------- laporan ---------------- */

async function loadReport() {
  const from = $('#repFrom').value;
  const to = $('#repTo').value;
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);

  try {
    const r = await api('/api/reports?' + qs.toString());
    $('#repHadir').textContent = r.summary.hadir;
    $('#repTerlambat').textContent = r.summary.terlambat;
    $('#repTotal').textContent = r.summary.total;
    $('#repSiswa').textContent = r.summary.total_siswa;

    $('#tblPerStudent tbody').innerHTML = r.perStudent.length
      ? r.perStudent
          .map(
            (s) => `<tr>
              <td>${s.nis}</td>
              <td>${s.nama}</td>
              <td>${s.kelas || '—'}</td>
              <td class="num">${s.hadir || 0}</td>
              <td class="num">${s.terlambat || 0}</td>
              <td class="num">${s.total_absen || 0}</td>
            </tr>`,
          )
          .join('')
      : '<tr><td colspan="6" style="text-align:center;color:#7d7565">Belum ada siswa terdaftar.</td></tr>';

    $('#tblDaily tbody').innerHTML = r.daily.length
      ? r.daily
          .map(
            (d) => `<tr>
              <td>${d.date}</td>
              <td class="num">${d.hadir || 0}</td>
              <td class="num">${d.terlambat || 0}</td>
              <td class="num">${d.total || 0}</td>
            </tr>`,
          )
          .join('')
      : '<tr><td colspan="4" style="text-align:center;color:#7d7565">Belum ada catatan pada rentang ini.</td></tr>';
  } catch (err) {
    toast('Gagal memuat laporan: ' + err.message, true);
  }
}

/* ---------------- pengaturan ---------------- */

async function loadSettings() {
  try {
    const { data } = await api('/api/settings');
    $('#setSchool').value = data.school_name || '';
    $('#setLate').value = data.late_after || '07:15';
    $('#setThreshold').value = data.threshold || '0.50';
    $('#setThresholdVal').textContent = Number(data.threshold || 0.5).toFixed(2);
    $('#setAutoMark').checked = data.auto_mark === '1';
    state.threshold = Number(data.threshold || 0.5);
    state.autoMark = data.auto_mark === '1';
  } catch (err) {
    toast('Gagal memuat pengaturan: ' + err.message, true);
  }
}

async function loadStudents() {
  try {
    const { data } = await api('/api/students');
    $('#tblStudents tbody').innerHTML = data.length
      ? data
          .map(
            (s) => `<tr>
              <td>${s.photo ? `<img class="thumb" src="${s.photo}" alt="">` : '<div class="thumb-empty">◉</div>'}</td>
              <td>${s.nis}</td>
              <td>${s.nama}</td>
              <td>${s.kelas || '—'}</td>
              <td class="num">${s.total_hadir || 0}</td>
              <td><button class="icon-btn" data-del="${s.id}" data-nama="${s.nama}">hapus</button></td>
            </tr>`,
          )
          .join('')
      : '<tr><td colspan="6" style="text-align:center;color:#7d7565">Belum ada siswa. Klik “daftarkan siswa”.</td></tr>';

    $$('#tblStudents [data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nama = btn.dataset.nama;
        if (!confirm(`Hapus ${nama} beserta riwayat absensinya?`)) return;
        try {
          await api('/api/students/' + btn.dataset.del, { method: 'DELETE' });
          toast(`${nama} dihapus`);
          loadStudents();
          refreshDescriptors();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  } catch (err) {
    toast('Gagal memuat siswa: ' + err.message, true);
  }
}

async function refreshDescriptors() {
  try {
    const { data } = await api('/api/students/descriptors');
    state.students = data.map((s) => ({ ...s, descriptor: new Float32Array(s.descriptor) }));
  } catch (err) {
    console.error('descriptor', err);
  }
}

/* ---------------- enroll ---------------- */

async function openEnroll() {
  $('#modalEnroll').hidden = false;
  if (!state.modelReady) await loadModels();
}

function closeEnroll() {
  $('#modalEnroll').hidden = true;
  if (state.enrollLoop) clearInterval(state.enrollLoop);
  state.enrollLoop = null;
  if (state.enrollStream) state.enrollStream.getTracks().forEach((t) => t.stop());
  state.enrollStream = null;
  $('#enrollVideo').srcObject = null;
  $('#enrollPlaceholder').classList.remove('hidden');
  $('#btnEnrollCam').disabled = false;
  $('#btnCapture').disabled = true;
  state.captured = null;
  $('#capturePreview').className = 'capture-preview';
  $('#capturePreview').innerHTML = '<span>Belum ada wajah diambil</span>';
  $('#btnSaveStudent').disabled = true;
  $('#formEnroll').reset();
}

async function startEnrollCam() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
    state.enrollStream = stream;
    const v = $('#enrollVideo');
    v.srcObject = stream;
    await v.play();
    $('#enrollPlaceholder').classList.add('hidden');
    $('#btnEnrollCam').disabled = true;
    $('#btnCapture').disabled = false;

    state.enrollLoop = setInterval(async () => {
      const det = await faceapi
        .detectSingleFace(v, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
        .withFaceLandmarks();
      if (det) {
        drawDetections($('#enrollOverlay'), v, [det], { text: 'wajah terdeteksi', hit: true });
        $('#captureNote').textContent = 'Wajah terdeteksi — siap diambil.';
      } else {
        drawDetections($('#enrollOverlay'), v, []);
        $('#captureNote').textContent = 'Arahkan wajah ke kamera.';
      }
    }, 600);
  } catch (err) {
    toast('Gagal membuka kamera: ' + err.message, true);
  }
}

async function captureFace() {
  const v = $('#enrollVideo');
  if (!v.videoWidth) return;

  $('#btnCapture').disabled = true;
  const det = await faceapi
    .detectSingleFace(v, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
    .withFaceLandmarks()
    .withFaceDescriptor();

  if (!det) {
    toast('Wajah tidak terdeteksi, coba lagi', true);
    $('#btnCapture').disabled = false;
    return;
  }

  // potong wajah untuk thumbnail
  const box = det.detection.box;
  const pad = box.width * 0.25;
  const sx = Math.max(0, box.x - pad);
  const sy = Math.max(0, box.y - pad);
  const sw = Math.min(v.videoWidth - sx, box.width + pad * 2);
  const sh = Math.min(v.videoHeight - sy, box.height + pad * 2);

  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 160;
  const ctx = c.getContext('2d');
  // kompensasi video dicerminkan (CSS) agar hasil tidak terbalik
  ctx.translate(c.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const photo = c.toDataURL('image/jpeg', 0.82);

  state.captured = { descriptor: Array.from(det.descriptor), photo };

  const prev = $('#capturePreview');
  prev.className = 'capture-preview ok';
  prev.innerHTML = `<img src="${photo}" alt="wajah"><div style="margin-top:6px">Wajah siap disimpan</div>`;
  $('#btnSaveStudent').disabled = false;
  $('#btnCapture').disabled = false;
  toast('Wajah berhasil diambil');
}

/* ---------------- wiring ---------------- */

$('#btnStart').addEventListener('click', startLive);
$('#btnStop').addEventListener('click', stopLive);
$('#btnRefreshLive').addEventListener('click', loadSummary);

$('#btnMirror').addEventListener('click', () => {
  state.mirror = !state.mirror;
  $('#stage').classList.toggle('mirror-off', !state.mirror);
  $('#btnMirror').textContent = 'Cermin: ' + (state.mirror ? 'aktif' : 'mati');
});

$('#btnApplyReport').addEventListener('click', loadReport);
$('#btnExport').addEventListener('click', () => {
  const qs = new URLSearchParams();
  if ($('#repFrom').value) qs.set('from', $('#repFrom').value);
  if ($('#repTo').value) qs.set('to', $('#repTo').value);
  window.location.href = '/api/reports/export?' + qs.toString();
});

$('#setThreshold').addEventListener('input', (e) => {
  $('#setThresholdVal').textContent = Number(e.target.value).toFixed(2);
});

$('#formSettings').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        school_name: $('#setSchool').value,
        late_after: $('#setLate').value,
        threshold: $('#setThreshold').value,
        auto_mark: $('#setAutoMark').checked ? '1' : '0',
      }),
    });
    state.threshold = Number($('#setThreshold').value);
    state.autoMark = $('#setAutoMark').checked;
    toast('Pengaturan disimpan');
  } catch (err) {
    toast(err.message, true);
  }
});

$('#btnOpenEnroll').addEventListener('click', openEnroll);
$$('[data-close]').forEach((el) => el.addEventListener('click', closeEnroll));
$('#btnEnrollCam').addEventListener('click', startEnrollCam);
$('#btnCapture').addEventListener('click', captureFace);

$('#formEnroll').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.captured) return toast('Ambil wajah terlebih dahulu', true);
  try {
    await api('/api/students', {
      method: 'POST',
      body: JSON.stringify({
        nis: $('#enNis').value.trim(),
        nama: $('#enNama').value.trim(),
        kelas: $('#enKelas').value.trim(),
        descriptor: state.captured.descriptor,
        photo: state.captured.photo,
      }),
    });
    toast('Siswa terdaftar');
    closeEnroll();
    loadStudents();
    refreshDescriptors();
  } catch (err) {
    toast(err.message, true);
  }
});

/* ---------------- start ---------------- */

(async function init() {
  setClock();
  setInterval(setClock, 1000);

  const today = new Date().toISOString().slice(0, 10);
  $('#repFrom').value = today;
  $('#repTo').value = today;

  await loadSettings();
  await refreshDescriptors();
  await loadSummary();
  await loadStudents();

  try {
    await loadModels();
  } catch (err) {
    setCamStatus('model gagal dimuat', 'warn');
    toast('Model pengenalan wajah gagal dimuat: ' + err.message, true);
  }
})();
