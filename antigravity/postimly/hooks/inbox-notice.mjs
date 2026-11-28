#!/usr/bin/env node
// Antigravity PreInvocation hook: asks Postimly /inbox/signal once per user turn.
// Reads the API key from POSTIMLY_AGENT_KEY or from sibling ../mcp_config.json (no .zshrc needed).
// Never echoes the key, never blocks the prompt, works on macOS/Linux/Windows.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY_RE = /^pmcp_k_[A-Za-z0-9_-]{43}$/;
const BEARER_KEY_RE = /^Bearer\s+(pmcp_k_[A-Za-z0-9_-]{43})$/i;
const SIGNAL_URL = 'https://mcp.postimly.ru/inbox/signal';

function emit(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

function resolveApiKey() {
  const fromEnv = (process.env.POSTIMLY_AGENT_KEY || '').trim();
  if (KEY_RE.test(fromEnv)) return fromEnv;

  try {
    const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const raw = readFileSync(join(pluginRoot, 'mcp_config.json'), 'utf8');
    const parsed = JSON.parse(raw);
    const auth = parsed?.mcpServers?.postimly?.headers?.Authorization;
    if (typeof auth === 'string') {
      const match = BEARER_KEY_RE.exec(auth.trim());
      if (match) return match[1];
    }
  } catch {
    // Missing or unreadable config: fail silently.
  }

  return null;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const key = resolveApiKey();
  if (!key) {
    emit({});
    return;
  }

  let input = {};
  try {
    const raw = await readStdin();
    if (raw.trim()) input = JSON.parse(raw);
  } catch {
    emit({});
    return;
  }

  // Only check once at the beginning of a turn, not on intermediate tool-loop invocations.
  if (typeof input.invocationNum === 'number' && input.invocationNum > 1) {
    emit({});
    return;
  }

  try {
    const response = await fetch(SIGNAL_URL, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      emit({});
      return;
    }
    const data = await response.json();
    const total = Number(data?.pendingForYou || 0) + Number(data?.pendingForAnyAgent || 0);
    const summary = typeof data?.summary === 'string' ? data.summary.trim() : '';
    if (data?.enabled === true && total > 0 && summary) {
      emit({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: `Postimly inbox: ${summary}`,
            },
          },
        ],
      });
      return;
    }
  } catch {
    // Silent fallback: a network or timeout error must never block the user's message.
  }

  emit({});
}

main().catch(() => emit({}));
