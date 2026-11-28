import readline from 'node:readline';
import { discoverLocalRuntime } from './discovery.js';
import { formatOutput } from './formatters.js';
import { transcribeFile } from './transcribe.js';
import { transcribeCloud } from './engines/cloud.js';

const SERVER_INFO = {
  name: 'starwhisper-mcp',
  version: '0.1.1'
};

const TOOLS = [
  {
    name: 'starwhisper_status',
    description: 'Inspect detected local StarWhisper/whisper.cpp binaries, models, ffmpeg, and Cloud API configuration.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'transcribe_audio_file',
    description: 'Transcribe a local audio or video file (WAV, MP3, MP4, M4A, WebM, OGG, FLAC). Strictly local-only by default; pass engine="cloud" or fallback_cloud=true to opt into StarWhisper Cloud API.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Absolute or relative path to the audio/video file.' },
        language: { type: 'string', description: 'ISO-639-1 language code (e.g. en, de, fr) or auto.', default: 'auto' },
        format: { type: 'string', enum: ['txt', 'json', 'srt', 'vtt'], default: 'txt' },
        engine: { type: 'string', enum: ['local', 'cloud', 'auto'], default: 'local' },
        fallback_cloud: { type: 'boolean', description: 'Explicitly allow falling back to StarWhisper Cloud API if local transcription is unavailable or fails (default: false).', default: false },
        prompt: { type: 'string', description: 'Optional vocabulary or context prompt (max 244 chars).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'transcribe_audio_base64',
    description: 'Transcribe base64-encoded audio bytes using StarWhisper Cloud API (requires STARWHISPER_API_KEY).',
    inputSchema: {
      type: 'object',
      required: ['audio_base64'],
      properties: {
        audio_base64: { type: 'string', description: 'Base64-encoded WAV/MP3/WebM audio payload (max 18 MB raw).' },
        filename: { type: 'string', description: 'Original filename hint.', default: 'clip.wav' },
        language: { type: 'string', default: 'auto' },
        prompt: { type: 'string' }
      },
      additionalProperties: false
    }
  }
];

export function createMcpHandler({
  env = process.env,
  transcribeFileImpl = transcribeFile,
  transcribeCloudImpl = transcribeCloud,
  discoverImpl = discoverLocalRuntime
} = {}) {
  return async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const { id, method, params } = msg;

    // Notifications (no id) get no JSON-RPC response
    if (id === undefined || id === null) {
      return null;
    }

    try {
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO
          }
        };
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      }

      if (method === 'tools/call') {
        const toolName = params?.name;
        const args = params?.arguments || {};

        if (toolName === 'starwhisper_status') {
          const status = discoverImpl({ env });
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(status, null, 2) }]
            }
          };
        }

        if (toolName === 'transcribe_audio_file') {
          if (!args.path || typeof args.path !== 'string') {
            return {
              jsonrpc: '2.0',
              id,
              result: {
                isError: true,
                content: [{ type: 'text', text: 'Missing required argument: path' }]
              }
            };
          }
          const result = await transcribeFileImpl({
            inputPath: args.path,
            language: args.language || 'auto',
            engine: args.engine || 'local',
            prompt: args.prompt || '',
            fallbackCloud: args.fallback_cloud === true,
            env
          });
          const formatted = formatOutput(result, args.format || 'txt').trim();
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: formatted }]
            }
          };
        }

        if (toolName === 'transcribe_audio_base64') {
          if (!args.audio_base64 || typeof args.audio_base64 !== 'string') {
            return {
              jsonrpc: '2.0',
              id,
              result: {
                isError: true,
                content: [{ type: 'text', text: 'Missing required argument: audio_base64' }]
              }
            };
          }
          const runtime = discoverImpl({ env });
          const result = await transcribeCloudImpl({
            audioBuffer: Buffer.from(args.audio_base64, 'base64'),
            filename: args.filename || 'clip.wav',
            apiKey: env.STARWHISPER_API_KEY,
            apiBaseUrl: runtime.apiBaseUrl,
            language: args.language || 'auto',
            prompt: args.prompt || ''
          });
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: result.text }]
            }
          };
        }

        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` }
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` }
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err.message || String(err) }]
        }
      };
    }
  };
}

export function startMcpServer({ input = process.stdin, output = process.stdout, env = process.env } = {}) {
  const handleMessage = createMcpHandler({ env });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (_) {
      output.write(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' }
      }) + '\n');
      return;
    }
    const response = await handleMessage(parsed);
    if (response) {
      output.write(JSON.stringify(response) + '\n');
    }
  });

  return rl;
}
