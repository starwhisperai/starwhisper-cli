/**
 * Parse whisper.cpp timestamped stdout lines:
 *   [00:00:00.000 --> 00:00:03.420]   Hello world
 */
export function parseWhisperStdout(stdout = '') {
  const lines = String(stdout || '').replace(/\r\n/g, '\n').split('\n');
  const segments = [];
  const plainParts = [];
  const lineRe = /^\[(\d{2}):(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})\.(\d{3})\]\s*(.*)$/;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(lineRe);
    if (m) {
      const startSec = toSec(m[1], m[2], m[3], m[4]);
      const endSec = toSec(m[5], m[6], m[7], m[8]);
      const text = m[9].trim();
      if (text && !/^\[BLANK_AUDIO\]$/i.test(text)) {
        segments.push({ start: startSec, end: endSec, text });
        plainParts.push(text);
      }
    } else if (!/^\[BLANK_AUDIO\]$/i.test(line)) {
      plainParts.push(line);
    }
  }

  return {
    text: plainParts.join(' ').replace(/\s+/g, ' ').trim(),
    segments
  };
}

function toSec(h, m, s, ms) {
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
}

function formatTimestamp(seconds, sep) {
  const safe = Math.max(0, Number(seconds) || 0);
  const totalMs = Math.round(safe * 1000);
  const hours = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`;
}

function normalizeSegments(result) {
  if (Array.isArray(result.segments) && result.segments.length > 0) {
    return result.segments;
  }
  const text = String(result.text || '').trim();
  if (!text) return [];
  const end = Math.max(1, Number(result.duration) || 5);
  return [{ start: 0, end, text }];
}

export function formatSrt(result) {
  const segments = normalizeSegments(result);
  return segments
    .map((seg, i) => `${i + 1}\n${formatTimestamp(seg.start, ',')} --> ${formatTimestamp(seg.end, ',')}\n${seg.text}`)
    .join('\n\n') + (segments.length ? '\n' : '');
}

export function formatVtt(result) {
  const segments = normalizeSegments(result);
  const body = segments
    .map((seg) => `${formatTimestamp(seg.start, '.')} --> ${formatTimestamp(seg.end, '.')}\n${seg.text}`)
    .join('\n\n');
  return `WEBVTT\n\n${body}${body ? '\n' : ''}`;
}

export function formatOutput(result, format = 'txt') {
  const fmt = String(format || 'txt').toLowerCase();
  if (fmt === 'json') {
    return JSON.stringify({
      text: result.text || '',
      engine: result.engine || 'unknown',
      model: result.model || null,
      language: result.language || null,
      duration: result.duration ?? null,
      elapsed_ms: result.elapsedMs ?? null,
      segments: result.segments || []
    }, null, 2) + '\n';
  }
  if (fmt === 'srt') return formatSrt(result);
  if (fmt === 'vtt') return formatVtt(result);
  return `${String(result.text || '').trim()}\n`;
}
