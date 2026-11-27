import fs from 'node:fs';
import path from 'node:path';

const MAX_CLOUD_BYTES = 18 * 1024 * 1024;

export async function transcribeCloud({
  inputPath = null,
  audioBuffer = null,
  filename = 'audio.wav',
  apiKey,
  apiBaseUrl = 'https://starwhisper.ai',
  language = 'auto',
  prompt = '',
  model = 'whisper-1',
  fetchImpl = globalThis.fetch
}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error(
      'STARWHISPER_API_KEY is not set. Create a Pro API key at https://starwhisper.ai/dashboard.html?ref=cli and set STARWHISPER_API_KEY in your environment.'
    );
  }

  let buffer = audioBuffer;
  let resolvedName = filename;
  if (!buffer) {
    if (!inputPath || !fs.existsSync(inputPath)) {
      throw new Error(`Input file not found: ${inputPath}`);
    }
    const stat = fs.statSync(inputPath);
    if (stat.size > MAX_CLOUD_BYTES) {
      throw new Error(
        `File exceeds the 18 MB single-request cloud limit (${(stat.size / (1024 * 1024)).toFixed(1)} MB). Downsample to 16 kHz mono WAV/MP3 with ffmpeg first.`
      );
    }
    buffer = fs.readFileSync(inputPath);
    resolvedName = path.basename(inputPath);
  } else if (buffer.length > MAX_CLOUD_BYTES) {
    throw new Error(`Audio buffer exceeds the 18 MB single-request cloud limit.`);
  }

  const startedAt = Date.now();
  const endpoint = `${String(apiBaseUrl).replace(/\/+$/, '')}/api/v1/transcribe`;
  const payload = {
    audio: buffer.toString('base64'),
    filename: resolvedName,
    model,
    language: language || 'auto'
  };
  if (prompt && prompt.trim()) {
    payload.prompt = prompt.trim().slice(0, 244);
  }

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${key}`,
      'Content-Type': 'application/json',
      'User-Agent': 'starwhisper-cli/0.1.0'
    },
    body: JSON.stringify(payload)
  });

  let data = null;
  try {
    data = await response.json();
  } catch (_) {
    data = null;
  }

  if (!response.ok) {
    const msg = data?.message || data?.error || `HTTP ${response.status}`;
    throw new Error(`StarWhisper Cloud API error (${response.status}): ${msg}`);
  }

  return {
    text: String(data?.text || '').trim(),
    segments: Array.isArray(data?.segments) ? data.segments : [],
    duration: data?.duration ?? null,
    language: data?.language || language || 'auto',
    model: data?.model || model,
    engine: 'cloud',
    usage: data?.usage || null,
    elapsedMs: Date.now() - startedAt
  };
}
