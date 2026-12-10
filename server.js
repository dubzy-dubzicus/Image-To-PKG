// Unified Image-To-PKG web server.
// Single backend for both the website frontend and the OpenOrbis generation engine.
// Endpoints:
//   GET  /                 - serve frontend
//   GET  /api/health       - server + toolchain health
//   POST /api/build        - create a build job (multipart: image, title, appId, icon, bg)
//   GET  /api/build/:id    - get build job status
//   GET  /api/download/:id - download completed PKG

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createJob, getJob, detectToolchain, validateImage, validateAppId, validateTitle, GenerationError, JOB_STATUS } = require('./backend.js');

const app = express();

// Multer: store uploads in temp dir, preserving the original file extension so
// the backend can validate the image format from the filename.
const upload = multer({
  storage: multer.diskStorage({
    destination: path.join(os.tmpdir(), 'itp-upload-'),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname) || '';
      cb(null, file.fieldname + '-' + Date.now() + ext);
    },
  }),
});

app.use(express.static('public'));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/api/health', (req, res) => {
  const toolchain = detectToolchain();
  res.json({
    ok: true,
    service: 'image-to-pkg',
    toolchainAvailable: toolchain.available,
    toolchainPath: toolchain.path,
    toolchainReason: toolchain.reason,
    clangAvailable: toolchain.clangAvailable,
    missingBinaries: toolchain.missing,
    activeJobs: [...jobsValues()].filter((j) => j.status !== JOB_STATUS.COMPLETED && j.status !== JOB_STATUS.FAILED).length,
    totalJobs: jobsValues().length,
    timestamp: new Date().toISOString(),
  });
});

function jobsValues() {
  return Array.from(require('./backend.js').jobs.values());
}

// POST /api/build
app.post('/api/build', upload.fields([
  { name: 'image', maxCount: 1 },
  { name: 'icon', maxCount: 1 },
  { name: 'bg', maxCount: 1 },
]), (req, res) => {
  try {
    if (!req.files || !req.files.image) {
      return res.status(400).json({ error: 'No image uploaded.', code: 'NO_IMAGE' });
    }

    const image = req.files.image[0].path;
    const title = req.body.title || 'Image Viewer';
    const appId = req.body.appId || 'IMG000001';
    const icon = req.files.icon ? req.files.icon[0].path : null;
    const bg = req.files.bg ? req.files.bg[0].path : null;
    const outName = req.body.outName || (path.basename(req.files.image[0].originalname, path.extname(req.files.image[0].originalname)) + '.pkg');

    // Validate config early so we return 400 quickly instead of a failed job.
    try {
      validateTitle(title);
      validateAppId(appId);
    } catch (err) {
      return res.status(400).json({ error: err.message, code: err.code, component: err.component });
    }

    const { id } = createJob({ image, title, appId, icon, bg, output: path.join(os.tmpdir(), 'itp-out', sanitizeFilename(outName)) });

    return res.status(202).json({
      jobId: id,
      status: 'queued',
      message: 'Build job created. Poll /api/build/:id for status.',
      checkUrl: `/api/build/${id}`,
      downloadUrl: `/api/download/${id}`,
    });
  } catch (err) {
    console.error('/api/build error:', err);
    if (err instanceof GenerationError) {
      return res.status(400).json({ error: err.message, code: err.code, component: err.component, details: err.details });
    }
    return res.status(500).json({ error: 'Build request failed: ' + err.message });
  }
});

// GET /api/build/:id
app.get('/api/build/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Build job not found.', code: 'JOB_NOT_FOUND' });
  }

  const response = {
    jobId: job.id,
    status: job.status,
    stage: job.stage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    logs: job.logs,
  };

  if (job.status === JOB_STATUS.COMPLETED && job.result) {
    response.completed = true;
    response.result = {
      title: job.result.title,
      appId: job.result.appId,
      contentId: job.result.contentId,
      image: job.result.image,
      pkgPath: job.result.pkgPath,
      size: job.result.validation ? job.result.validation.size : null,
      downloadUrl: `/api/download/${job.id}`,
    };
  }

  if (job.status === JOB_STATUS.FAILED) {
    response.failed = true;
    response.error = job.error;
  }

  return res.json(response);
});

// GET /api/download/:id
app.get('/api/download/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Build job not found.', code: 'JOB_NOT_FOUND' });
  }
  if (job.status !== JOB_STATUS.COMPLETED || !job.pkgPath) {
    return res.status(400).json({ error: 'Build not completed or no package available.', code: 'BUILD_NOT_READY' });
  }
  if (!fs.existsSync(job.pkgPath)) {
    return res.status(410).json({ error: 'Generated package is no longer available.', code: 'PKG_EXPIRED' });
  }

  const safeName = sanitizeFilename(`${job.result.appId || 'app'}.pkg`);
  res.download(job.pkgPath, safeName, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ error: 'Download failed.' });
    }
  });
});

function sanitizeFilename(name) {
  return String(name).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'app.pkg';
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  const tc = detectToolchain();
  console.log(`Image-To-PKG web server running at http://localhost:${PORT}`);
  console.log(`Toolchain available: ${tc.available} ${tc.reason ? '(' + tc.reason + ')' : ''}`);
});

module.exports = app;
