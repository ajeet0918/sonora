#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const ASSETS_WEB_DIR = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'web');
const GRADLE_PATH = path.join(ROOT, 'android', 'app', 'build.gradle');
const README_PATH = path.join(ROOT, 'README.md');
const VERSION_JSON_PATH = path.join(ROOT, 'version.json');
const APP_JS_PATH = path.join(WEB_DIR, 'app.js');
const KEYSTORE_PROPS_PATH = path.join(ROOT, 'android', 'keystore.properties');
const APK_RE = /Sonora-v\d+(?:\.\d+)+\.apk/g;

function isValidVersion(v) {
  return typeof v === 'string' && /^\d+(?:\.\d+)+$/.test(v);
}
function releaseApkName(version) {
  return `Sonora-v${version}.apk`;
}
function bumpAppVersion(src, version) {
  const re = /(const APP_VERSION = ')[^']*(';)/;
  if (!re.test(src)) throw new Error('APP_VERSION constant not found in web/app.js');
  return src.replace(re, `$1${version}$2`);
}
function bumpGradle(src, version) {
  const nameRe = /(versionName\s+")[^"]*(")/;
  const codeRe = /(versionCode\s+)(\d+)/;
  if (!nameRe.test(src) || !codeRe.test(src)) {
    throw new Error('versionName/versionCode not found in android/app/build.gradle');
  }
  return src
    .replace(nameRe, `$1${version}$2`)
    .replace(codeRe, (_, pre, n) => pre + (Number(n) + 1));
}
function renderVersionJson(version, notes) {
  return JSON.stringify({
    version,
    apk: `https://github.com/ajeet0918/sonora/raw/main/${releaseApkName(version)}`,
    notes: String(notes || ''),
  }, null, 2) + '\n';
}
function replaceReadmeApkLinks(readme, version) {
  return readme.replace(APK_RE, releaseApkName(version));
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with ${res.status}`);
}
function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function syncWebAssets(webDir = WEB_DIR, assetsDir = ASSETS_WEB_DIR) {
  fs.mkdirSync(assetsDir, { recursive: true });
  run('cp', ['-a', `${webDir}${path.sep}.`, assetsDir]);
  for (const entry of fs.readdirSync(assetsDir)) {
    if (!fs.existsSync(path.join(webDir, entry))) {
      fs.rmSync(path.join(assetsDir, entry), { recursive: true, force: true });
    }
  }
  run('diff', ['-rq', webDir, assetsDir]);
}

function androidEnv() {
  const env = { ...process.env };
  if (!env.ANDROID_HOME) {
    const guesses = [
      path.join(process.env.HOME || '', 'android-sdk'),
      path.join(process.env.HOME || '', 'Android', 'Sdk'),
    ];
    const hit = guesses.find(p => p && fs.existsSync(p));
    if (hit) env.ANDROID_HOME = hit;
  }
  return env;
}

function verifyApk(apkPath, env) {
  if (!env.ANDROID_HOME) return;
  const btDir = path.join(env.ANDROID_HOME, 'build-tools');
  if (!fs.existsSync(btDir)) return;
  const versions = fs.readdirSync(btDir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const apksigner = versions.reverse().map(v => path.join(btDir, v, 'apksigner')).find(p => fs.existsSync(p));
  if (!apksigner) return;
  run(apksigner, ['verify', '--verbose', '--print-certs', apkPath], { env });
}

function main() {
  const args = process.argv.slice(2);
  let version = null, notes = null, build = true, tests = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--notes') {
      notes = args[++i];
      if (notes === undefined) fail('--notes requires text');
    } else if (a === '--skip-build') build = false;
    else if (a === '--skip-test') tests = false;
    else if (a.startsWith('--')) fail(`Unknown flag: ${a}`);
    else if (version) fail(`Unexpected argument: ${a}`);
    else version = a;
  }
  if (!isValidVersion(version)) fail('Usage: node scripts/release.js <version> [--notes "text"] [--skip-test] [--skip-build]');

  const appSrc = fs.readFileSync(APP_JS_PATH, 'utf8');
  const curMatch = appSrc.match(/const APP_VERSION = '([^']*)';/);
  if (!curMatch) fail('APP_VERSION constant not found in web/app.js');
  const current = curMatch[1];
  const { isNewerVersion } = require(path.join(WEB_DIR, 'sonora-core.js'));
  if (!isNewerVersion(current, version)) {
    fail(`Version ${version} must be newer than the current ${current}`);
  }
  if (notes === null) {
    try { notes = JSON.parse(fs.readFileSync(VERSION_JSON_PATH, 'utf8')).notes || ''; } catch { notes = ''; }
  }

  fs.writeFileSync(APP_JS_PATH, bumpAppVersion(appSrc, version));
  fs.writeFileSync(VERSION_JSON_PATH, renderVersionJson(version, notes));
  fs.writeFileSync(README_PATH, replaceReadmeApkLinks(fs.readFileSync(README_PATH, 'utf8'), version));
  fs.writeFileSync(GRADLE_PATH, bumpGradle(fs.readFileSync(GRADLE_PATH, 'utf8'), version));
  syncWebAssets();
  console.log(`Version bumped ${current} -> ${version}; web assets synced to Android.`);

  if (tests) {
    console.log('Running tests…');
    run('npm', ['test']);
  }

  const apkName = releaseApkName(version);
  const rootApk = path.join(ROOT, apkName);
  if (build) {
    if (!fs.existsSync(KEYSTORE_PROPS_PATH)) {
      fail('Missing android/keystore.properties — run `node scripts/make-keystore.js` once, then retry.');
    }
    const env = androidEnv();
    console.log('Building signed release APK…');
    run('./gradlew', ['assembleRelease'], { cwd: path.join(ROOT, 'android'), env });
    const built = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
    if (!fs.existsSync(built)) {
      fail('Expected signed APK android/app/build/outputs/apk/release/app-release.apk was not produced.');
    }
    verifyApk(built, env);
    fs.copyFileSync(built, rootApk);
    console.log(`Copied APK to ${apkName}`);
  } else {
    console.log('Skipped build; remembering to copy the APK to the repo root later.');
  }

  console.log('\nDone. Nothing was committed or pushed. Next:');
  console.log(`  git status`);
  console.log(`  git add web android/app/src/main/assets/web android/app/build.gradle README.md version.json ${build ? apkName : ''}`.trim());
  console.log(`  git commit -m "v${version}: ${notes}"`);
  console.log(`  git push origin main`);
}

if (require.main === module) main();
module.exports = {
  isValidVersion, releaseApkName, bumpAppVersion, bumpGradle,
  renderVersionJson, replaceReadmeApkLinks, syncWebAssets,
};
