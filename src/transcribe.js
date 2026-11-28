import fs from 'node:fs';
import path from 'node:path';
import { discoverLocalRuntime } from './discovery.js';
import { transcribeLocal } from './engines/local.js';
import { transcribeCloud } from './engines/cloud.js';

export async function transcribeFile({
  inputPath,
  engine = 'local',
  language = 'auto',
  prompt = '',
  model = null,
  fallbackCloud = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  discoverImpl = discoverLocalRuntime
}) {
  const absPath = path.resolve(inputPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Audio file not found: ${absPath}`);
  }

  const runtime = discoverImpl({ env, model });
  const mode = String(engine || 'local').toLowerCase();

  // Cloud transcription is strictly opt-in: audio never leaves the machine
  // unless the caller explicitly passes engine='cloud' or fallbackCloud=true.
  if (mode === 'cloud') {
    return await transcribeCloud({
      inputPath: absPath,
      apiKey: env.STARWHISPER_API_KEY,
      apiBaseUrl: runtime.apiBaseUrl,
      language,
      prompt,
      fetchImpl
    });
  }

  if (mode === 'local') {
    if (runtime.localReady) {
      try {
        return await transcribeLocal({
          inputPath: absPath,
          runtime,
          language,
          prompt
        });
      } catch (localErr) {
        if (fallbackCloud === true && runtime.cloudConfigured) {
          return await transcribeCloud({
            inputPath: absPath,
            apiKey: env.STARWHISPER_API_KEY,
            apiBaseUrl: runtime.apiBaseUrl,
            language,
            prompt,
            fetchImpl
          });
        }
        throw localErr;
      }
    }
    if (fallbackCloud === true && runtime.cloudConfigured) {
      return await transcribeCloud({
        inputPath: absPath,
        apiKey: env.STARWHISPER_API_KEY,
        apiBaseUrl: runtime.apiBaseUrl,
        language,
        prompt,
        fetchImpl
      });
    }
    throw new Error(
      'Local Whisper engine or model not found. Install StarWhisper desktop (https://starwhisper.ai/?ref=cli), set STARWHISPER_WHISPER_BIN + STARWHISPER_MODEL_PATH, or explicitly opt into cloud processing with --cloud or --fallback-cloud.'
    );
  }

  // Explicit --engine auto: still local-first, and only sends audio to cloud
  // when fallbackCloud=true is explicitly passed alongside STARWHISPER_API_KEY.
  if (runtime.localReady) {
    try {
      return await transcribeLocal({
        inputPath: absPath,
        runtime,
        language,
        prompt
      });
    } catch (localErr) {
      if (fallbackCloud === true && runtime.cloudConfigured) {
        return await transcribeCloud({
          inputPath: absPath,
          apiKey: env.STARWHISPER_API_KEY,
          apiBaseUrl: runtime.apiBaseUrl,
          language,
          prompt,
          fetchImpl
        });
      }
      throw localErr;
    }
  }

  if (fallbackCloud === true && runtime.cloudConfigured) {
    return await transcribeCloud({
      inputPath: absPath,
      apiKey: env.STARWHISPER_API_KEY,
      apiBaseUrl: runtime.apiBaseUrl,
      language,
      prompt,
      fetchImpl
    });
  }

  throw new Error(
    'No local Whisper engine/model detected and cloud fallback is disabled by default. Install StarWhisper desktop (https://starwhisper.ai/?ref=cli), set STARWHISPER_WHISPER_BIN + STARWHISPER_MODEL_PATH, or explicitly opt in with --cloud or --fallback-cloud.'
  );
}
