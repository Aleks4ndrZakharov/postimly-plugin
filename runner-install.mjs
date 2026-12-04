import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const runnerVersion = '1.0.0';
const releases = 'https://github.com/Aleks4ndrZakharov/postimly-plugin/releases/download/';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const versionPattern = /^\d+\.\d+\.\d+$/;
const generationPattern = /^\d+\.\d+\.\d+-[0-9a-f]{64}$/;
const supportedFile = /^(?:src\/(?:reel-context-[a-z-]+|cli-auth)\.mjs|native\/keychain\.swift)$/;
const entry = 'src/reel-context-cli.mjs';
const requiredFiles = [entry, 'src/reel-context-media.mjs', 'src/reel-context-local.mjs', 'src/cli-auth.mjs', 'native/keychain.swift'];
const maxArchive = 1024 * 1024;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

async function privateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o022))) {
    fail('UNSAFE_INSTALL_DIRECTORY');
  }
}

async function readSmall(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 4096) fail('INVALID_INSTALL_STATE');
  return readFile(path, 'utf8');
}

export async function runnerStatus(root, version = runnerVersion) {
  try {
    const active = JSON.parse(await readSmall(join(root, 'active.json')));
    if (active.version !== version || !generationPattern.test(active.generation) ||
        !active.generation.startsWith(version + '-')) return { status: 'missing' };
    const generation = join(root, active.generation);
    if (!(await lstat(generation)).isDirectory()) return { status: 'missing' };
    if (!(await lstat(join(generation, 'src'))).isDirectory() || !(await lstat(join(generation, 'native'))).isDirectory()) return { status: 'missing' };
    const files = await Promise.all(requiredFiles.map(name => lstat(join(generation, name))));
    if (files.some(file => !file.isFile())) return { status: 'missing' };
    const entrypoint = join(generation, entry);
    return { status: 'ready', version, entrypoint };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError || error.code === 'INVALID_INSTALL_STATE') return { status: 'missing' };
    throw error;
  }
}

async function download(url, fetcher, maxBytes) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok || !response.body) fail('ARTIFACT_UNAVAILABLE');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) fail('ARTIFACT_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

function validatedFiles(bytes, signature, publicKey, version) {
  let trust;
  try { trust = createPublicKey(publicKey); } catch { fail('TRUST_NOT_CONFIGURED'); }
  if (trust.asymmetricKeyType !== 'ed25519') fail('TRUST_NOT_CONFIGURED');
  if (signature.length !== 64 || !verify(null, bytes, trust, signature)) fail('ARTIFACT_SIGNATURE_INVALID');
  let archive;
  try { archive = JSON.parse(bytes.toString('utf8')); } catch { fail('INVALID_ARTIFACT'); }
  if (archive?.format !== 1 || archive.version !== version || !Array.isArray(archive.files) ||
      archive.files.length > 20) fail('INVALID_ARTIFACT');
  const files = new Map();
  for (const file of archive.files) {
    if (!file || typeof file.name !== 'string' || !supportedFile.test(file.name) || files.has(file.name) ||
        typeof file.data !== 'string') fail('INVALID_ARTIFACT');
    const raw = Buffer.from(file.data, 'base64');
    if (raw.toString('base64') !== file.data || sha(raw) !== file.sha256) fail('ARTIFACT_CHECKSUM_INVALID');
    files.set(file.name, raw);
  }
  for (const required of requiredFiles) {
    if (!files.has(required)) fail('INVALID_ARTIFACT');
  }
  return files;
}

export async function installRunner({ root, publicKey, version = runnerVersion, fetcher = fetch, force = false }) {
  if (!versionPattern.test(version)) fail('INVALID_VERSION');
  await privateDirectory(dirname(root));
  await privateDirectory(root);
  const current = await runnerStatus(root, version);
  if (current.status === 'ready' && !force) return current;
  if (!publicKey) fail('TRUST_NOT_CONFIGURED');
  const release = releases + 'reel-runner-v' + version + '/';
  const [bytes, signature] = await Promise.all([
    download(release + 'reel-runner.json', fetcher, maxArchive),
    download(release + 'reel-runner.sig', fetcher, 64),
  ]);
  const files = validatedFiles(bytes, signature, publicKey, version);
  const generation = version + '-' + sha(Buffer.concat([bytes, Buffer.from(randomUUID())]));
  const stage = await mkdtemp(join(root, '.stage-'));
  const pointer = join(root, '.active-' + randomUUID());
  try {
    for (const [name, data] of files) {
      const path = join(stage, name);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, data, { flag: 'wx', mode: 0o600 });
    }
    await rename(stage, join(root, generation));
    await writeFile(pointer, JSON.stringify({ version, generation }), { flag: 'wx', mode: 0o600 });
    await rename(pointer, join(root, 'active.json'));
    return runnerStatus(root, version);
  } finally {
    await rm(stage, { recursive: true, force: true });
    await rm(pointer, { force: true });
  }
}

async function main() {
  const [mode, option] = process.argv.slice(2);
  if (!['status', 'install'].includes(mode) || (option !== undefined && !(mode === 'install' && option === '--repair')) ||
      process.argv.length > 4) fail('INVALID_COMMAND');
  const root = join(homedir(), '.postimly', 'reel-runner');
  if (mode === 'status') return runnerStatus(root);
  let trust;
  try { trust = JSON.parse(await readFile(new URL('./runner-trust.json', import.meta.url), 'utf8')); } catch {}
  return installRunner({ root, publicKey: trust?.format === 1 ? trust.publicKey : undefined, force: option === '--repair' });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then(result => console.log(JSON.stringify(result))).catch(error => {
    const safe = ['ARTIFACT_UNAVAILABLE', 'ARTIFACT_TOO_LARGE', 'ARTIFACT_SIGNATURE_INVALID',
      'ARTIFACT_CHECKSUM_INVALID', 'INVALID_ARTIFACT', 'TRUST_NOT_CONFIGURED', 'UNSAFE_INSTALL_DIRECTORY', 'INVALID_COMMAND'];
    console.log(JSON.stringify({ status: 'error', code: safe.includes(error.code) ? error.code : 'INSTALL_FAILED' }));
    process.exitCode = 1;
  });
}
