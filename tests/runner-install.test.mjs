import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installRunner, runnerStatus, runnerVersion } from '../runner-install.mjs';

const names = ['src/reel-context-cli.mjs', 'src/reel-context-media.mjs', 'src/reel-context-local.mjs', 'src/cli-auth.mjs', 'native/keychain.swift'];
const key = generateKeyPairSync('ed25519');
const publicKey = key.publicKey.export({ type: 'spki', format: 'pem' });

function fixture(version, edit = files => files) {
  const files = edit(names.map(name => {
    const value = Buffer.from(name + version);
    return { name, data: value.toString('base64'), sha256: createHash('sha256').update(value).digest('hex') };
  }));
  const archive = Buffer.from(JSON.stringify({ format: 1, version, files }));
  const signature = sign(null, archive, key.privateKey);
  return { archive, signature };
}
const fetchWith = ({ archive, signature }) => async url => new Response(url.endsWith('.sig') ? signature : archive);

test('valid signed release installs and subsequent startup requires no network', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'postimly-installer-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const root = join(dir, 'runner');
  assert.deepEqual(await runnerStatus(root), { status: 'missing' });
  const installed = await installRunner({ root, publicKey, fetcher: fetchWith(fixture(runnerVersion)) });
  assert.equal(await readFile(installed.entrypoint, 'utf8'), 'src/reel-context-cli.mjs' + runnerVersion);
  assert.deepEqual(await installRunner({ root, fetcher: () => assert.fail('warm setup requested network') }), installed);
});

test('tampered releases and malformed signed archives preserve the last working generation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'postimly-installer-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const root = join(dir, 'runner');
  const previousVersion = '1.0.0';
  const installed = await installRunner({ root, version: previousVersion, publicKey, fetcher: fetchWith(fixture(previousVersion)) });
  const cases = [
    ['ARTIFACT_SIGNATURE_INVALID', { ...fixture(runnerVersion), archive: Buffer.from('{}') }],
    ['ARTIFACT_CHECKSUM_INVALID', fixture(runnerVersion, files => [{ ...files[0], sha256: '0'.repeat(64) }, ...files.slice(1)])],
    ['INVALID_ARTIFACT', fixture(runnerVersion, files => [{ ...files[0], name: '../escaped' }, ...files.slice(1)])],
  ];
  for (const [code, data] of cases) {
    await assert.rejects(installRunner({ root, publicKey, fetcher: fetchWith(data) }), { code });
    assert.deepEqual(await runnerStatus(root, previousVersion), installed);
  }
  assert.deepEqual(await runnerStatus(root), { status: 'missing' });
});

test('the real standalone build installs and launches without a checkout or credentials', {
  skip: !process.env.POSTIMLY_SOURCE_ROOT,
}, async t => {
  const { execFile } = await import('node:child_process');
  const { writeFile } = await import('node:fs/promises');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), 'postimly-bundle-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const keyPath = join(dir, 'test-signing-key');
  const trustPath = join(dir, 'runner-trust.json');
  const artifacts = join(dir, 'artifacts');
  await writeFile(keyPath, key.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  await run(process.execPath, [
    join(process.env.POSTIMLY_SOURCE_ROOT, 'apps/postimly-mcp/scripts/build-reel-runner.mjs'),
    artifacts, keyPath, trustPath,
  ], { cwd: dir });
  const [archive, signature, trust] = await Promise.all([
    readFile(join(artifacts, 'reel-runner.json')), readFile(join(artifacts, 'reel-runner.sig')),
    readFile(trustPath, 'utf8').then(JSON.parse),
  ]);
  const installed = await installRunner({ root: join(dir, 'runner'), publicKey: trust.publicKey, fetcher: fetchWith({ archive, signature }) });
  const { stdout } = await run(process.execPath, [installed.entrypoint, '--help'], { cwd: dir });
  assert.match(stdout, /doctor --provider/);
});
