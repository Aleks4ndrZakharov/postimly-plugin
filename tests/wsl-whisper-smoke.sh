#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ "${GITHUB_ACTIONS:-}" != true || "${WSL_DISTRO_NAME:-}" != Ubuntu-24.04 || "$(id -u)" != 0 || "$(uname -m)" != x86_64 ]]; then
  echo 'This smoke test runs only as root in the disposable Ubuntu-24.04 x64 GitHub Actions WSL guest.' >&2
  exit 2
fi
source /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 24.04 ]]

work="$(mktemp -d /tmp/postimly-wsl-whisper.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
# HOME is confined to this disposable job so the installer follows its normal layout.
export HOME="$work/home"
unset ELEVENLABS_API_KEY POSTIMLY_AGENT_KEY
mkdir -p "$HOME"

export DEBIAN_FRONTEND=noninteractive
apt-get -qq update
apt-get -qq install -y --no-install-recommends ca-certificates curl xz-utils ffmpeg espeak-ng python3-venv >/dev/null

node_name=node-v22.16.0-linux-x64
curl --fail --silent --show-error --location --retry 2 --max-time 90 \
  "https://nodejs.org/dist/v22.16.0/$node_name.tar.xz" -o "$work/$node_name.tar.xz"
printf '%s  %s\n' f4cb75bb036f0d0eddf6b79d9596df1aaab9ddccd6a20bf489be5abe9467e84e "$work/$node_name.tar.xz" | sha256sum --check --status
tar -xJf "$work/$node_name.tar.xz" -C "$work"
export PATH="$work/$node_name/bin:$PATH"

expected_version="$(node --input-type=module -e 'import { runnerVersion } from "./runner-install.mjs"; process.stdout.write(runnerVersion);')"
[[ "$expected_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
runner_info="$(node runner-install.mjs install)"
runner_entry="$(node -e '
  const result = JSON.parse(process.argv[1]);
  if (result.status !== "ready" || result.version !== process.argv[2]) process.exit(1);
  process.stdout.write(result.entrypoint);
' "$runner_info" "$expected_version")"
printf 'WSL_SIGNED_RUNNER=%s\n' "$expected_version"

whisper_root="$HOME/.postimly/whisper"
python3 -m venv "$whisper_root/venv"
pip="$whisper_root/venv/bin/pip"
"$pip" --disable-pip-version-check install --quiet --no-cache-dir --index-url https://download.pytorch.org/whl/cpu 'torch==2.7.1'
"$pip" --disable-pip-version-check install --quiet --no-cache-dir 'openai-whisper==20250625'
"$whisper_root/venv/bin/python" - "$whisper_root/models" <<'PY'
import sys
import whisper

whisper.load_model("small", device="cpu", download_root=sys.argv[1])
PY

espeak-ng -v en-us -s 135 -w "$work/input.wav" 'This is a test. This is a test of the local speech system.'
ffmpeg -nostdin -v error -f lavfi -i 'color=c=blue:s=160x90:r=25' -i "$work/input.wav" \
  -c:v mpeg4 -c:a aac -shortest "$work/input.mp4"

OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 node "$runner_entry" doctor --provider whisper --profile codex > "$work/doctor-cold.json"
OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 node "$runner_entry" doctor --provider whisper --profile codex > "$work/doctor-warm.json"
OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 timeout 240 node --input-type=module - "$runner_entry" "$work" "$expected_version" <<'JS'
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [entrypoint, work, expectedVersion] = process.argv.slice(2);
const { probeMedia, transcribe } = await import(pathToFileURL(path.join(path.dirname(entrypoint), 'reel-context-media.mjs')));
const readDoctor = async (stage) => JSON.parse(await readFile(path.join(work, `doctor-${stage}.json`), 'utf8'));
const coldChecks = await readDoctor('cold');
const checks = await readDoctor('warm');
for (const report of [coldChecks, checks]) {
  assert.equal(report.status, 'doctor');
  assert.equal(report.version, expectedVersion);
  assert.equal(report.ready, true);
  assert.equal(report.provider, 'whisper');
}
assert.equal(coldChecks.cached, false);
assert.equal(checks.cached, true);
console.log('WSL_DOCTOR_CACHE=passed');
assert.match(checks.whisper, /\.postimly\/whisper\/venv\/bin\/whisper$/);
assert.match(checks.modelPath, /\.postimly\/whisper\/models\/small\.pt$/);

const source = path.join(work, 'input.mp4');
const media = await probeMedia(source, checks);
const result = await transcribe(source, path.join(work, 'speech.wav'), media, checks, {
  allowElevenLabs: false,
  language: 'en',
  fetcher: async () => { throw new Error('Local Whisper attempted a network transcription request.'); },
});
assert.equal(result.status, 'speech');
assert.equal(result.language, 'en');
assert.ok(/this is a test/i.test(result.text), 'Expected synthetic phrase was not recognized.');
assert.ok(result.words.length >= 4);
console.log('WSL_WHISPER_TRANSCRIPT=passed');
JS
