import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { localSetup } from '../setup-local.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const result = (status, data) => ({ status, stdout: data === undefined ? '' : JSON.stringify(data) });

function fixture(t, provider, { runnerReady = true, subtitlesReady = true, authStatus = 'saved' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'postimly-setup-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'runner-install.mjs'), '');
  const calls = [];
  const output = [];
  const options = {
    home,
    root: home,
    nodeMajor: 22,
    platform: 'linux',
    values: { client: 'codex', provider },
    emit: (value) => output.push(value),
    execute(program, args) {
      calls.push([program, args]);
      if (args[0] === join(home, 'runner-install.mjs')) {
        return runnerReady ? result(0, { status: 'ready', entrypoint: join(home, 'runner.mjs') }) : result(0, { status: 'missing' });
      }
      if (args[0] === join(home, 'runner.mjs')) {
        return result(0, {
          status: 'doctor',
          ready: subtitlesReady,
          postimly: { status: authStatus },
          dependencies: { ffmpeg: { ready: true }, ffprobe: { ready: true }, elevenlabs: { ready: subtitlesReady } },
        });
      }
      if (['ffmpeg', 'ffprobe'].includes(program)) return result(0);
      return result(127);
    },
  };
  return { options, calls, output };
}

test('uses doctor for all three client profiles without changing global packages', async (t) => {
  for (const client of ['codex', 'claude', 'antigravity']) {
    const { options, calls, output } = fixture(t, 'elevenlabs');
    options.values.client = client;
    assert.equal(await localSetup(options), 0);
    assert.equal(output[0].status, 'ready');
    assert.equal(output[0].client, client);
    assert.deepEqual(calls.at(-1)[1].slice(1), ['doctor', '--provider', 'elevenlabs', '--profile', client]);
    assert.equal(calls.length, 2);
    assert.equal(calls.some(([, args]) => args.includes('install')), false);
  }
});

test('selects provider before setup and never installs Whisper for ElevenLabs', async (t) => {
  const { options, calls, output } = fixture(t, 'elevenlabs');
  options.values['install-whisper'] = true;
  assert.equal(await localSetup(options), 2);
  assert.equal(output[0].code, 'SELECT_TRANSCRIPTION_PROVIDER');
  assert.deepEqual(calls, []);
});

test('Node below 22 stops before installing or checking media tools', async (t) => {
  const { options, calls, output } = fixture(t, 'elevenlabs');
  options.nodeMajor = 20;
  options.values['install-runner'] = true;
  assert.equal(await localSetup(options), 1);
  assert.equal(output[0].checks.node, 'missing');
  assert.deepEqual(calls, []);
});

test('missing runner and Whisper give actionable steps before any install', async (t) => {
  const { options, calls, output } = fixture(t, 'whisper', { runnerReady: false });
  assert.equal(await localSetup(options), 1);
  assert.equal(output[0].checks.whisper, 'missing');
  assert.equal(output[0].status, 'blocked');
  assert.equal(output[0].next.some((step) => step.includes('--install-runner')), true);
  assert.equal(output[0].next.some((step) => step.includes('--install-whisper')), true);
  assert.equal(calls.length, 3);
});

test('credential advisory distinguishes blocked local setup from ready dependencies', async (t) => {
  const { options, output } = fixture(t, 'elevenlabs', { authStatus: 'missing' });
  assert.equal(await localSetup(options), 1);
  assert.equal(output[0].checks.doctor, 'ready');
  assert.equal(output[0].checks.postimly, 'missing');
  assert.equal(output[0].next.some((step) => step.includes('--client codex')), true);
});

test('an indeterminate OAuth credential does not block ready dependencies', async (t) => {
  const { options, output } = fixture(t, 'elevenlabs', { authStatus: 'unknown' });
  assert.equal(await localSetup(options), 0);
  assert.equal(output[0].checks.postimly, 'unknown');
  assert.deepEqual(output[0].next, []);
});

test('only explicit runner setup dispatches installer mutation', async (t) => {
  const { options, calls, output } = fixture(t, 'elevenlabs');
  options.values['install-runner'] = true;
  assert.equal(await localSetup(options), 0);
  assert.equal(calls[0][1].at(-1), 'install');
  assert.equal(output[0].status, 'ready');
});

test('Antigravity wizard writes the same verified key to both destinations in a fake home', {
  skip: process.platform === 'win32',
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'postimly-browser-wizard-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const key = 'pmcp_k_' + 'X'.repeat(43);
  const preload = join(home, 'offline-fetch.mjs');
  writeFileSync(preload, `
    globalThis.fetch = async (url, options) => {
      if (url !== 'https://mcp.postimly.ru/inbox/signal' ||
          options.headers.Authorization !== ${JSON.stringify('Bearer ' + key)}) {
        throw new Error('Unexpected fetch');
      }
      return new Response(null, { status: 200 });
    };
  `);
  const child = spawn(process.execPath, [
    '--import', preload, join(root, 'setup.mjs'), '--client', 'antigravity', '--no-open',
  ], {
    env: { ...process.env, HOME: home },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => child.kill());
  const exited = once(child, 'exit');
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (line) => { stdout += line; });
  const dotDir = join(home, '.postimly');
  let link;
  for (let i = 0; i < 200 && !link; i++) {
    try {
      const name = readdirSync(dotDir).find((candidate) => candidate.startsWith('setup-url-'));
      if (name) link = readFileSync(join(dotDir, name), 'utf8').trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!link) await delay(20);
  }
  assert.equal(typeof link, 'string');
  const url = new URL(link);
  const denied = await fetch(new URL('/submit', url), {
    method: 'POST', headers: { Origin: 'https://unrelated.invalid' },
  });
  assert.equal(denied.status, 403);
  const response = await fetch(new URL('/submit', url), {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ nonce: url.searchParams.get('t'), key }),
  });
  assert.equal(response.status, 200);
  const [exit] = await exited;
  assert.equal(exit, 0);
  const keyPath = join(dotDir, 'agent-key');
  const configPath = join(home, '.gemini', 'config', 'plugins', 'postimly', 'mcp_config.json');
  assert.equal(readFileSync(keyPath, 'utf8').trim() === key, true);
  assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).mcpServers.postimly.headers.Authorization === 'Bearer ' + key, true);
  for (const path of [keyPath, configPath]) assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(dotDir).mode & 0o777, 0o700);
  assert.equal(readdirSync(dotDir).some((name) => name.startsWith('setup-url-')), false);
  assert.equal(stdout.includes(key) || stdout.includes(url.searchParams.get('t')) || stdout.includes('last4='), false);
});

test('a broken runner calls for a signed repair without guessing that media tools are missing', async (t) => {
  const { options, calls, output } = fixture(t, 'elevenlabs');
  const normal = options.execute;
  options.execute = (program, args, ...rest) => args[1] === 'doctor'
    ? result(1, { status: 'error' })
    : normal(program, args, ...rest);
  assert.equal(await localSetup(options), 1);
  assert.equal(output[0].checks.runner, 'RUNNER_EXECUTION_FAILED');
  assert.equal(output[0].checks.ffmpeg, undefined);
  assert.equal(output[0].next.some(step => step.includes('--repair-runner')), true);
  assert.equal(calls.some(([, args]) => args.includes('install')), false);

  options.execute = normal;
  options.values['repair-runner'] = true;
  assert.equal(await localSetup(options), 0);
  assert.deepEqual(calls[1][1].slice(1), ['install', '--repair']);
});
