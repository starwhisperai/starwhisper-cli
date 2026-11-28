#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { discoverLocalRuntime } from '../src/discovery.js';
import { formatOutput } from '../src/formatters.js';
import { transcribeFile } from '../src/transcribe.js';
import { watchDirectory } from '../src/watch.js';
import { startMcpServer } from '../src/mcp.js';

const VERSION = '0.1.1';

function printHelp() {
  process.stdout.write(`starwhisper-cli v${VERSION}
Local-first speech-to-text CLI, folder watcher, and MCP server.
Cloud processing is strictly opt-in (--cloud or --fallback-cloud).

Usage:
  starwhisper transcribe <file> [options]
  starwhisper watch <dir> [options]
  starwhisper mcp
  starwhisper doctor

Options:
  --format <txt|json|srt|vtt>   Output format (default: txt)
  --lang <code>                 Language code (e.g. en, de, fr) or auto
  --engine <local|cloud|auto>   Execution engine (default: local)
  --cloud                       Explicitly use StarWhisper Cloud API (--engine cloud)
  --fallback-cloud              Explicitly opt in to Cloud API fallback if local is missing/fails
  --model <name-or-path>        Local model name (tiny|base|small|medium|large-v3-turbo) or file path
  --prompt <text>               Vocabulary/domain hint (max 244 chars)
  --out <path>                  Output file (transcribe) or directory (watch)
  --once                        Run one scan pass and exit (watch)
  --poll-ms <ms>                Poll interval for watch (default: 3000)
  -h, --help                    Show this help
  -v, --version                 Show version

Environment:
  STARWHISPER_API_KEY           Pro API key for --cloud (https://starwhisper.ai/dashboard.html?ref=cli)
  STARWHISPER_WHISPER_BIN       Optional custom whisper-cli executable path
  STARWHISPER_MODEL_PATH        Optional custom ggml-*.bin model path
  STARWHISPER_FFMPEG_BIN        Optional custom ffmpeg path
`);
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { flags.help = true; continue; }
    if (arg === '-v' || arg === '--version') { flags.version = true; continue; }
    if (arg === '--cloud') { flags.engine = 'cloud'; continue; }
    if (arg === '--fallback-cloud') { flags.fallbackCloud = true; continue; }
    if (arg === '--once') { flags.once = true; continue; }
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
      continue;
    }
    positional.push(arg);
  }
  return { command: positional[0] || '', target: positional[1] || '', flags };
}

async function main() {
  const { command, target, flags } = parseArgs(process.argv.slice(2));

  if (flags.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (flags.help || !command) {
    printHelp();
    return;
  }

  if (command === 'doctor') {
    const runtime = discoverLocalRuntime({ model: flags.model || null });
    process.stdout.write(JSON.stringify(runtime, null, 2) + '\n');
    return;
  }

  if (command === 'mcp') {
    startMcpServer();
    return;
  }

  if (command === 'transcribe') {
    if (!target) {
      process.stderr.write('Error: Missing input file path. Run "starwhisper --help".\n');
      process.exitCode = 1;
      return;
    }
    const result = await transcribeFile({
      inputPath: target,
      engine: flags.engine || 'local',
      language: flags.lang || 'auto',
      prompt: flags.prompt || '',
      model: flags.model || null,
      fallbackCloud: Boolean(flags.fallbackCloud)
    });
    const rendered = formatOutput(result, flags.format || 'txt');
    if (flags.out) {
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
      fs.writeFileSync(flags.out, rendered, 'utf8');
      process.stderr.write(`Wrote ${flags.out} (${result.engine}, ${result.elapsedMs}ms)\n`);
    } else {
      process.stdout.write(rendered);
    }
    return;
  }

  if (command === 'watch') {
    if (!target) {
      process.stderr.write('Error: Missing folder path to watch. Run "starwhisper --help".\n');
      process.exitCode = 1;
      return;
    }
    await watchDirectory({
      dir: target,
      outDir: flags.out || target,
      format: flags.format || 'txt',
      language: flags.lang || 'auto',
      engine: flags.engine || 'local',
      prompt: flags.prompt || '',
      model: flags.model || null,
      fallbackCloud: Boolean(flags.fallbackCloud),
      once: Boolean(flags.once),
      pollMs: flags['poll-ms'] ? Number(flags['poll-ms']) : 3000,
      onResult: ({ inputPath, outPath, result }) => {
        process.stderr.write(`[ok] ${path.basename(inputPath)} -> ${path.basename(outPath)} (${result.engine}, ${result.elapsedMs}ms)\n`);
      },
      onError: ({ inputPath, error }) => {
        process.stderr.write(`[err] ${path.basename(inputPath)}: ${error.message}\n`);
      }
    });
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`Error: ${err.message || err}\n`);
  process.exitCode = 1;
});
