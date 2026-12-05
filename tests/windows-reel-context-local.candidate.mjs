import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export const RUNNER_VERSION = '1.0.1';
const MAX_LOCAL_FILE_BYTES = 16_384;
const runFile = promisify(execFile);

async function isPrivate(location, details) {
  if (process.platform !== 'win32') {
    const modeMask = details.isDirectory() ? 0o022 : 0o077;
    return details.uid === process.getuid() && (details.mode & modeMask) === 0;
  }
  // Node's Windows mode bits do not represent ACLs. Validate the owner and access rules separately.
  return atWindowsPrivateLocation(location);
}

async function atWindowsPrivateLocation(location) {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !path.isAbsolute(systemRoot)) return false;
  const program = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const literal = Buffer.from(location, 'utf8').toString('base64');
  const command = `
    $ErrorActionPreference = 'Stop'
    $PSModuleAutoLoadingPreference = 'None'
    $file = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${literal}'))
    $self = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $sections = [Security.AccessControl.AccessControlSections]'Owner,Access'
    $acl = if ([IO.Directory]::Exists($file)) {
      [IO.Directory]::GetAccessControl($file, $sections)
    } else {
      [IO.File]::GetAccessControl($file, $sections)
    }
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $self.Value) { exit 1 }
    $allowed = @($self.Value, 'S-1-5-18', 'S-1-5-32-544')
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
      if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { exit 1 }
    }
    exit 0
  `;
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  return runFile(program, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { env: { SystemRoot: systemRoot }, windowsHide: true, timeout: 5000 }).then(() => true, () => false);
}

async function readPrivateFile(directory, name) {
  let handle;
  try {
    const parent = await lstat(directory);
    if (!parent.isDirectory() || !await isPrivate(directory, parent)) return undefined;
    const file = path.join(directory, name);
    const checked = await lstat(file);
    if (!checked.isFile() || checked.nlink !== 1 || !await isPrivate(file, checked)) return undefined;
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || !await isPrivate(file, opened) ||
        opened.dev !== checked.dev || opened.ino !== checked.ino || opened.size > MAX_LOCAL_FILE_BYTES) return undefined;
    const bytes = Buffer.alloc(MAX_LOCAL_FILE_BYTES + 1);
    const { bytesRead } = await handle.read(bytes);
    return bytesRead <= MAX_LOCAL_FILE_BYTES ? bytes.subarray(0, bytesRead).toString('utf8') : undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function resolveLocalCredential(name, { env = process.env, home = homedir() } = {}) {
  const envName = name === 'agent-key' ? 'POSTIMLY_AGENT_KEY' : 'ELEVENLABS_API_KEY';
  const inherited = env[envName]?.trim();
  if (inherited) return { key: inherited, source: 'environment' };
  const key = (await readPrivateFile(path.join(home, '.postimly'), name))?.trim();
  return key ? { key, source: 'local_file' } : {};
}

export const resolveElevenLabsKey = options => resolveLocalCredential('elevenlabs-key', options);

export async function findExecutable(command, env, platform) {
  const extension = platform === 'win32' ? '.exe' : '';
  const filename = command.endsWith(extension) ? command : command + extension;
  const searchPath = env.PATH ?? env.Path ?? '';
  const candidates = path.isAbsolute(filename) ? [filename] : searchPath.split(path.delimiter)
    .map(directory => directory.replace(/^"(.*)"$/, '$1')).filter(path.isAbsolute).map(directory => path.join(directory, filename));
  for (const candidate of candidates) {
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate;
  }
  return undefined;
}

async function fileIdentity(filename) {
  if (!filename) return undefined;
  try {
    const before = await lstat(filename);
    if (!before.isFile() && !before.isSymbolicLink()) return undefined;
    const real = await realpath(filename);
    const details = await lstat(real);
    if (!details.isFile()) return undefined;
    return [filename, real, details.dev, details.ino, details.size, details.mtimeMs, details.ctimeMs];
  } catch {
    return undefined;
  }
}

export async function preflightIdentity({ platform, provider, env, paths, credentialSource }) {
  const identities = await Promise.all(Object.values(paths).map(fileIdentity));
  if (identities.some(identity => !identity)) return undefined;
  return createHash('sha256').update(JSON.stringify({
    platform, provider, node: process.execPath, nodeVersion: process.versions.node,
    path: env.PATH ?? env.Path, identities, credentialSource,
  })).digest('hex');
}

export function preflightCache(home, profile, provider) {
  const directory = path.join(home, '.postimly');
  const name = `reel-context-${RUNNER_VERSION}-${profile}-${provider}.json`;
  const filename = path.join(directory, name);
  return {
    async matches(identity) {
      return Boolean(identity && await readPrivateFile(directory, name) === identity);
    },
    async remember(identity) {
      if (!identity) return;
      let stageCreated = false;
      const stage = path.join(directory, `.${name}-${randomUUID()}`);
      try {
        await mkdir(directory, { mode: 0o700, recursive: true });
        const details = await lstat(directory);
        if (!details.isDirectory() || !await isPrivate(directory, details)) return;
        const handle = await open(stage, 'wx', 0o600);
        stageCreated = true;
        try { await handle.writeFile(identity); }
        finally { await handle.close(); }
        await rename(stage, filename);
      } catch {
        // A cache write failure cannot prevent a successful media preflight.
      } finally {
        if (stageCreated) await rm(stage, { force: true }).catch(() => {});
      }
    },
    async invalidate() {
      const details = await lstat(directory).catch(() => null);
      if (details?.isDirectory() && await isPrivate(directory, details)) {
        await rm(filename, { force: true }).catch(() => {});
      }
    },
  };
}
