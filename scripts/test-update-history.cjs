const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHistory } = require('../electron/update-history.cjs');
test('history shows successful stable releases in numeric order without executable links', () => {
  const rows = parseHistory(JSON.stringify({releases:[
    {version:'1.9.0',status:'successful',notes:'Previous',url:'https://untrusted.invalid/setup.exe'},
    {version:'1.10.0',status:'successful',released:'2026-10-09'},
    {version:'2.0.0-beta',status:'successful'}, {version:'3.0.0',status:'failed'},
  ]}));
  assert.deepEqual(rows.map(r=>r.version),['1.10.0','1.9.0']);
  assert.equal(rows[1].url,undefined);
});
test('malformed history fails closed and display text is bounded', () => {
  assert.throws(()=>parseHistory('{'));
  assert.throws(()=>parseHistory('{"releases":{}}'));
  assert.equal(parseHistory(JSON.stringify({releases:[{version:'1.0.0',status:'successful',notes:'x'.repeat(5000)}]}))[0].notes.length,4000);
});
test('platform release workflows cannot recursively delete shared recovery folders', () => {
  const fs=require('node:fs');
  const android=fs.readFileSync(require.resolve('../.github/workflows/android-apk.yml'),'utf8');
  const windows=fs.readFileSync(require.resolve('../.github/workflows/desktop-release.yml'),'utf8');
  const publisher=fs.readFileSync(require.resolve('./publish-windows-release.cjs'),'utf8');
  assert.ok(!android.includes('aws s3 rm'));
  assert.ok(!android.includes('aws s3 cp release-assets/manifest.json s3://updatelccms/pos-app/manifest.json'));
  assert.ok(!publisher.includes("'--recursive'"));
  for (const workflow of [android,windows]) assert.match(workflow,/group: pos-release/);
});

test('history keeps stable revisions in numeric order', () => {
  const versions = ['1.4.77', '1.4.77+revision.2', '1.4.78', '1.4.77+revision.10'];
  assert.deepEqual(parseHistory(JSON.stringify({releases:versions.map(version=>({version,status:'successful'}))})).map(r=>r.version), ['1.4.78','1.4.77+revision.10','1.4.77+revision.2','1.4.77']);
});

test('Windows release tests fail independently before packaging or publication', () => {
  const { readFileSync } = require('node:fs');
  const { load } = require('js-yaml');
  const workflow = name => load(readFileSync(require.resolve(`../.github/workflows/${name}.yml`), 'utf8'));
  const job = workflow('desktop-release').jobs['build-windows'];
  const { steps } = job;
  const build = steps.findIndex(step => step.run === 'npm run desktop:release');
  assert.ok(build >= 0);
  assert.ok(!job['continue-on-error']);

  // PowerShell can return only the last native exit code in a multiline step.
  const checks = [
    'node scripts/windows-package-smoke.cjs',
    'npm test',
    'node --test scripts/test-update-install.cjs scripts/test-updater.cjs scripts/test-windows-publish.cjs scripts/test-update-history.cjs scripts/test-release-version.cjs scripts/test-windows-revision.cjs scripts/test-shutdown-sync.cjs',
  ];
  for (const command of checks) {
    const step = steps.slice(0, build).find(s => s.run?.trim() === command);
    assert.ok(step, `Missing independent Windows step before packaging: ${command}`);
    assert.equal(step.if, undefined);
    assert.ok(!step['continue-on-error']);
  }
  const smoke = steps.findIndex(s => s.run === 'node scripts/electron-runtime-smoke.cjs release/win-unpacked');
  assert.ok(smoke > build);
  assert.equal(steps[smoke].if, undefined);
  assert.ok(steps.findIndex(s => s.uses?.startsWith('actions/upload-artifact@')) > smoke);
  assert.ok(steps.findIndex(s => s.run === 'node scripts/publish-windows-release.cjs') > smoke);
  assert.ok(steps.findIndex(s => s.uses?.startsWith('softprops/action-gh-release@')) > smoke);
  for (const step of steps.slice(build)) {
    assert.ok(!step['continue-on-error']);
    assert.doesNotMatch(step.if || '', /\b(?:always|failure|cancelled)\s*\(/i);
  }
  for (const name of ['platform-release', 'beta-release']) {
    const { windows, publish } = workflow(name).jobs;
    assert.equal(windows.uses, './.github/workflows/desktop-release.yml');
    assert.ok(publish.needs.includes('windows'));
    if (publish.if) assert.match(publish.if, /needs\.windows\.result == 'success'/);
  }
});
