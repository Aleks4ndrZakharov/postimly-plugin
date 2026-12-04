#!/usr/bin/env node
// One-time local browser setup wizard for Postimly MCP plugin (Antigravity / Codex / Claude Code).
// Security invariants:
// - Binds strictly to 127.0.0.1 on an ephemeral port with a 256-bit one-time CSRF token.
// - Verifies the API key live against https://mcp.postimly.ru/inbox/signal before writing anything.
// - Writes credentials with mode 0600 (owner read/write only) and never prints the key to stdout/stderr.
// - Auto-closes immediately after saving or on timeout (default 5 minutes).

import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { localSetup } from './setup-local.mjs';

const KEY_RE = /^pmcp_k_[A-Za-z0-9_-]{43}$/;
const ELEVENLABS_KEY_RE = /^[A-Za-z0-9_.-]{16,200}$/;
const MCP_URL = 'https://mcp.postimly.ru/mcp';
const SIGNAL_URL = 'https://mcp.postimly.ru/inbox/signal';
const ELEVENLABS_USER_URL = 'https://api.elevenlabs.io/v1/user';
const REPO_ROOT = dirname(fileURLToPath(import.meta.url));

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    client: { type: 'string', default: 'antigravity' },
    'no-open': { type: 'boolean', default: false },
    timeout: { type: 'string', default: '300' },
    provider: { type: 'string' },
    'install-runner': { type: 'boolean' },
    'repair-runner': { type: 'boolean' },
    'install-whisper': { type: 'boolean' },
  },
});

const client = values.client;
if (!['codex', 'claude', 'antigravity', 'elevenlabs'].includes(client)) {
  process.stderr.write('Укажите --client codex|claude|antigravity|elevenlabs.\n');
  process.exit(2);
}
if (positionals.length === 1 && positionals[0] === 'local' && client !== 'elevenlabs') {
  process.exit(await localSetup({ root: REPO_ROOT, values }));
}
if (positionals.length || values.provider || values['install-runner'] || values['repair-runner'] || values['install-whisper']) {
  process.stderr.write('Команда диагностики: node setup.mjs local --client codex|claude|antigravity.\n');
  process.exit(2);
}
const timeoutSec = Math.max(30, Math.min(900, Number(values.timeout) || 300));
const nonce = randomBytes(32).toString('hex');

function equalSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function openBrowser(url, onError) {
  const executable = process.platform === 'darwin'
    ? '/usr/bin/open'
    : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const child = spawn(executable, args, { stdio: 'ignore', detached: true });
  child.once('error', onError);
  child.once('exit', (code) => {
    if (code !== 0) onError();
  });
  child.unref();
}

function protectWindowsPath(path) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$target = $env:POSTIMLY_SETUP_PRIVATE_PATH',
    '$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$acl = Get-Acl -LiteralPath $target',
    '$acl.SetOwner($identity)',
    '$acl.SetAccessRuleProtection($true, $false)',
    'foreach ($entry in @($acl.Access)) { $acl.RemoveAccessRuleSpecific($entry) }',
    '$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity, "FullControl", "Allow")',
    '$acl.AddAccessRule($rule)',
    'Set-Acl -LiteralPath $target -AclObject $acl',
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, POSTIMLY_SETUP_PRIVATE_PATH: path },
    stdio: 'ignore',
    timeout: 15_000,
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error('PRIVATE_ACL_UNAVAILABLE');
}

function writePrivateFile(destination, content) {
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(destination), `.postimly-${randomBytes(12).toString('hex')}`);
  try {
    if (process.platform === 'win32') {
      writeFileSync(temporary, '', { flag: 'wx' });
      protectWindowsPath(temporary);
      writeFileSync(temporary, content);
    } else {
      writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    }
    renameSync(temporary, destination);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function saveAgentKey(key) {
  writeCredential('agent-key', key);
}

function writeCredential(name, key) {
  const keyDir = join(homedir(), '.postimly');
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  if (!lstatSync(keyDir).isDirectory()) throw new Error('PRIVATE_DIRECTORY_REQUIRED');
  if (process.platform === 'win32') protectWindowsPath(keyDir);
  else chmodSync(keyDir, 0o700);
  writePrivateFile(join(keyDir, name), key + '\n');
}

async function verifyKey(key) {
  try {
    const res = await fetch(SIGNAL_URL, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
    });
    if (res.status === 200) return { ok: true };
    if (res.status === 401) return { ok: false, error: 'Ключ не принят сервером. Проверьте, что скопировали его полностью и он не отозван.' };
    if (res.status === 403) return { ok: false, error: 'У этого ключа недостаточно прав или доступ к Postimly сейчас закрыт.' };
    return { ok: false, error: `Сервер Postimly временно ответил кодом ${res.status}. Попробуйте через несколько секунд.` };
  } catch {
    return { ok: false, error: 'Не удалось связаться с mcp.postimly.ru. Проверьте интернет и попробуйте снова.' };
  }
}

function installForAntigravity(key) {
  const srcDir = join(REPO_ROOT, 'antigravity', 'postimly');
  const targetDir = join(homedir(), '.gemini', 'config', 'plugins', 'postimly');
  mkdirSync(targetDir, { recursive: true });
  cpSync(srcDir, targetDir, {
    recursive: true,
    force: true,
    filter: (source) => source !== join(srcDir, 'mcp_config.json'),
  });

  const mcpConfigPath = join(targetDir, 'mcp_config.json');
  const config = {
    mcpServers: {
      postimly: {
        url: MCP_URL,
        headers: {
          Authorization: `Bearer ${key}`,
        },
      },
    },
  };
  saveAgentKey(key);
  writePrivateFile(mcpConfigPath, JSON.stringify(config, null, 2) + '\n');
  try { chmodSync(join(targetDir, 'hooks', 'inbox-notice.mjs'), 0o755); } catch { /* Windows */ }
  return {
    summary: 'Плагин Postimly и уведомления о входящих настроены для Antigravity.',
    nextStep: 'Закройте эту вкладку и перезапустите Antigravity (Cmd+Q → открыть снова). Затем напишите «Postimly: проверь входящие».',
  };
}

function installForLocalRunner(key, profile) {
  saveAgentKey(key);
  return {
    summary: 'API-ключ Postimly проверен и сохранен локально в ~/.postimly/agent-key (права 600).',
    nextStep: profile === 'claude'
      ? 'Закройте эту вкладку и вернитесь в Claude Code. Для MCP оставьте действующее подключение плагина.'
      : 'Закройте эту вкладку и вернитесь в Codex. Для MCP оставьте действующее подключение.',
  };
}

async function verifyElevenLabsKey(key) {
  try {
    const res = await fetch(ELEVENLABS_USER_URL, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        'xi-api-key': key,
        Accept: 'application/json',
      },
    });
    if (res.status === 200) return { ok: true };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: 'Ключ ElevenLabs не принят сервером. Проверьте, что скопировали его полностью и у него есть доступ к Speech-to-Text.' };
    }
    return { ok: false, error: `Сервер ElevenLabs временно ответил кодом ${res.status}. Попробуйте через несколько секунд.` };
  } catch {
    return { ok: false, error: 'Не удалось связаться с api.elevenlabs.io. Проверьте интернет и попробуйте снова.' };
  }
}

function installForElevenLabs(key) {
  writeCredential('elevenlabs-key', key);
  return {
    summary: 'API-ключ ElevenLabs проверен и сохранен локально в ~/.postimly/elevenlabs-key (права 600).',
    nextStep: 'Закройте эту вкладку и вернитесь в чат агента — можно сразу запускать разбор видео.',
  };
}

function renderHtml(clientName) {
  const isElevenLabs = clientName === 'elevenlabs';
  const title = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' }[clientName];
  const pageTitle = isElevenLabs ? 'Подключение ElevenLabs для Postimly' : `Подключение Postimly к ${title}`;
  const heading = isElevenLabs ? 'Подключение ElevenLabs' : `Подключение Postimly к ${title}`;
  const intro = isElevenLabs
    ? 'Вставьте ваш API-ключ ElevenLabs для быстрой транскрибации видео. Ключ проверится напрямую на сервере ElevenLabs, сохранится только на вашем компьютере и не попадет в чат агента.'
    : 'Вставьте ваш API-ключ Postimly. Ключ проверится напрямую на сервере Postimly, сохранится только на вашем компьютере и не попадет в чат агента.';
  const fieldLabel = isElevenLabs ? 'API-ключ ElevenLabs' : 'API-ключ Postimly (начинается с pmcp_k_)';
  const placeholder = isElevenLabs ? 'sk_...' : 'pmcp_k_...';
  const submitLabel = isElevenLabs ? 'Сохранить ключ ElevenLabs' : 'Подключить Postimly';
  const footer = isElevenLabs
    ? 'Локальная одноразовая страница (127.0.0.1). После сохранения сервер автоматически выключится. Получить ключ можно в личном кабинете ElevenLabs → Developers → API Keys.'
    : 'Локальная одноразовая страница (127.0.0.1). После сохранения сервер автоматически выключится. Получить ключ можно в Postimly → Настройки → MCP → «API-ключи Postimly».';
  const keyPattern = isElevenLabs ? '^[A-Za-z0-9_.-]{16,200}$' : '^pmcp_k_[A-Za-z0-9_-]{43}$';
  const formatError = isElevenLabs
    ? 'Неверный формат ключа ElevenLabs. Проверьте, что вставили ключ без пробелов.'
    : 'Неверный формат ключа. Ключ должен начинаться с pmcp_k_ и содержать 50 символов.';
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${pageTitle}</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #F9F8FC; color: #686768;
    }
    .card {
      width: 100%; max-width: 460px; background: #FFFFFF; border: 1px solid #E5E5E5;
      border-radius: 20px; padding: 28px; box-shadow: 0 12px 36px rgba(60, 43, 161, 0.08);
    }
    .brand {
      display: inline-flex; align-items: center; gap: 8px; margin-bottom: 16px;
      padding: 6px 12px; border-radius: 999px; background: #F7F6FB; color: #3C2BA1;
      font-size: 12px; font-weight: 600;
    }
    .brand-dot { width: 8px; height: 8px; border-radius: 999px; background: #6E5ED2; }
    h1 { margin: 0 0 8px; font-size: 20px; line-height: 1.3; color: #323232; font-weight: 600; }
    .muted { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #686768; }
    label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 8px; color: #323232; }
    .field { position: relative; display: flex; gap: 8px; }
    input {
      width: 100%; padding: 12px 14px; border-radius: 12px; border: 1px solid #E5E5E5;
      background: #FFFFFF; color: #323232;
      font-size: 14px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      outline: none;
    }
    input::placeholder { color: #8F8F8F; }
    input:focus { border-color: #6E5ED2; box-shadow: 0 0 0 3px rgba(110, 94, 210, 0.16); }
    .toggle {
      flex: 0 0 auto; padding: 0 14px; border-radius: 12px; border: 1px solid #E5E5E5;
      background: #F7F6FB; color: #323232; cursor: pointer; font-size: 13px; font-weight: 500;
    }
    .toggle:hover:not(:disabled) { border-color: #6E5ED2; color: #3C2BA1; }
    .submit {
      width: 100%; margin-top: 16px; padding: 12px 16px; border: 0; border-radius: 12px;
      background: #6E5ED2; color: #FFFFFF; font-size: 15px; font-weight: 600; cursor: pointer;
    }
    .submit:hover:not(:disabled) { background: #3C2BA1; }
    .submit:disabled { opacity: 0.6; cursor: wait; }
    .msg { margin-top: 14px; padding: 12px 14px; border-radius: 12px; font-size: 13px; line-height: 1.5; display: none; }
    .msg.err { display: block; background: #FCE2DD; color: #323232; border: 1px solid #FD6F5E; }
    .msg.ok { display: block; background: #E8F5E9; color: #323232; border: 1px solid #428360; }
    .foot { margin-top: 18px; font-size: 12px; line-height: 1.5; color: #8F8F8F; }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand"><span class="brand-dot" aria-hidden="true"></span>Postimly</div>
    <h1>${heading}</h1>
    <p class="muted">${intro}</p>
    <form id="form" autocomplete="off">
      <label for="key">${fieldLabel}</label>
      <div class="field">
        <input id="key" name="key" type="password" placeholder="${placeholder}" required spellcheck="false" autocomplete="off" />
        <button type="button" class="toggle" id="toggle">Показать</button>
      </div>
      <button type="submit" class="submit" id="btn">${submitLabel}</button>
      <div id="msg" class="msg" role="status"></div>
    </form>
    <p class="foot">${footer}</p>
  </main>
  <script>
    const nonce = ${JSON.stringify(nonce)};
    const keyRe = new RegExp(${JSON.stringify(keyPattern)});
    const formatError = ${JSON.stringify(formatError)};
    const submitLabel = ${JSON.stringify(submitLabel)};
    const form = document.getElementById('form');
    const input = document.getElementById('key');
    const btn = document.getElementById('btn');
    const msg = document.getElementById('msg');
    const toggle = document.getElementById('toggle');
    toggle.addEventListener('click', () => {
      const hidden = input.type === 'password';
      input.type = hidden ? 'text' : 'password';
      toggle.textContent = hidden ? 'Скрыть' : 'Показать';
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const key = input.value.trim();
      msg.className = 'msg';
      msg.textContent = '';
      if (!keyRe.test(key)) {
        msg.className = 'msg err';
        msg.textContent = formatError;
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Проверяем ключ…';
      try {
        const res = await fetch('/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nonce, key }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          msg.className = 'msg err';
          msg.textContent = data.error || 'Не удалось сохранить ключ.';
          btn.disabled = false;
          btn.textContent = submitLabel;
          return;
        }
        input.value = '';
        input.disabled = true;
        toggle.disabled = true;
        btn.textContent = 'Готово';
        msg.className = 'msg ok';
        msg.innerHTML = '<strong>Готово!</strong> ' + data.summary + '<br><br>' + data.nextStep;
      } catch {
        msg.className = 'msg err';
        msg.textContent = 'Локальное окно настройки уже закрыто. Запустите настройку снова.';
        btn.disabled = false;
        btn.textContent = submitLabel;
      }
    });
  </script>
</body>
</html>`;
}

let expectedHost = '';
let shutdownTimer = null;
let activeSubmission = false;

function closeSoon(server, exitCode) {
  if (shutdownTimer) clearTimeout(shutdownTimer);
  setTimeout(() => {
    server.close(() => process.exit(exitCode));
  }, 400);
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.headers.host !== expectedHost) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden host');
    return;
  }

  const url = new URL(req.url || '/', `http://${expectedHost}`);

  if (req.method === 'GET' && url.pathname === '/') {
    if (!equalSecret(url.searchParams.get('t') || '', nonce)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid setup token');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderHtml(client));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/submit') {
    if (req.headers.origin !== `http://${expectedHost}`) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
      return;
    }
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
        return;
      }
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Некорректный запрос' }));
      return;
    }
    if (!equalSecret(parsed?.nonce || '', nonce)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Недействительный токен сессии' }));
      return;
    }
    const key = typeof parsed?.key === 'string' ? parsed.key.trim() : '';
    const isElevenLabs = client === 'elevenlabs';
    if (!(isElevenLabs ? ELEVENLABS_KEY_RE : KEY_RE).test(key)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: isElevenLabs ? 'Неверный формат API-ключа ElevenLabs.' : 'Неверный формат API-ключа Postimly.' }));
      return;
    }

    if (activeSubmission) {
      res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Мастер уже обрабатывает отправленный ключ.' }));
      return;
    }
    activeSubmission = true;
    const check = isElevenLabs ? await verifyElevenLabsKey(key) : await verifyKey(key);
    if (!check.ok) {
      activeSubmission = false;
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: check.error }));
      return;
    }

    try {
      const result = client === 'antigravity'
        ? installForAntigravity(key)
        : isElevenLabs
          ? installForElevenLabs(key)
          : installForLocalRunner(key, client);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, ...result }));
      process.stdout.write(`POSTIMLY_SETUP_OK client=${client}\n`);
      closeSoon(server, 0);
    } catch {
      activeSubmission = false;
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Не удалось сохранить конфигурацию плагина на диск.' }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  expectedHost = `127.0.0.1:${port}`;
  const setupUrl = `http://${expectedHost}/?t=${nonce}`;
  const linkName = `setup-url-${randomBytes(8).toString('hex')}`;
  const linkFile = join(homedir(), '.postimly', linkName);
  const saveLink = () => {
    try {
      writeCredential(linkName, setupUrl);
      process.stdout.write(`POSTIMLY_SETUP_BROWSER_LINK ${linkFile}\n`);
    } catch {
      process.stderr.write('POSTIMLY_SETUP_BROWSER_UNAVAILABLE\n');
      closeSoon(server, 1);
    }
  };
  server.once('close', () => {
    if (savedLink) rmSync(linkFile, { force: true });
  });
  let savedLink = false;
  const manualBrowser = () => {
    savedLink = true;
    saveLink();
  };
  if (values['no-open']) manualBrowser();
  else openBrowser(setupUrl, manualBrowser);
  shutdownTimer = setTimeout(() => {
    process.stdout.write('POSTIMLY_SETUP_TIMEOUT\n');
    server.close(() => process.exit(1));
  }, timeoutSec * 1000);
});
