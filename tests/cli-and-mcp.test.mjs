import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import { parseWhisperStdout, formatOutput, formatSrt, formatVtt } from '../src/formatters.js';
import { discoverLocalRuntime, maskApiKey } from '../src/discovery.js';
import { transcribeCloud } from '../src/engines/cloud.js';
import { processWatchPass } from '../src/watch.js';
import { createMcpHandler, startMcpServer } from '../src/mcp.js';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('formatters parse whisper timestamps and emit valid SRT, VTT, and JSON', () => {
  const sample = [
    '[00:00:00.000 --> 00:00:02.500]   Hello from StarWhisper.',
    '[00:00:02.500 --> 00:00:05.125]   [BLANK_AUDIO]',
    '[00:00:05.125 --> 00:00:08.000]   Local speech to text works.'
  ].join('\n');

  const parsed = parseWhisperStdout(sample);
  assert.equal(parsed.text, 'Hello from StarWhisper. Local speech to text works.');
  assert.equal(parsed.segments.length, 2);

  const srt = formatSrt(parsed);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:02,500\nHello from StarWhisper\./);
  assert.match(srt, /2\n00:00:05,125 --> 00:00:08,000\nLocal speech to text works\./);

  const vtt = formatVtt(parsed);
  assert.match(vtt, /^WEBVTT\n\n00:00:00\.000 --> 00:00:02\.500/);

  const json = JSON.parse(formatOutput({ ...parsed, engine: 'local', model: 'ggml-base.bin' }, 'json'));
  assert.equal(json.engine, 'local');
  assert.equal(json.segments.length, 2);
});

test('discovery resolves custom env paths and masks API keys', () => {
  const dir = tmpDir('sw-cli-disc-');
  const fakeBin = path.join(dir, 'whisper-cli.exe');
  const fakeModel = path.join(dir, 'ggml-small.bin');
  fs.writeFileSync(fakeBin, 'stub');
  fs.writeFileSync(fakeModel, 'stub');

  try {
    const rt = discoverLocalRuntime({
      env: {
        STARWHISPER_WHISPER_BIN: fakeBin,
        STARWHISPER_MODEL_PATH: fakeModel,
        STARWHISPER_API_KEY: 'sw_live_1234567890abcdef'
      }
    });
    assert.equal(rt.localReady, true);
    assert.equal(rt.whisperBin, fakeBin);
    assert.equal(rt.modelPath, fakeModel);
    assert.equal(rt.cloudConfigured, true);
    assert.equal(rt.cloudKeyMasked, 'sw_live_...cdef');
    assert.equal(maskApiKey(''), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cloud engine posts bearer token and audio payload to /api/v1/transcribe and errors cleanly without key', async () => {
  const dir = tmpDir('sw-cli-cloud-');
  const wav = path.join(dir, 'clip.wav');
  fs.writeFileSync(wav, Buffer.from('RIFFdemoWAVEdata'));

  await assert.rejects(
    () => transcribeCloud({ inputPath: wav, apiKey: '' }),
    /STARWHISPER_API_KEY is not set/
  );

  let receivedAuth = null;
  let receivedBody = null;
  const server = http.createServer((req, res) => {
    receivedAuth = req.headers.authorization;
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      receivedBody = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        text: 'Cloud transcript ok',
        duration: 4.2,
        language: 'en'
      }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const result = await transcribeCloud({
      inputPath: wav,
      apiKey: 'sw_live_test_token_9999',
      apiBaseUrl: `http://127.0.0.1:${port}`,
      language: 'en',
      prompt: 'StarWhisper'
    });
    assert.equal(receivedAuth, 'Bearer sw_live_test_token_9999');
    assert.equal(receivedBody.filename, 'clip.wav');
    assert.equal(receivedBody.prompt, 'StarWhisper');
    assert.equal(result.text, 'Cloud transcript ok');
    assert.equal(result.engine, 'cloud');
    assert.equal(result.duration, 4.2);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('watch pass transcribes new files once and deduplicates on subsequent passes', async () => {
  const dir = tmpDir('sw-cli-watch-');
  const outDir = path.join(dir, 'out');
  fs.writeFileSync(path.join(dir, 'call1.wav'), 'audio-bytes');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored');

  let calls = 0;
  const transcribeImpl = async ({ inputPath }) => {
    calls++;
    return {
      text: `Transcript for ${path.basename(inputPath)}`,
      segments: [{ start: 0, end: 2, text: `Transcript for ${path.basename(inputPath)}` }],
      duration: 2,
      engine: 'local',
      elapsedMs: 12
    };
  };

  try {
    const first = await processWatchPass({ dir, outDir, format: 'srt', transcribeImpl });
    assert.equal(first.length, 1);
    assert.equal(calls, 1);
    const srtContent = fs.readFileSync(path.join(outDir, 'call1.srt'), 'utf8');
    assert.match(srtContent, /Transcript for call1\.wav/);

    // Second pass with unchanged file must skip cleanly
    const second = await processWatchPass({ dir, outDir, format: 'srt', transcribeImpl });
    assert.equal(second.length, 0);
    assert.equal(calls, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP server handles initialize, tools/list, starwhisper_status, and transcribe_audio_file over stdio JSON-RPC', async () => {
  const handler = createMcpHandler({
    env: { STARWHISPER_API_KEY: 'sw_live_mcp_key_1234' },
    discoverImpl: () => ({
      whisperBin: '/bin/whisper-cli',
      ffmpegBin: '/bin/ffmpeg',
      modelPath: '/models/ggml-small.bin',
      modelName: 'ggml-small.bin',
      localReady: true,
      cloudConfigured: true,
      cloudKeyMasked: 'sw_live_...1234',
      apiBaseUrl: 'https://starwhisper.ai'
    }),
    transcribeFileImpl: async ({ inputPath, language }) => ({
      text: `Decoded ${path.basename(inputPath)} (${language})`,
      segments: [],
      engine: 'local',
      elapsedMs: 55
    })
  });

  const init = await handler({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.equal(init.result.serverInfo.name, 'starwhisper-mcp');

  const list = await handler({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = list.result.tools.map((t) => t.name);
  assert.deepEqual(names, ['starwhisper_status', 'transcribe_audio_file', 'transcribe_audio_base64']);

  const statusCall = await handler({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'starwhisper_status', arguments: {} } });
  const statusPayload = JSON.parse(statusCall.result.content[0].text);
  assert.equal(statusPayload.localReady, true);
  assert.equal(statusPayload.cloudKeyMasked, 'sw_live_...1234');

  const txCall = await handler({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'transcribe_audio_file', arguments: { path: 'meeting.wav', language: 'de' } }
  });
  assert.equal(txCall.result.content[0].text, 'Decoded meeting.wav (de)');

  // Verify live stdio framing on PassThrough streams
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  output.on('data', (chunk) => lines.push(chunk.toString('utf8')));
  const rl = startMcpServer({ input, output, env: {} });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }) + '\n');
  await new Promise((r) => setTimeout(r, 40));
  rl.close();
  const parsedOut = JSON.parse(lines.join('').trim());
  assert.equal(parsedOut.id, 9);
  assert.deepEqual(parsedOut.result, {});
});
