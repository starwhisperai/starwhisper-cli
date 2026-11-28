import fs from 'node:fs';
import path from 'node:path';
import { formatOutput } from './formatters.js';
import { transcribeFile } from './transcribe.js';

export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  '.wav', '.mp3', '.m4a', '.mp4', '.webm', '.ogg', '.flac', '.mkv', '.mov', '.aac'
]);

function readState(statePath) {
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch (_) {
    return { processed: {} };
  }
}

function writeState(statePath, state) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

export async function processWatchPass({
  dir,
  outDir = dir,
  format = 'txt',
  language = 'auto',
  engine = 'local',
  prompt = '',
  model = null,
  fallbackCloud = false,
  stateFile = path.join(outDir, '.starwhisper-watch-state.json'),
  transcribeImpl = transcribeFile,
  onResult = () => {},
  onError = () => {}
}) {
  const absDir = path.resolve(dir);
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });
  const state = readState(stateFile);
  if (!state.processed || typeof state.processed !== 'object') state.processed = {};

  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  const handled = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) continue;

    const fullPath = path.join(absDir, entry.name);
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch (_) {
      continue;
    }
    if (stat.size <= 0) continue;

    const fingerprint = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
    if (state.processed[entry.name] === fingerprint) continue;

    try {
      const result = await transcribeImpl({
        inputPath: fullPath,
        engine,
        language,
        prompt,
        model,
        fallbackCloud
      });
      const base = path.basename(entry.name, ext);
      const outExt = ['json', 'srt', 'vtt'].includes(format) ? format : 'txt';
      const outPath = path.join(absOut, `${base}.${outExt}`);
      fs.writeFileSync(outPath, formatOutput(result, outExt), 'utf8');
      state.processed[entry.name] = fingerprint;
      writeState(stateFile, state);
      handled.push({ inputPath: fullPath, outPath, result });
      onResult({ inputPath: fullPath, outPath, result });
    } catch (err) {
      onError({ inputPath: fullPath, error: err });
    }
  }

  return handled;
}

export async function watchDirectory(options) {
  const pollMs = Math.max(500, Number(options.pollMs) || 3000);
  const signal = options.signal || null;

  await processWatchPass(options);
  if (options.once) return;

  await new Promise((resolve) => {
    const timer = setInterval(async () => {
      if (signal?.aborted) {
        clearInterval(timer);
        resolve();
        return;
      }
      await processWatchPass(options);
    }, pollMs);

    if (signal) {
      signal.addEventListener('abort', () => {
        clearInterval(timer);
        resolve();
      }, { once: true });
    }
  });
}
