import express from 'express';
import cors from 'cors';
import multer from 'multer';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

import * as tf from '@tensorflow/tfjs';
import * as wasm from '@tensorflow/tfjs-backend-wasm';
import * as canvas from 'canvas';
import * as faceapi from '@vladmandic/face-api/dist/face-api.node-wasm.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---- 1) canvas monkeyPatch BEFORE tf/faceapi runs ----
const { Canvas, Image, ImageData } = canvas;
faceapi.env.monkeyPatch({ Canvas, Image, ImageData });

// ---- 2) WASM backend: local path (NOT CDN) ----
wasm.setWasmPaths(
  path.join(__dirname, 'node_modules', '@tensorflow', 'tfjs-backend-wasm', 'dist') + path.sep
);
await tf.setBackend('wasm');
await tf.ready();

// ---- Express setup ----
const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use('/images', express.static('images'));
app.use('/style.css', express.static('style.css'));
app.use('/script.js', express.static('script.js'));
app.use('/placeholder.svg', express.static('placeholder.svg'));

app.get('/', (req, res) => {
  res.sendFile(path.join(process.cwd(), 'index.html'));
});

const MAX_UPLOAD_SIZE = 10 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 1600;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_SIZE },
});
const parseImageUpload = upload.single('image');
const CACHE_FILE = 'face-cache.json';

let faceCache = []; // [{ filename, hash, descriptor: number[128] }]

function hashBuffer(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

// ---- Load face-api models ----
async function loadModels() {
  const modelPath = path.join(process.cwd(), 'models');
  if (!fs.existsSync(modelPath)) {
    console.error('❌ models/ folder not found.');
    return false;
  }
  await faceapi.nets.tinyFaceDetector.loadFromDisk(modelPath);
  await faceapi.nets.faceLandmark68Net.loadFromDisk(modelPath);
  await faceapi.nets.faceRecognitionNet.loadFromDisk(modelPath);
  console.log('✅ face-api models loaded');
  return true;
}

// ---- Extract face descriptor from image buffer ----
async function getFaceDescriptor(buffer) {
  const img = await canvas.loadImage(buffer);
  const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const cnv = canvas.createCanvas(width, height);
  const ctx = cnv.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);

  const detections = await faceapi
    .detectAllFaces(
      cnv,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 })
    )
    .withFaceLandmarks()
    .withFaceDescriptors();

  if (!detections.length) return null;

  detections.sort((a, b) => b.detection.box.area - a.detection.box.area);
  return Array.from(detections[0].descriptor);
}

// ---- Euclidean distance (face-api standard metric) ----
function euclideanDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

// ---- Convert distance → realistic percentage ----
function distanceToPercent(distance) {
  // face-api: <0.4 = very strong, <0.6 = same person, >0.7 = different person
  if (distance <= 0.3) return 98;
  if (distance <= 0.4) return 92;
  if (distance <= 0.5) return 85;
  if (distance <= 0.6) return 75;
  if (distance <= 0.7) return 55;
  return Math.max(0, Math.round((1 - distance) * 100));
}

// ---- Build cache ----
async function buildCache() {
  const modelsOk = await loadModels();
  if (!modelsOk) return;

  if (fs.existsSync(CACHE_FILE)) {
    try {
      const cached = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
      if (
        cached.length > 0 &&
        cached.every(i => Array.isArray(i.descriptor) && i.descriptor.length === 128)
      ) {
        faceCache = cached;
        console.log(`✅ Loaded ${faceCache.length} cached faces`);
        return;
      }
      console.log('⚠️ Cache invalid, rebuilding...');
    } catch (e) {
      console.log('⚠️ Cache read error, rebuilding...');
    }
  }

  const imageDir = path.join(process.cwd(), 'images');
  if (!fs.existsSync(imageDir)) {
    console.log('⚠️ images/ folder not found.');
    return;
  }

  const files = fs
    .readdirSync(imageDir)
    .filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f));

  console.log(`📸 Found ${files.length} images, extracting faces...`);

  faceCache = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const buffer = fs.readFileSync(path.join(imageDir, file));
    try {
      const descriptor = await getFaceDescriptor(buffer);
      if (descriptor) {
        faceCache.push({
          filename: file,
          hash: hashBuffer(buffer),
          descriptor,
        });
        console.log(`  [${i + 1}/${files.length}] ✅ ${file} (face found)`);
      } else {
        console.log(`  [${i + 1}/${files.length}] ⚠️ ${file} (no face)`);
      }
    } catch (err) {
      console.error(`  [${i + 1}/${files.length}] ❌ ${file}:`, err.message);
    }
  }

  fs.writeFileSync(CACHE_FILE, JSON.stringify(faceCache));
  console.log(`✅ Cache saved: ${faceCache.length} faces`);
}

// ---- Match endpoint ----
app.post('/api/match', (req, res, next) => {
  parseImageUpload(req, res, err => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Image must be 10 MB or smaller' });
    }
    next(err);
  });
}, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded' });

    const uploadedDescriptor = await getFaceDescriptor(req.file.buffer);
    if (!uploadedDescriptor) {
      return res.json({
        uploaded: { faceDetected: false },
        matches: [],
        message: 'No face detected in the uploaded image.',
      });
    }

    const uploadedHash = hashBuffer(req.file.buffer);

    console.log('\n===== MATCH DEBUG =====');
    console.log('Total cached faces:', faceCache.length);
    console.log('Uploaded hash:', uploadedHash);

    const results = faceCache
      .map(img => {
        const isExact = img.hash === uploadedHash;
        const distance = euclideanDistance(uploadedDescriptor, img.descriptor);
        const percent = isExact ? 100 : distanceToPercent(distance);

        return {
          filename: img.filename,
          url: `/images/${img.filename}`,
          percent,
          distance: +distance.toFixed(3),
          isExact,
        };
      })
      // 0.6 threshold: only same-person matches
      .filter(i => i.isExact || i.distance < 0.6)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 20);

    console.log('Matches (distance < 0.6):', results.length);
    console.log(
      'Top 3:',
      results.slice(0, 3).map(r => ({
        f: r.filename,
        percent: r.percent,
        distance: r.distance,
        exact: r.isExact,
      }))
    );
    console.log('========================\n');

    res.json({
      uploaded: { faceDetected: true },
      matches: results,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---- Gallery list ----
app.get('/api/gallery', (req, res) => {
  const imageDir = path.join(process.cwd(), 'images');
  let allFiles = [];
  try {
    allFiles = fs.readdirSync(imageDir)
      .filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f));
  } catch (e) {
    console.error('gallery read error:', e.message);
  }

  const faceMap = new Map(faceCache.map(f => [f.filename, f]));

  res.json(allFiles.map(file => ({
    filename: file,
    url: `/images/${file}`,
    hasFace: faceMap.has(file),
  })));
});

app.listen(PORT, async () => {
  console.log(`🚀 Server running: http://localhost:${PORT}`);
  await buildCache();
});