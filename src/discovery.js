import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const MODEL_PRIORITY = [
  'ggml-large-v3-turbo.bin',
  'ggml-medium.bin',
  'ggml-small.bin',
  'ggml-base.bin',
  'ggml-tiny.bin'
];

function findOnPath(names, platform = process.platform) {
  const cmd = platform === 'win32' ? 'where' : 'which';
  for (const name of names) {
    try {
      const res = spawnSync(cmd, [name], { encoding: 'utf8', windowsHide: true, timeout: 2500 });
      if (res.status === 0 && res.stdout) {
        const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        if (first && fs.existsSync(first)) return first;
      }
    } catch (_) { /* continue */ }
  }
  return null;
}

function firstExisting(candidates) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

export function maskApiKey(key) {
  const raw = String(key || '').trim();
  if (!raw) return null;
  if (raw.length <= 10) return '****';
  return `${raw.slice(0, 8)}...${raw.slice(-4)}`;
}

export function discoverLocalRuntime({ env = process.env, platform = process.platform, model = null } = {}) {
  const home = os.homedir();
  const localAppData = env.LOCALAPPDATA || (platform === 'win32' ? path.join(home, 'AppData', 'Local') : '');
  const appData = env.APPDATA || (platform === 'win32' ? path.join(home, 'AppData', 'Roaming') : '');

  const cliExeName = platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  const ffmpegExeName = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

  const binCandidates = [env.STARWHISPER_WHISPER_BIN];
  if (platform === 'win32') {
    const installBin = path.join(localAppData, 'Programs', 'StarWhisper', 'resources', 'bin');
    binCandidates.push(
      path.join(installBin, 'vulkan', cliExeName),
      path.join(installBin, 'cpu-simd', cliExeName),
      path.join(installBin, 'cpu', cliExeName),
      path.join(installBin, cliExeName),
      path.join(appData, 'StarWhisper', 'engine-binaries', cliExeName),
      path.join(installBin, 'cpu-compat', cliExeName)
    );
  } else if (platform === 'darwin') {
    binCandidates.push(
      '/Applications/StarWhisper.app/Contents/Resources/bin/whisper-cli',
      '/opt/homebrew/bin/whisper-cli',
      '/usr/local/bin/whisper-cli'
    );
  }
  const whisperBin = firstExisting(binCandidates) || findOnPath([cliExeName, 'whisper-cpp'], platform);

  const ffmpegCandidates = [env.STARWHISPER_FFMPEG_BIN];
  if (platform === 'win32') {
    ffmpegCandidates.push(
      path.join(localAppData, 'Programs', 'StarWhisper', 'resources', 'ffmpeg', ffmpegExeName),
      path.join(appData, 'StarWhisper', 'ffmpeg', ffmpegExeName)
    );
  } else if (platform === 'darwin') {
    ffmpegCandidates.push(
      '/Applications/StarWhisper.app/Contents/Resources/ffmpeg/ffmpeg',
      '/opt/homebrew/bin/ffmpeg'
    );
  }
  const ffmpegBin = firstExisting(ffmpegCandidates) || findOnPath([ffmpegExeName], platform);

  const modelDirs = [];
  if (platform === 'win32') {
    modelDirs.push(
      path.join(appData, 'StarWhisper', 'models'),
      path.join(localAppData, 'Programs', 'StarWhisper', 'resources', 'models')
    );
  } else if (platform === 'darwin') {
    modelDirs.push(
      path.join(home, 'Library', 'Application Support', 'StarWhisper', 'models'),
      '/Applications/StarWhisper.app/Contents/Resources/models'
    );
  }
  modelDirs.push(path.join(home, '.cache', 'starwhisper', 'models'));

  let modelPath = null;
  if (model && fs.existsSync(model)) {
    modelPath = path.resolve(model);
  } else if (!model && env.STARWHISPER_MODEL_PATH && fs.existsSync(env.STARWHISPER_MODEL_PATH)) {
    modelPath = path.resolve(env.STARWHISPER_MODEL_PATH);
  } else {
    const requestedFile = model ? (model.endsWith('.bin') ? model : `ggml-${model}.bin`) : null;
    const orderedFiles = requestedFile ? [requestedFile] : MODEL_PRIORITY;
    for (const fileName of orderedFiles) {
      for (const dir of modelDirs) {
        const candidate = path.join(dir, fileName);
        if (fs.existsSync(candidate)) {
          modelPath = candidate;
          break;
        }
      }
      if (modelPath) break;
    }
  }

  const apiKey = String(env.STARWHISPER_API_KEY || '').trim() || null;
  const apiBaseUrl = String(env.STARWHISPER_API_URL || 'https://starwhisper.ai').replace(/\/+$/, '');

  return {
    whisperBin,
    ffmpegBin,
    modelPath,
    modelName: modelPath ? path.basename(modelPath) : null,
    localReady: Boolean(whisperBin && modelPath),
    cloudConfigured: Boolean(apiKey),
    cloudKeyMasked: maskApiKey(apiKey),
    apiBaseUrl
  };
}
