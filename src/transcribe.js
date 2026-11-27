import fs from 'node:fs';
import path from 'node:path';
import { discoverLocalRuntime } from './discovery.js';
import { transcribeLocal } from './engines/local.js';
import { transcribeCloud } from './engines/cloud.js';

export async function transcribeFile({
  inputPath,
  engine = 'auto',
  language = 'auto',
  prompt = '',
  model = null,
  fallbackCloud = false,
  env = process.env,
  fetchImpl = globalThis.fetch
}) {
  const absPath = path.resolve(inputPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Audio file not found: ${absPath}`);
  }

  const runtime = discoverLocalRuntime({ env, model });
  const mode = String(engine || 'auto').toLowerCase();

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
    return await transcribeLocal({
      inputPath: absPath,
      runtime,
      language,
      prompt
    });
  }

  // auto mode: local first when installed, cloud when API key is present
  if (runtime.localReady) {
    try {
      return await transcribeLocal({
        inputPath: absPath,
        runtime,
        language,
        prompt
      });
    } catch (localErr) {
      if (fallbackCloud && runtime.cloudConfigured) {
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

  if (runtime.cloudConfigured) {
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
    'No local Whisper engine/model detected and STARWHISPER_API_KEY is not set. Install StarWhisper desktop (https://starwhisper.ai/?ref=cli), set STARWHISPER_WHISPER_BIN + STARWHISPER_MODEL_PATH, or pass --cloud with a Pro API key.'
  );
}
