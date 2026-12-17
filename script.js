const fileInput = document.getElementById('fileInput');
const dropZone = document.getElementById('dropZone');
const previewWrap = document.getElementById('previewWrap');
const preview = document.getElementById('preview');
const searchBtn = document.getElementById('searchBtn');
const clearBtn = document.getElementById('clearBtn');
const statusBar = document.getElementById('statusBar');
const galleryGrid = document.getElementById('galleryGrid');
const galleryCount = document.getElementById('galleryCount');
const tabAll = document.getElementById('tabAll');
const tabMatched = document.getElementById('tabMatched');
const matchCount = document.getElementById('matchCount');
const hint = document.getElementById('hint');
const openUpload = document.getElementById('openUpload');

let selectedFile = null;
let allImages = [];     // [{ filename, url, hasFace }]
let matches = [];       // [{ filename, url, percent, distance, isExact }]
let activeTab = 'all';

// ---------- Init ----------
async function init() {
  showSkeletons(12);
  try {
    const res = await fetch('/api/gallery');
    allImages = await res.json();
    galleryCount.textContent = `${allImages.length} images`;
    render();
  } catch (err) {
    galleryGrid.innerHTML = `<div class="empty">Gallery load error: ${err.message}</div>`;
  }
}

function showSkeletons(n) {
  galleryGrid.innerHTML = Array.from({ length: n })
    .map(() => '<div class="skeleton"></div>')
    .join('');
}

// ---------- Upload interactions ----------
openUpload.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('click', () => fileInput.click());

dropZone.addEventListener('dragover', e => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});
dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('dragover');
});
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', e => {
  if (e.target.files[0]) handleFile(e.target.files[0]);
});

function handleFile(file) {
  if (!file.type.startsWith('image/')) return alert('Please select an image');

  selectedFile = file;
  const reader = new FileReader();
  reader.onload = e => {
    preview.src = e.target.result;
    previewWrap.hidden = false;
    dropZone.style.display = 'none';
    searchBtn.disabled = false;
    searchBtn.textContent = '🔍 Find this face';
    searchBtn.classList.remove('busy');
  };
  reader.readAsDataURL(file);

  clearMatchState();
}

clearBtn.addEventListener('click', resetUpload);

function resetUpload() {
  selectedFile = null;
  fileInput.value = '';
  preview.src = '/placeholder.svg';       
  previewWrap.hidden = true;
  dropZone.style.display = '';
  searchBtn.disabled = true;
  clearMatchState();
}

function clearMatchState() {
  matches = [];
  matchCount.textContent = '0';
  tabMatched.disabled = true;
  statusBar.hidden = true;
  hint.textContent = 'Upload a photo to filter the gallery by face.';
  switchTab('all');
}

// ---------- Search ----------
searchBtn.addEventListener('click', async () => {
  if (!selectedFile) return;

  searchBtn.disabled = true;
  searchBtn.classList.add('busy');
  searchBtn.textContent = '⏳ Analyzing face...';
  statusBar.hidden = true;

  const fd = new FormData();
  fd.append('image', selectedFile);

  try {
    const res = await fetch('/api/match', { method: 'POST', body: fd });
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    if (!data.uploaded.faceDetected) {
      statusBar.hidden = false;
      statusBar.className = 'status-bar warn';
      statusBar.innerHTML = '⚠️ <b>No face detected</b> — upload a clear, front-facing photo.';
      clearMatchState();
      return;
    }

    matches = data.matches;
    matchCount.textContent = matches.length;
    tabMatched.disabled = matches.length === 0;

    statusBar.hidden = false;
    statusBar.className = 'status-bar ok';
    statusBar.innerHTML = matches.length
      ? `✅ <b>Face detected</b> — found <b>${matches.length}</b> matching image${matches.length > 1 ? 's' : ''} in your gallery.`
      : `✅ <b>Face detected</b> — no image in the gallery matches this face (distance ≥ 0.6).`;

    hint.textContent = matches.length
      ? 'Switch tabs to see all images or only matched ones.'
      : 'No matches found for this face.';

    switchTab(matches.length ? 'matched' : 'all');
  } catch (err) {
    statusBar.hidden = false;
    statusBar.className = 'status-bar warn';
    statusBar.innerHTML = `❌ <b>Error:</b> ${err.message}`;
  } finally {
    searchBtn.disabled = false;
    searchBtn.classList.remove('busy');
    searchBtn.textContent = '🔍 Find this face';
  }
});

// ---------- Tabs ----------
tabAll.addEventListener('click', () => switchTab('all'));
tabMatched.addEventListener('click', () => {
  if (tabMatched.disabled) return;
  switchTab('matched');
});

function switchTab(tab) {
  activeTab = tab;
  tabAll.classList.toggle('active', tab === 'all');
  tabMatched.classList.toggle('active', tab === 'matched');
  render();
}

// ---------- Render ----------
function render() {
  if (activeTab === 'matched') {
    renderMatched();
  } else {
    renderAll();
  }
}

function renderAll() {
  if (!allImages.length) {
    galleryGrid.innerHTML = '<div class="empty">No images in gallery.</div>';
    return;
  }
  galleryGrid.innerHTML = allImages
    .map(img => card({
      url: img.url,
      filename: img.filename,
      badge: img.hasFace ? '' : '<span class="badge low">no face</span>',
    }))
    .join('');
}

function renderMatched() {
  if (!matches.length) {
    galleryGrid.innerHTML = '<div class="empty">No matching images found.</div>';
    return;
  }
  galleryGrid.innerHTML = matches
    .map(m => {
      const cls = badgeClass(m.percent, m.isExact);
      const label = m.isExact ? '✅ 100% exact' : `${m.percent}% match`;
      return card({
        url: m.url,
        filename: m.filename,
        matched: true,
        badge: `<span class="badge ${cls}">${label}</span>`,
        captionExtra: `<span class="dist">dist ${m.distance}</span>`,
      });
    })
    .join('');
}

function badgeClass(percent, isExact) {
  if (isExact || percent >= 85) return 'exact';
  if (percent >= 70) return 'high';
  if (percent >= 50) return 'mid';
  return 'low';
}

function card({ url, filename, badge = '', matched = false, captionExtra = '' }) {
  return `
    <div class="card ${matched ? 'matched' : ''}">
      ${badge}
      <img src="${url}" alt="${escapeHtml(filename)}" loading="lazy" />
      <div class="caption">
        <span class="name">${escapeHtml(filename)}</span>
        ${captionExtra}
      </div>
    </div>`;
}

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// ---------- Run ----------
init();