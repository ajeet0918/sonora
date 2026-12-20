#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const KEYSTORE_DIR = path.join(os.homedir(), '.sonora-release');
const DEFAULT_KEYSTORE = path.join(KEYSTORE_DIR, 'sonora-release.jks');
const PROPS_PATH = path.join(ROOT, 'android', 'keystore.properties');

function renderKeystoreProperties(p) {
  const esc = s => String(s).replace(/\\/g, '\\\\');
  return [
    `storeFile=${esc(p.storeFile)}`,
    `storePassword=${esc(p.storePassword)}`,
    `keyAlias=${esc(p.keyAlias)}`,
    `keyPassword=${esc(p.keyPassword)}`,
    '',
  ].join('\n');
}

function main() {
  if (fs.existsSync(DEFAULT_KEYSTORE)) {
    console.error(`Keystore already exists: ${DEFAULT_KEYSTORE}`);
    console.error('Refusing to overwrite it — losing it would break every future app update.');
    process.exit(1);
  }
  fs.mkdirSync(KEYSTORE_DIR, { recursive: true, mode: 0o700 });
  const password = crypto.randomBytes(24).toString('base64url');
  const keytool = process.env.KEYTOOL || 'keytool';
  const res = spawnSync(keytool, [
    '-genkeypair', '-v',
    '-keystore', DEFAULT_KEYSTORE,
    '-alias', 'sonora',
    '-keyalg', 'RSA', '-keysize', '2048',
    '-validity', '10000',
    '-storepass', password, '-keypass', password,
    '-dname', 'CN=Sonora, O=Sonora, C=IN',
  ], { stdio: 'inherit' });
  if (res.error || res.status !== 0) {
    console.error('keytool failed — is a JDK installed on PATH?');
    process.exit(1);
  }
  fs.chmodSync(DEFAULT_KEYSTORE, 0o600);
  fs.writeFileSync(PROPS_PATH, renderKeystoreProperties({
    storeFile: DEFAULT_KEYSTORE,
    storePassword: password,
    keyAlias: 'sonora',
    keyPassword: password,
  }), { mode: 0o600 });
  fs.chmodSync(PROPS_PATH, 0o600);
  console.log(`Release key created: ${DEFAULT_KEYSTORE}`);
  console.log(`Signing config written: ${PROPS_PATH} (git-ignored)`);
  console.log('Back up the .jks file and the password in android/keystore.properties —');
  console.log('both are needed for every future update. Never commit either one.');
}

if (require.main === module) main();
module.exports = { renderKeystoreProperties, DEFAULT_KEYSTORE, PROPS_PATH };
