const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');

// setView() bumps viewToken, and every async view guards its late paint with
// "if (token !== viewToken) return". A token captured before setView is therefor
// always stale and the view silently never renders its loaded content.
test('async views capture the view token after setView', () => {
  const lines = app.split('\n');
  const offenders = [];
  lines.forEach((line, i) => {
    if (!/const token = viewToken;/.test(line)) return;
    for (let n = i + 1; n <= Math.min(lines.length - 1, i + 3); n++) {
      if (/setView\(/.test(lines[n])) offenders.push(`${n + 1}: ${lines[n].trim()}`);
    }
  });
  assert.deepEqual(offenders, [], `viewToken captured before setView at:\n${offenders.join('\n')}`);
});
