import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const [directory, speechFile, agentFile] = process.argv.slice(2);
const systemRoot = process.env.SystemRoot;
const program = systemRoot && path.isAbsolute(systemRoot)
  ? path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : undefined;

async function aclStatus(location, env, timeout) {
  if (!program) return 'missing_system_root';
  const literal = Buffer.from(location, 'utf8').toString('base64');
  const command = `
    $ErrorActionPreference = 'Stop'
    try {
      $file = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${literal}'))
      $self = [Security.Principal.WindowsIdentity]::GetCurrent().User
      $acl = Get-Acl -LiteralPath $file
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $self.Value) { exit 41 }
      $allowed = @($self.Value, 'S-1-5-18', 'S-1-5-32-544')
      foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { exit 42 }
      }
      exit 0
    } catch {
      if ($_.Exception -is [System.Management.Automation.CommandNotFoundException]) { exit 43 }
      if ($_.Exception -is [System.UnauthorizedAccessException]) { exit 44 }
      exit 45
    }
  `;
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  try {
    await run(program, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { env, timeout, windowsHide: true });
    return 'private';
  } catch (error) {
    if (error.killed) return 'power_shell_timed_out';
    return ({
      41: 'owner_mismatch',
      42: 'additional_allow_rule',
      43: 'acl_command_unavailable',
      44: 'acl_access_denied',
      45: 'acl_probe_failed',
      ENOENT: 'power_shell_missing',
    })[error.code] ?? 'power_shell_failed';
  }
}

async function fileStatus(location) {
  let handle;
  try {
    const checked = await lstat(location);
    if (!checked.isFile()) return 'not_regular_file';
    if (checked.nlink !== 1) return 'link_count_mismatch';
    handle = await open(location, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1) return 'handle_not_regular_file';
    if (opened.dev !== checked.dev || opened.ino !== checked.ino) return 'handle_identity_mismatch';
    if (opened.size < 1 || opened.size > 16_384) return 'size_out_of_range';
    return 'regular_file';
  } catch (error) {
    return ({ ENOENT: 'file_missing', EACCES: 'file_access_denied', EPERM: 'file_access_denied' })[error.code] ?? 'file_probe_failed';
  } finally {
    await handle?.close().catch(() => {});
  }
}

const minimal = { SystemRoot: systemRoot };
const expanded = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  ['SYSTEMROOT', 'WINDIR', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'USERPROFILE', 'LOCALAPPDATA',
    'APPDATA', 'TEMP', 'TMP', 'PSMODULEPATH'].includes(name.toUpperCase())));

const diagnostics = {};
for (const [label, location] of Object.entries({ directory, speechFile, agentFile })) {
  diagnostics[label] = {
    aclMinimal: await aclStatus(location, minimal, 5000),
    aclExpanded: await aclStatus(location, expanded, 15_000),
    ...(label === 'directory' ? {} : { file: await fileStatus(location) }),
  };
}
console.log(JSON.stringify(diagnostics));
