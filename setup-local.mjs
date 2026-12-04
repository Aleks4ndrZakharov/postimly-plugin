import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CHECK_TIMEOUT = 15_000;
const DOCTOR_TIMEOUT = 55_000;
const INSTALL_TIMEOUT = 30 * 60_000;
const models = { elevenlabs: 'elevenlabs', whisper: 'whisper' };

function run(program, args, timeout = CHECK_TIMEOUT, credentialAccess = false) {
  const environment = [
    'PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'LOCALAPPDATA', 'APPDATA',
    'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'XDG_CACHE_HOME',
  ];
  const env = credentialAccess ? process.env : Object.fromEntries(
    Object.entries(process.env).filter(([name]) => environment.includes(name.toUpperCase())),
  );
  return spawnSync(program, args, {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 1024 * 1024,
    timeout,
    windowsHide: true,
  });
}

function jsonOutput(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function code(value, fallback) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{2,64}$/.test(value) ? value : fallback;
}

function systemRecipes(platform) {
  const node = 'Установите Node.js LTS (22 или новее) с https://nodejs.org/en/download и откройте новый терминал.';
  const ffmpeg = platform === 'darwin'
    ? 'Если Homebrew уже установлен, выполните brew install ffmpeg.'
    : platform === 'win32'
      ? 'Выполните winget install --id Gyan.FFmpeg --exact и откройте новый терминал.'
      : 'Установите пакет ffmpeg для своего дистрибутива. Для Debian/Ubuntu: sudo apt install ffmpeg.';
  return { node, ffmpeg };
}

function whisperPaths(home, platform) {
  const root = join(home, '.postimly', 'whisper');
  const bin = join(root, 'venv', platform === 'win32' ? 'Scripts' : 'bin');
  return {
    venv: join(root, 'venv'),
    python: join(bin, platform === 'win32' ? 'python.exe' : 'python'),
    whisper: join(bin, platform === 'win32' ? 'whisper.exe' : 'whisper'),
    models: join(root, 'models'),
  };
}

function whisperAvailable(home, platform, execute) {
  const managed = whisperPaths(home, platform);
  const cache = join(
    platform === 'darwin' ? join(home, '.cache') : process.env.XDG_CACHE_HOME || join(home, '.cache'),
    'whisper',
  );
  const defaultWhisper = platform === 'darwin' ? '/opt/homebrew/bin/whisper' : 'whisper';
  const defaults = process.env.POSTIMLY_WHISPER_BIN || process.env.POSTIMLY_WHISPER_MODEL_DIR
    ? [[process.env.POSTIMLY_WHISPER_BIN || defaultWhisper, process.env.POSTIMLY_WHISPER_MODEL_DIR || cache]]
    : [[managed.whisper, managed.models], [defaultWhisper, cache]];
  return defaults.some(([binary, dir]) =>
    existsSync(join(dir, 'small.pt')) && execute(binary, ['--help'], DOCTOR_TIMEOUT).status === 0);
}

function installWhisper(home, platform, execute) {
  const paths = whisperPaths(home, platform);
  const bootstrap = platform === 'win32' ? [['py', ['-3.11']], ['python', []]] : [['python3.11', []], ['python3', []]];
  const supportsWhisper = (program, args) =>
    /^Python 3\.(10|11|12)\./.test(execute(program, [...args, '--version']).stdout || '');
  if (!existsSync(paths.python)) {
    const selected = bootstrap.find(([program, args]) => supportsWhisper(program, args));
    if (!selected) return 'PYTHON_REQUIRED';
    const [program, args] = selected;
    if (execute(program, [...args, '-m', 'venv', paths.venv], INSTALL_TIMEOUT).status !== 0) return 'WHISPER_VENV_FAILED';
  }
  if (!supportsWhisper(paths.python, [])) return 'PYTHON_REQUIRED';
  if (execute(paths.python, ['-m', 'pip', 'install', 'openai-whisper'], INSTALL_TIMEOUT).status !== 0) return 'WHISPER_INSTALL_FAILED';
  const download = 'import sys, whisper; whisper.load_model("small", device="cpu", download_root=sys.argv[1])';
  return execute(paths.python, ['-c', download, paths.models], INSTALL_TIMEOUT).status === 0
    ? null
    : 'WHISPER_MODEL_FAILED';
}

export async function localSetup({
  root,
  values,
  home = homedir(),
  platform = process.platform,
  nodeMajor = Number(process.versions.node.split('.')[0]),
  execute = run,
  emit = (value) => process.stdout.write(JSON.stringify(value) + '\n'),
}) {
  const client = values.client;
  const provider = values.provider;
  if (!Object.hasOwn(models, provider) || (values['install-whisper'] && provider !== 'whisper')) {
    emit({ status: 'error', code: 'SELECT_TRANSCRIPTION_PROVIDER', providers: Object.keys(models) });
    return 2;
  }

  if (values['install-runner'] && values['repair-runner']) {
    emit({ status: 'error', code: 'SELECT_RUNNER_INSTALL_OR_REPAIR' });
    return 2;
  }

  const status = { status: 'blocked', client, provider, checks: {}, next: [] };
  const { checks, next } = status;
  const recipes = systemRecipes(platform);
  checks.node = nodeMajor >= 22 ? 'ready' : 'missing';
  if (checks.node === 'missing') {
    next.push(recipes.node);
    emit(status);
    return 1;
  }

  const installer = join(root, 'runner-install.mjs');
  const installerArgs = values['repair-runner'] ? ['install', '--repair']
    : values['install-runner'] ? ['install'] : ['status'];
  const installerResult = existsSync(installer)
    ? jsonOutput(execute(process.execPath, [installer, ...installerArgs],
      installerArgs[0] === 'install' ? INSTALL_TIMEOUT : CHECK_TIMEOUT))
    : null;
  checks.runner = installerResult?.status === 'ready' && typeof installerResult.entrypoint === 'string'
    ? 'ready'
    : code(installerResult?.code, existsSync(installer) ? 'RUNNER_NOT_READY' : 'INSTALLER_UNAVAILABLE');
  if (checks.runner !== 'ready') {
    next.push(checks.runner === 'INSTALLER_UNAVAILABLE' || checks.runner === 'TRUST_NOT_CONFIGURED'
      ? 'Откройте официальный пакет Postimly, указанный в MCP workflow для Reels.'
      : 'После согласия запустите ту же команду с --install-runner.');
  }

  const installed = checks.runner === 'ready';
  const doctor = () => {
    const result = execute(process.execPath, [installerResult.entrypoint, 'doctor', '--provider', provider, '--profile', client], DOCTOR_TIMEOUT, true);
    return jsonOutput(result);
  };
  let readiness = installed ? doctor() : null;
  if (installed && readiness?.status !== 'doctor') {
    checks.runner = 'RUNNER_EXECUTION_FAILED';
    next.push('Раннер установлен, но не запускается. После согласия повторите команду с --repair-runner для проверки подписи и повторной установки только раннера.');
    emit(status);
    return 1;
  }
  for (const executable of ['ffmpeg', 'ffprobe']) {
    if (installed) {
      checks[executable] = readiness?.dependencies?.[executable]?.ready === true ? 'ready' : 'missing';
    } else {
      checks[executable] = execute(executable, ['-version']).status === 0 ? 'ready' : 'missing';
    }
  }
  const ffmpegReady = checks.ffmpeg === 'ready' && checks.ffprobe === 'ready';
  if (!ffmpegReady) next.push(recipes.ffmpeg);

  if (provider === 'whisper') {
    const readWhisper = () => installed
      ? readiness?.dependencies?.whisper?.ready === true && readiness?.dependencies?.model?.ready === true
      : whisperAvailable(home, platform, execute);
    checks.whisper = readWhisper() ? 'ready' : 'missing';
    if (checks.whisper !== 'ready' && values['install-whisper'] && ffmpegReady) {
      const macBin = '/opt/homebrew/bin/whisper';
      const macModel = join(home, '.cache', 'whisper', 'small.pt');
      const customWhisper = process.env.POSTIMLY_WHISPER_BIN || process.env.POSTIMLY_WHISPER_MODEL_DIR;
      if (customWhisper || (platform === 'darwin' && (existsSync(macBin) || existsSync(macModel)))) {
        checks.whisper = 'EXISTING_WHISPER_NEEDS_REPAIR';
      } else {
        const error = installWhisper(home, platform, execute);
        if (!error && installed) readiness = doctor();
        checks.whisper = error ?? (readWhisper() ? 'ready' : 'WHISPER_UNAVAILABLE');
      }
    }
    if (checks.whisper === 'EXISTING_WHISPER_NEEDS_REPAIR') {
      next.push('Восстановите действующий Whisper и доступ к сохраненной модели small.pt, затем повторите проверку.');
    } else if (checks.whisper === 'PYTHON_REQUIRED') {
      next.push('Установите Python 3.11 с https://www.python.org/downloads/ и запустите команду снова.');
    } else if (checks.whisper !== 'ready') {
      next.push('После согласия запустите ту же команду с --install-whisper. Понадобятся Python 3.10–3.12 с venv и место для модели small.');
    }
  }

  if (installed) {
    checks.doctor = readiness?.status === 'doctor' && readiness.ready === true ? 'ready' : code(readiness?.code, 'DOCTOR_BLOCKED');
    checks.postimly = ['configured', 'saved', 'unknown', 'missing', 'invalid'].includes(readiness?.postimly?.status)
      ? readiness.postimly.status
      : 'unknown';
    const localAuthBlocked = ['missing', 'invalid'].includes(checks.postimly);
    if (checks.doctor === 'ready' && !localAuthBlocked && ffmpegReady &&
        (provider === 'elevenlabs' || checks.whisper === 'ready')) {
      status.status = 'ready';
      status.entrypoint = installerResult.entrypoint;
    }
    if (localAuthBlocked) next.push(`Проверьте локальное подключение Postimly: node setup.mjs --client ${client}.`);
    if (provider === 'elevenlabs' && readiness?.dependencies?.elevenlabs?.ready === false) {
      next.push('Для ключа транскрибации откройте node setup.mjs --client elevenlabs.');
    }
  }

  emit(status);
  return status.status === 'ready' ? 0 : 1;
}
