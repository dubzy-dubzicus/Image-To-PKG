// Shared PS4 image-to-PKG generation backend.
// Used by both the CLI and the website. Single source of truth for generation.
// Implements an isolated, async build-job system so the website can run
// server-side compilation without blocking HTTP requests.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, execFileSync, spawn } = require('child_process');
const sharp = require('sharp');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const SUPPORTED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg']);
const MAX_IMAGE_DIMENSION = 4096;
const APP_SOURCE_DIR = path.join(__dirname, 'app');
const DEFAULT_TITLE = 'Image Viewer';
const DEFAULT_TITLE_ID = 'IMG000001';
const DEFAULT_CONTENT_ID = 'IV0000-IMG000001_00-IMAGEVIEW000001';

const JOB_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CONCURRENT_JOBS = 4;

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------
class GenerationError extends Error {
  constructor(message, { component, code = null, recoverable = false, details = null } = {}) {
    super(message);
    this.name = 'GenerationError';
    this.component = component || 'backend';
    this.code = code;
    this.recoverable = recoverable;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Build job statuses
// ---------------------------------------------------------------------------
const JOB_STATUS = {
  QUEUED: 'queued',
  VALIDATING: 'validating',
  PREPARING_IMAGE: 'preparing_image',
  GENERATING_APP: 'generating_app',
  COMPILING: 'compiling',
  PREPARING_PACKAGE: 'preparing_package',
  VALIDATING_PACKAGE: 'validating_package',
  COMPLETED: 'completed',
  FAILED: 'failed',
};

// Stage display order (human-readable)
const STAGE_LABELS = {
  [JOB_STATUS.QUEUED]: 'Queued',
  [JOB_STATUS.VALIDATING]: 'Validating inputs',
  [JOB_STATUS.PREPARING_IMAGE]: 'Preparing image',
  [JOB_STATUS.GENERATING_APP]: 'Generating application',
  [JOB_STATUS.COMPILING]: 'Compiling with OpenOrbis',
  [JOB_STATUS.PREPARING_PACKAGE]: 'Preparing package',
  [JOB_STATUS.VALIDATING_PACKAGE]: 'Validating package',
  [JOB_STATUS.COMPLETED]: 'Completed',
  [JOB_STATUS.FAILED]: 'Failed',
};

// ---------------------------------------------------------------------------
// Environment / toolchain detection
// ---------------------------------------------------------------------------
function detectToolchain() {
  const toolchainPath = process.env.OO_PS4_TOOLCHAIN;
  if (!toolchainPath || !fs.existsSync(toolchainPath)) {
    return { available: false, path: null, reason: 'OO_PS4_TOOLCHAIN environment variable not set or path does not exist' };
  }

  const binDir = path.join(toolchainPath, 'bin');
  const tools = ['PkgTool.Core', 'create-gp4', 'create-fself'];
  let missing = [];
  for (const t of tools) {
    const p = path.join(binDir, t);
    if (!fs.existsSync(p)) missing.push(t);
  }

  let clangAvailable = false;
  try {
    execSync('clang --version', { stdio: 'pipe' });
    clangAvailable = true;
  } catch (e) {
    clangAvailable = false;
  }

  return {
    available: missing.length === 0 && clangAvailable,
    path: toolchainPath,
    binDir,
    missing,
    clangAvailable,
    reason: missing.length > 0 ? `Missing toolchain binaries: ${missing.join(', ')}` : clangAvailable ? null : 'clang not available',
  };
}

function getCompilerDir(toolchainPath) {
  const plat = process.platform;
  let cdir;
  if (plat === 'win32') cdir = 'windows';
  else if (plat === 'darwin') cdir = 'macos';
  else cdir = 'linux';
  return path.join(toolchainPath, 'bin', cdir);
}

// ---------------------------------------------------------------------------
// Image validation
// ---------------------------------------------------------------------------
async function validateImage(imagePath) {
  const ext = path.extname(imagePath).toLowerCase();
  if (!SUPPORTED_IMAGE_EXTENSIONS.has(ext)) {
    throw new GenerationError(
      `Unsupported image format "${ext}". Supported formats: ${[...SUPPORTED_IMAGE_EXTENSIONS].join(', ')}`,
      { component: 'image', code: 'UNSUPPORTED_FORMAT', recoverable: false, details: { extension: ext } }
    );
  }

  if (!fs.existsSync(imagePath)) {
    throw new GenerationError(`Image file not found: ${imagePath}`, { component: 'image', code: 'NOT_FOUND', recoverable: false });
  }

  let stat;
  try { stat = fs.statSync(imagePath); } catch (e) {
    throw new GenerationError(`Cannot read image file: ${e.message}`, { component: 'image', code: 'READ_ERROR', recoverable: false });
  }
  if (!stat.isFile()) {
    throw new GenerationError(`Image path is not a regular file: ${imagePath}`, { component: 'image', code: 'NOT_FILE', recoverable: false });
  }
  if (stat.size === 0) {
    throw new GenerationError(`Image file is empty: ${imagePath}`, { component: 'image', code: 'EMPTY_FILE', recoverable: false });
  }

  let width, height, format;
  try {
    const m = await sharp(imagePath).metadata();
    width = m.width;
    height = m.height;
    format = m.format;
  } catch (e) {
    throw new GenerationError(`Invalid or corrupted image file: ${e.message}`, { component: 'image', code: 'CORRUPT_IMAGE', recoverable: false, details: { original: e.message } });
  }

  try {
    await sharp(imagePath).extract({ left: 0, top: 0, width: 1, height: 1 }).toBuffer();
  } catch (e) {
    throw new GenerationError(`Image file appears corrupted or unreadable: ${e.message}`, { component: 'image', code: 'CORRUPT_IMAGE', recoverable: false, details: { original: e.message } });
  }

  if (width && (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION)) {
    throw new GenerationError(
      `Image dimensions too large: ${width}x${height}. Maximum is ${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION}.`,
      { component: 'image', code: 'DIMENSIONS_TOO_LARGE', recoverable: false, details: { width, height } }
    );
  }

  if (!width || !height) {
    throw new GenerationError(`Could not determine image dimensions: ${imagePath}`, { component: 'image', code: 'UNKNOWN_DIMENSIONS', recoverable: false });
  }

  return {
    valid: true,
    path: imagePath,
    width,
    height,
    format: format || ext.replace('.', ''),
    size: stat.size,
  };
}

// ---------------------------------------------------------------------------
// Application identifier / title validation
// ---------------------------------------------------------------------------
function validateAppId(appId) {
  if (!appId) {
    throw new GenerationError('Application identifier is required', { component: 'config', code: 'MISSING_APP_ID', recoverable: false });
  }
  if (!/^[A-Z0-9]{1,12}$/.test(appId)) {
    throw new GenerationError(
      `Invalid application identifier "${appId}". Must be 1-12 uppercase alphanumeric characters (e.g. MYIMAGE00001).`,
      { component: 'config', code: 'INVALID_APP_ID', recoverable: false }
    );
  }
  return appId;
}

function validateTitle(title) {
  if (!title || title.trim().length === 0) {
    throw new GenerationError('Application title is required', { component: 'config', code: 'MISSING_TITLE', recoverable: false });
  }
  if (title.length > 128) {
    throw new GenerationError('Application title is too long (max 128 characters)', { component: 'config', code: 'TITLE_TOO_LONG', recoverable: false });
  }
  return title.trim();
}

// ---------------------------------------------------------------------------
// Application generation (writes C++ source, assets, sce_sys)
// ---------------------------------------------------------------------------
function generateApp({ workDir, title, appId, imagePath, iconPath, bgPath }) {
  const contentId = `IV0000-${appId}_00-${appId}VIEWER000000`;

  const appDir = path.join(workDir, 'app_build');
  fs.mkdirSync(appDir, { recursive: true });

  // Copy viewer source + stb_image
  const srcDir = path.join(appDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.copyFileSync(path.join(APP_SOURCE_DIR, 'src', 'main.cpp'), path.join(srcDir, 'main.cpp'));
  fs.copyFileSync(path.join(APP_SOURCE_DIR, 'stb_image.h'), path.join(srcDir, 'stb_image.h'));

  // Assets
  const assetsDir = path.join(appDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const assetDest = path.join(assetsDir, 'image.png');
  sharp(imagePath)
    .png()
    .toFile(assetDest)
    .catch(() => {
      fs.copyFileSync(imagePath, assetDest);
    });

  // sce_sys
  const sysDir = path.join(appDir, 'sce_sys');
  fs.mkdirSync(sysDir, { recursive: true });

  const iconDest = path.join(sysDir, 'icon0.png');
  if (iconPath && fs.existsSync(iconPath)) {
    sharp(iconPath).resize(256, 256).png().toFile(iconDest);
  } else {
    sharp({ create: { width: 256, height: 256, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(iconDest);
  }

  const picDest = path.join(sysDir, 'pic0.png');
  if (bgPath && fs.existsSync(bgPath)) {
    sharp(bgPath).resize(1920, 1080).png().toFile(picDest);
  } else {
    sharp({ create: { width: 1920, height: 1080, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toFile(picDest);
  }

  // Makefile
  const makefileSrc = path.join(APP_SOURCE_DIR, 'Makefile');
  let makefile = fs.readFileSync(makefileSrc, 'utf8');
  makefile = makefile.replace(/TITLE\s*:=.+/m, `TITLE       := ${title}`);
  makefile = makefile.replace(/VERSION\s*:=.+/m, `VERSION     := 1.00`);
  makefile = makefile.replace(/TITLE_ID\s*:=.+/m, `TITLE_ID    := ${appId}`);
  makefile = makefile.replace(/CONTENT_ID\s*:=.+/m, `CONTENT_ID  := ${contentId}`);
  fs.writeFileSync(path.join(appDir, 'Makefile'), makefile);

  return { appDir, contentId, assetDest };
}

// ---------------------------------------------------------------------------
// Compilation (spawns make non-blocking, captures output)
// ---------------------------------------------------------------------------
function compileApp({ appDir, toolchain, onOutput }) {
  const { available, path: tcPath, reason } = toolchain;
  if (!available) {
    throw new GenerationError(
      `OpenOrbis PS4 toolchain not available: ${reason}`,
      { component: 'environment', code: 'TOOLCHAIN_MISSING', recoverable: false, details: { reason } }
    );
  }

  const cdir = getCompilerDir(tcPath);
  // Check make availability
  try {
    execSync('make --version', { stdio: 'pipe' });
  } catch (e) {
    throw new GenerationError('GNU make is not installed or not on PATH', { component: 'environment', code: 'MAKE_MISSING', recoverable: false });
  }

  const env = { ...process.env, OO_PS4_TOOLCHAIN: tcPath };

  return new Promise((resolve, reject) => {
    let output = '';

    const run = () => {
      const clean = spawn('make', ['clean'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
      clean.stdout.on('data', (d) => { output += d.toString(); if (onOutput) onOutput(d.toString()); });
      clean.stderr.on('data', (d) => { output += d.toString(); if (onOutput) onOutput(d.toString()); });
      clean.on('close', () => {
        const build = spawn('make', [], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        build.stdout.on('data', (d) => { output += d.toString(); if (onOutput) onOutput(d.toString()); });
        build.stderr.on('data', (d) => { output += d.toString(); if (onOutput) onOutput(d.toString()); });
        build.on('close', (code) => {
          if (code !== 0) {
            reject(new GenerationError(
              `Application compilation failed (exit ${code}): ${output || 'unknown error'}`,
              { component: 'compiler', code: 'COMPILE_FAILED', recoverable: false, details: { output } }
            ));
            return;
          }
          const ebootPath = path.join(appDir, 'eboot.bin');
          if (!fs.existsSync(ebootPath)) {
            reject(new GenerationError('Compilation did not produce eboot.bin', { component: 'compiler', code: 'NO_EBOOT', recoverable: false }));
            return;
          }
          resolve({ ebootPath, output });
        });
      });
    };
    run();
  });
}

// ---------------------------------------------------------------------------
// Package building via PkgTool / create-gp4
// ---------------------------------------------------------------------------
function buildPackage({ appDir, toolchain, contentId, outputPath, onOutput }) {
  const tcPath = toolchain.path;
  const available = toolchain.available;
  const reason = toolchain.reason;
  if (!available) {
    throw new GenerationError(
      `OpenOrbis PS4 toolchain not available: ${reason}`,
      { component: 'environment', code: 'TOOLCHAIN_MISSING', recoverable: false }
    );
  }

  const cdir = getCompilerDir(tcPath);
  const pkgtool = path.join(cdir, 'PkgTool.Core');
  const createGP4 = path.join(cdir, 'create-gp4');

  const files = [];
  const eboot = path.join(appDir, 'eboot.bin');
  files.push(eboot);
  const sysDir = path.join(appDir, 'sce_sys');
  fs.readdirSync(sysDir).forEach((f) => files.push(path.join(sysDir, f)));
  const assetsDir = path.join(appDir, 'assets');
  fs.readdirSync(assetsDir).forEach((f) => files.push(path.join(assetsDir, f)));
  const modDir = path.join(appDir, 'sce_module');
  if (fs.existsSync(modDir)) fs.readdirSync(modDir).forEach((f) => files.push(path.join(modDir, f)));

  const gp4Path = path.join(appDir, 'pkg.gp4');

  try {
    execFileSync(createGP4, ['-out', gp4Path, '--content-id=' + contentId, '--files=' + files.join(',')], { cwd: appDir, stdio: 'pipe' });
    if (onOutput) onOutput(`Generated GP4: ${gp4Path}\n`);
  } catch (e) {
    throw new GenerationError(`Failed to generate GP4 file: ${e.message}`, { component: 'packager', code: 'GP4_FAILED', recoverable: false });
  }

  try {
    execFileSync(pkgtool, ['pkg_build', gp4Path, path.dirname(outputPath)], { cwd: appDir, stdio: 'pipe' });
    if (onOutput) onOutput(`Built PKG via PkgTool.Core\n`);
  } catch (e) {
    throw new GenerationError(`Package build failed: ${e.message}`, { component: 'packager', code: 'PKG_BUILD_FAILED', recoverable: false });
  }

  let pkgPath = outputPath;
  if (!fs.existsSync(pkgPath)) {
    const pkgs = fs.readdirSync(appDir).filter((f) => f.endsWith('.pkg'));
    if (pkgs.length > 0) pkgPath = path.join(appDir, pkgs[0]);
  }

  if (!fs.existsSync(pkgPath)) {
    throw new GenerationError('Package build did not produce a .pkg output file', { component: 'packager', code: 'NO_PKG_OUTPUT', recoverable: false });
  }

  return { pkgPath };
}

// ---------------------------------------------------------------------------
// Validation of produced package
// ---------------------------------------------------------------------------
function validatePackage(pkgPath) {
  if (!fs.existsSync(pkgPath)) {
    throw new GenerationError(`Package file not found: ${pkgPath}`, { component: 'validation', code: 'PKG_NOT_FOUND', recoverable: false });
  }
  const size = fs.statSync(pkgPath).size;
  if (size === 0) {
    throw new GenerationError('Package file is empty', { component: 'validation', code: 'PKG_EMPTY', recoverable: false });
  }
  const buf = Buffer.alloc(16);
  const fd = fs.openSync(pkgPath, 'r');
  fs.readSync(fd, buf, 0, 4, 0);
  fs.closeSync(fd);
  const magic = buf.readUInt32BE(0);
  if (magic !== 0x7f504b47) {
    throw new GenerationError(`Package does not have a valid PKG magic number (0x7f504b47)`, { component: 'validation', code: 'INVALID_PKG_MAGIC', recoverable: false });
  }
  return { valid: true, size, magic: magic.toString(16) };
}

// ---------------------------------------------------------------------------
// Build job manager
// ---------------------------------------------------------------------------
class BuildJob {
  constructor(id, { image, title, appId, icon, bg, output }) {
    this.id = id;
    this.input = { image, title, appId, icon, bg, output };
    this.status = JOB_STATUS.QUEUED;
    this.stage = JOB_STATUS.QUEUED;
    this.createdAt = Date.now();
    this.updatedAt = Date.now();
    this.result = null;
    this.error = null;
    this.logs = [];
    this.pkgPath = null;
    this.cancelled = false;
    this._promise = null;
  }

  setStage(stage, message) {
    this.stage = stage;
    this.status = stage;
    this.updatedAt = Date.now();
    const label = STAGE_LABELS[stage] || stage;
    const entry = `[${new Date().toISOString()}] ${label}${message ? ': ' + message : ''}`;
    this.logs.push(entry);
    return this;
  }

  async run() {
    if (this._promise) return this._promise;
    this._promise = (async () => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `itp-job-${this.id}-`));
      this.setStage(JOB_STATUS.VALIDATING, 'validating inputs');

      try {
        // 1. Validate image
        const imageInfo = await validateImage(this.input.image);
        this.setStage(JOB_STATUS.PREPARING_IMAGE, `valid image: ${imageInfo.format} ${imageInfo.width}x${imageInfo.height}`);

        // 2. Validate config
        const t = validateTitle(this.input.title);
        const id = validateAppId(this.input.appId);
        this.setStage(JOB_STATUS.GENERATING_APP, `title="${t}", id="${id}"`);

        // 3. Detect toolchain
        const toolchain = detectToolchain();
        if (!toolchain.available) {
          this.setStage(JOB_STATUS.FAILED, `toolchain unavailable: ${toolchain.reason}`);
          this.error = { component: 'environment', code: 'TOOLCHAIN_MISSING', message: toolchain.reason, recoverable: false };
          this.status = JOB_STATUS.FAILED;
          this.updatedAt = Date.now();
          return { ok: false, toolchainAvailable: false, toolchainReason: toolchain.reason, workDir, logs: this.logs, error: this.error };
        }
        this.setStage(JOB_STATUS.GENERATING_APP, `toolchain: ${toolchain.path}`);

        // 4. Generate application
        const app = generateApp({ workDir, title: t, appId: id, imagePath: this.input.image, iconPath: this.input.icon, bgPath: this.input.bg });
        this.setStage(JOB_STATUS.COMPILING, 'compiling application');

        // 5. Compile
        let outputCapture = '';
        const compiled = await compileApp({
          appDir: app.appDir,
          toolchain,
          onOutput: (chunk) => { outputCapture += chunk; },
        });
        this.setStage(JOB_STATUS.PREPARING_PACKAGE, 'compiled eboot.bin');

        // 6. Build package
        const outPath = this.input.output || path.join(workDir, `${id}.pkg`);
        const pkg = buildPackage({
          appDir: app.appDir,
          toolchain,
          contentId: app.contentId,
          outputPath: outPath,
          onOutput: (chunk) => { outputCapture += chunk; },
        });
        this.setStage(JOB_STATUS.VALIDATING_PACKAGE, `package: ${path.basename(pkg.pkgPath)}`);

        // 7. Validate package
        const validation = validatePackage(pkg.pkgPath);
        this.pkgPath = pkg.pkgPath;

        this.result = {
          ok: true,
          title: t,
          appId: id,
          contentId: app.contentId,
          image: imageInfo,
          pkgPath: pkg.pkgPath,
          outputPath: outPath,
          workDir,
          toolchainAvailable: true,
          validation,
          steps: this.logs,
          buildOutput: outputCapture,
        };
        this.status = JOB_STATUS.COMPLETED;
        this.setStage(JOB_STATUS.COMPLETED, `size=${validation.size} bytes`);
        return this.result;
      } catch (err) {
        const genErr = err instanceof GenerationError ? err : new GenerationError(`Unexpected build failure: ${err.message}`, { component: 'backend', code: 'INTERNAL_ERROR', recoverable: false, details: { original: err.message } });
        this.error = {
          component: genErr.component,
          code: genErr.code,
          message: genErr.message,
          recoverable: genErr.recoverable,
          details: genErr.details,
        };
        this.status = JOB_STATUS.FAILED;
        this.setStage(JOB_STATUS.FAILED, genErr.message);
        throw genErr;
      } finally {
        this.updatedAt = Date.now();
      }
    })();
    return this._promise;
  }
}

// Job registry
const jobs = new Map();
let runningCount = 0;

function createJobId() {
  return 'job_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
}

function createJob({ image, title, appId, icon, bg, output }) {
  const id = createJobId();
  const job = new BuildJob(id, { image, title, appId, icon, bg, output });
  jobs.set(id, job);
  scheduleJob(job);
  return { id, job };
}

function getJob(id) {
  return jobs.get(id);
}

function scheduleJob(job) {
  const runQueued = async () => {
    while (runningCount >= MAX_CONCURRENT_JOBS) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (job.cancelled) return;
    runningCount++;
    try {
      await job.run();
    } catch (e) {
      // job.run() already recorded the error on the job; swallow here so a
      // failed build never crashes the server process.
    } finally {
      runningCount--;
    }
  };
  runQueued().catch(() => {}); // never let the fire-and-forget reject the process
}

function cleanupJobs() {
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    if (now - job.createdAt > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }
}

// Periodic cleanup
setInterval(cleanupJobs, 5 * 60 * 1000);

module.exports = {
  BuildJob,
  createJob,
  getJob,
  jobs,
  detectToolchain,
  validateImage,
  validateAppId,
  validateTitle,
  GenerationError,
  JOB_STATUS,
  STAGE_LABELS,
};
