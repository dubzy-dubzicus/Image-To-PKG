const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const sharp = require('sharp');
const { build, validateImage, validateAppId, validateTitle, detectToolchain } = require('../backend.js');

let passed = 0;
let failed = 0;

function ok(name, fn) {
  try {
    fn();
    console.log('PASS:', name);
    passed++;
  } catch (e) {
    console.error('FAIL:', name, '->', e.message);
    failed++;
  }
}

function assertThrows(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof Error);
    if (code) assert.strictEqual(err.code, code);
    return true;
  });
}

async function main() {
  // ---------------------------------------------------------------------------
  // Test images (created synchronously-ish via sharp)
  // ---------------------------------------------------------------------------
  const tmp = os.tmpdir();
  const imgPng = path.join(tmp, 'itp-test.png');
  const imgJpg = path.join(tmp, 'itp-test.jpg');
  const imgCorrupt = path.join(tmp, 'itp-corrupt.png');
  const imgBig = path.join(tmp, 'itp-big.png');

  await sharp({ create: { width: 100, height: 50, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toFile(imgPng);
  await sharp({ create: { width: 200, height: 300, channels: 3, background: { r: 0, g: 128, b: 0 } } }).jpeg().toFile(imgJpg);
  fs.writeFileSync(imgCorrupt, Buffer.from('not a real image at all'));
  await sharp({ create: { width: 5000, height: 5000, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toFile(imgBig);

  // ---------------------------------------------------------------------------
  // validateImage tests
  // ---------------------------------------------------------------------------
  ok('validateImage accepts PNG', async () => {
    const r = await validateImage(imgPng);
    assert.strictEqual(r.valid, true);
    assert.strictEqual(r.width, 100);
    assert.strictEqual(r.height, 50);
    assert.strictEqual(r.format, 'png');
  });

  ok('validateImage accepts JPG', async () => {
    const r = await validateImage(imgJpg);
    assert.strictEqual(r.valid, true);
    assert.strictEqual(r.format, 'jpg');
  });

  ok('validateImage rejects unsupported format', async () => {
    const txt = path.join(tmp, 'itp.txt');
    fs.writeFileSync(txt, 'hello');
    await assert.rejects(() => validateImage(txt), (err) => {
      assert.strictEqual(err.code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    fs.unlinkSync(txt);
  });

  ok('validateImage rejects missing file', async () => {
    await assert.rejects(() => validateImage(path.join(tmp, 'does-not-exist.png')), (err) => {
      assert.strictEqual(err.code, 'NOT_FOUND');
      return true;
    });
  });

  ok('validateImage rejects corrupt image', async () => {
    await assert.rejects(() => validateImage(imgCorrupt), (err) => {
      assert.strictEqual(err.code, 'CORRUPT_IMAGE');
      return true;
    });
  });

  ok('validateImage rejects oversized image', async () => {
    await assert.rejects(() => validateImage(imgBig), (err) => {
      assert.strictEqual(err.code, 'DIMENSIONS_TOO_LARGE');
      return true;
    });
  });

  ok('validateImage rejects empty file', async () => {
    const empty = path.join(tmp, 'itp-empty.png');
    fs.writeFileSync(empty, Buffer.alloc(0));
    await assert.rejects(() => validateImage(empty), (err) => {
      assert.strictEqual(err.code, 'EMPTY_FILE');
      return true;
    });
    fs.unlinkSync(empty);
  });

  // ---------------------------------------------------------------------------
  // validateAppId tests
  // ---------------------------------------------------------------------------
  ok('validateAppId accepts valid ID', () => {
    assert.strictEqual(validateAppId('IMG000001'), 'IMG000001');
    assert.strictEqual(validateAppId('A'), 'A');
  });

  ok('validateAppId rejects empty', () => {
    assertThrows(() => validateAppId(''), 'MISSING_APP_ID');
    assertThrows(() => validateAppId(null), 'MISSING_APP_ID');
  });

  ok('validateAppId rejects lowercase', () => {
    assertThrows(() => validateAppId('img000001'), 'INVALID_APP_ID');
  });

  ok('validateAppId rejects too long', () => {
    assertThrows(() => validateAppId('TOOLONGID1234'), 'INVALID_APP_ID');
  });

  ok('validateAppId rejects special chars', () => {
    assertThrows(() => validateAppId('MY-IMG'), 'INVALID_APP_ID');
  });

  // ---------------------------------------------------------------------------
  // validateTitle tests
  // ---------------------------------------------------------------------------
  ok('validateTitle accepts valid title', () => {
    assert.strictEqual(validateTitle('My App'), 'My App');
  });

  ok('validateTitle rejects empty', () => {
    assertThrows(() => validateTitle(''), 'MISSING_TITLE');
  });

  // ---------------------------------------------------------------------------
  // detectToolchain
  // ---------------------------------------------------------------------------
  ok('detectToolchain returns an object', () => {
    const tc = detectToolchain();
    assert.ok(typeof tc.available === 'boolean');
    assert.ok(typeof tc.path === 'string' || tc.path === null);
  });

  // ---------------------------------------------------------------------------
  // Full build (no toolchain expected in this environment)
  // ---------------------------------------------------------------------------
  ok('full build returns structured result without toolchain', async () => {
    const result = await build({ image: imgPng, title: 'Test App', appId: 'TST000001' });
    assert.strictEqual(result.title, 'Test App');
    assert.strictEqual(result.appId, 'TST000001');
    assert.strictEqual(result.image.width, 100);
    assert.strictEqual(result.image.height, 50);
    assert.ok(Array.isArray(result.steps));
    assert.strictEqual(result.toolchainAvailable, false);
    assert.strictEqual(result.ok, false);
  });

  // ---------------------------------------------------------------------------
  // Summary
  // ---------------------------------------------------------------------------
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
