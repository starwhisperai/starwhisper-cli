import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseWhisperStdout } from '../formatters.js';

function runProcess(exe, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...options
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function ensureWav(inputPath, ffmpegBin) {
  if (inputPath.toLowerCase().endsWith('.wav')) {
    return { wavPath: inputPath, cleanup: () => {} };
  }
  if (!ffmpegBin) {
    throw new Error(
      `Cannot convert ${path.basename(inputPath)} to WAV because ffmpeg was not found. Install ffmpeg or pass --cloud.`
    );
  }
  const tmpWav = path.join(os.tmpdir(), `starwhisper-cli-${Date.now()}-${Math.random().toString(16).slice(2)}.wav`);
  const res = await runProcess(ffmpegBin, [
    '-y',
    '-i', inputPath,
    '-ar', '16000',
    '-ac', '1',
    '-c:a', 'pcm_s16le',
    tmpWav
  ]);
  if (res.code !== 0 || !fs.existsSync(tmpWav)) {
    try { fs.unlinkSync(tmpWav); } catch (_) {}
    throw new Error(`ffmpeg conversion failed (exit ${res.code}): ${res.stderr.slice(-200)}`);
  }
  return {
    wavPath: tmpWav,
    cleanup: () => { try { fs.unlinkSync(tmpWav); } catch (_) {} }
  };
}

export async function transcribeLocal({
  inputPath,
  runtime,
  language = 'auto',
  prompt = '',
  threads = Math.max(1, Math.min(8, os.cpus().length - 1))
}) {
  if (!runtime?.whisperBin || !runtime?.modelPath) {
    throw new Error(
      'Local engine or model not found. Install StarWhisper (https://starwhisper.ai/?ref=cli), set STARWHISPER_WHISPER_BIN and STARWHISPER_MODEL_PATH, or run with --cloud.'
    );
  }

  const startedAt = Date.now();
  const { wavPath, cleanup } = await ensureWav(inputPath, runtime.ffmpegBin);
  try {
    const binDir = path.dirname(runtime.whisperBin);
    const sep = process.platform === 'win32' ? ';' : ':';
    const env = {
      ...process.env,
      PATH: `${binDir}${sep}${process.env.PATH || ''}`
    };

    const args = [
      '-m', runtime.modelPath,
      '-t', String(threads),
      '-l', language || 'auto',
      '--no-prints'
    ];
    if (prompt && prompt.trim()) {
      args.push('--prompt', prompt.trim().slice(0, 244));
    }
    args.push(wavPath);

    const res = await runProcess(runtime.whisperBin, args, { cwd: binDir, env });
    if (res.code !== 0) {
      throw new Error(`whisper-cli failed with exit code ${res.code}: ${res.stderr.slice(-240)}`);
    }

    const parsed = parseWhisperStdout(res.stdout);
    const lastSeg = parsed.segments[parsed.segments.length - 1];
    return {
      text: parsed.text,
      segments: parsed.segments,
      duration: lastSeg ? lastSeg.end : null,
      language: language || 'auto',
      model: runtime.modelName,
      engine: 'local',
      elapsedMs: Date.now() - startedAt
    };
  } finally {
    cleanup();
  }
}
