const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  isValidVersion, bumpAppVersion, bumpGradle, renderVersionJson,
  replaceReadmeApkLinks, releaseApkName, syncWebAssets,
} = require('../scripts/release.js');
const { renderKeystoreProperties } = require('../scripts/make-keystore.js');

test('isValidVersion accepts dotted numeric versions and rejects junk', () => {
  assert.equal(isValidVersion('1.9'), true);
  assert.equal(isValidVersion('2.0.1'), true);
  assert.equal(isValidVersion('1.9-beta'), false);
  assert.equal(isValidVersion('v1.9'), false);
  assert.equal(isValidVersion(''), false);
  assert.equal(isValidVersion(null), false);
});

test('bumpAppVersion rewrites only the APP_VERSION constant', () => {
  const src = "const APP_VERSION = '1.8';\nconst OTHER = '1.8';\n";
  assert.equal(bumpAppVersion(src, '1.9'), "const APP_VERSION = '1.9';\nconst OTHER = '1.8';\n");
  assert.throws(() => bumpAppVersion('no version here', '1.9'), /APP_VERSION/);
});

test('bumpGradle bumps versionName and increments versionCode', () => {
  const gradle = 'versionCode 8\nversionName "1.7"\n';
  assert.equal(bumpGradle(gradle, '1.9'), 'versionCode 9\nversionName "1.9"\n');
  assert.equal(bumpGradle('versionCode 99\nversionName "1.9"\n', '1.10'),
    'versionCode 100\nversionName "1.10"\n');
  assert.throws(() => bumpGradle('android {}', '1.9'), /versionName/);
});

test('renderVersionJson points the APK url at the new tag name', () => {
  const parsed = JSON.parse(renderVersionJson('1.9', 'Better controls'));
  assert.equal(parsed.version, '1.9');
  assert.equal(parsed.notes, 'Better controls');
  assert.equal(parsed.apk, 'https://github.com/ajeet0918/sonora/raw/main/Sonora-v1.9.apk');
  assert.ok(renderVersionJson('1.9', 'x').endsWith('\n'));
});

test('replaceReadmeApkLinks rewrites every Sonora-vX.Y.apk mention', () => {
  const readme = '| **Android** | **[Sonora-v1.7.apk](x/Sonora-v1.7.apk)** |\nOld: Sonora-v1.8.apk\nNo link: v1.8\n';
  const out = replaceReadmeApkLinks(readme, '1.9');
  assert.equal(out.includes('Sonora-v1.7.apk'), false);
  assert.equal(out.includes('Sonora-v1.8.apk'), false);
  assert.equal(out.includes('[Sonora-v1.9.apk](x/Sonora-v1.9.apk)'), true);
  assert.equal(out.includes('Old: Sonora-v1.9.apk'), true);
  assert.equal(out.includes('No link: v1.8'), true);
  assert.equal(replaceReadmeApkLinks('Sonora-v1.8.apk', '1.10'), 'Sonora-v1.10.apk');
});

test('releaseApkName follows the repo root convention', () => {
  assert.equal(releaseApkName('1.9'), 'Sonora-v1.9.apk');
});

test('renderKeystoreProperties writes gradle-readable signing props', () => {
  const txt = renderKeystoreProperties({
    storeFile: '/home/u/.sonora-release/sonora.jks',
    storePassword: 'p@ss:word',
    keyAlias: 'sonora',
    keyPassword: 'p@ss:word',
  });
  assert.equal(txt, [
    'storeFile=/home/u/.sonora-release/sonora.jks',
    'storePassword=p@ss:word',
    'keyAlias=sonora',
    'keyPassword=p@ss:word',
    '',
  ].join('\n'));
});

test('syncWebAssets mirrors file contents and removes extras', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-sync-'));
  try {
    const src = path.join(tmp, 'web');
    const dest = path.join(tmp, 'assets', 'web');
    fs.mkdirSync(src, { recursive: true });
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(src, 'app.js'), 'new');
    fs.writeFileSync(path.join(dest, 'app.js'), 'old');
    fs.writeFileSync(path.join(dest, 'stale.js'), 'stale');
    syncWebAssets(src, dest);
    assert.equal(fs.readFileSync(path.join(dest, 'app.js'), 'utf8'), 'new');
    assert.equal(fs.existsSync(path.join(dest, 'stale.js')), false);
    assert.equal(fs.existsSync(path.join(dest, 'web')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
