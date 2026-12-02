import { createServer } from 'node:http';
import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL } from 'node:url';

const ROUTES = new Set(['reset', 'preview', 'confirmation', 'api', 'other']);
const FIELDS = new Set(['event', 'route', 'duration_seconds', 'status', 'active_permits', 'capacity_rejected', 'timed_out', 'failed']);
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

export function jsonStream(consume, maxBytes = 1024 * 1024) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('INVALID_INPUT_LIMIT');
  const decoder = new StringDecoder('utf8');
  let frame = '';
  let bytes = 0;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let noise = false;
  let closed = false;

  function accept(text) {
    for (const character of text) {
      if (depth === 0) {
        if (character === '\n') noise = false;
        if (noise || /\s/.test(character)) continue;
        if (character !== '{' && character !== '[') { noise = true; continue; }
      }
      bytes += Buffer.byteLength(character);
      if (bytes > maxBytes) {
        frame = '';
        bytes = 0;
        closed = true;
        throw new Error('INPUT_LIMIT');
      }
      frame += character;
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') quoted = false;
      } else if (character === '"') quoted = true;
      else if (character === '{' || character === '[') depth++;
      else if (character === '}' || character === ']') depth--;
      if (depth === 0) {
        let value;
        try { value = JSON.parse(frame); } catch {}
        frame = '';
        bytes = 0;
        quoted = false;
        escaped = false;
        if (value !== undefined) consume(value);
      }
    }
  }

  return {
    push(chunk) {
      if (closed) throw new Error('INPUT_CLOSED');
      accept(decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    },
    end() {
      decoder.end();
      frame = '';
      bytes = 0;
      closed = true;
    },
    get bufferedBytes() { return bytes; },
  };
}

function validMetric(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === FIELDS.size && Object.keys(value).every(key => FIELDS.has(key))
    && value.event === 'campus.metrics' && ROUTES.has(value.route)
    && Number.isFinite(value.duration_seconds) && value.duration_seconds >= 0
    && Number.isInteger(value.status) && (value.status === 0 || (value.status >= 100 && value.status <= 599))
    && Number.isInteger(value.active_permits) && value.active_permits >= 0 && value.active_permits <= 4
    && [value.capacity_rejected, value.timed_out, value.failed].every(flag => flag === 0 || flag === 1);
}

export function edgeMetrics(now = Date.now) {
  const series = new Map();
  let active = 0;
  let lastEvent = 0;
  let connected = 0;

  function record(value) {
    if (!validMetric(value)) return;
    const statusClass = value.status === 0 ? 'exception' : `${Math.floor(value.status / 100)}xx`;
    const key = `${value.route}:${statusClass}`;
    const current = series.get(key) ?? { route: value.route, statusClass, requests: 0,
      failures: 0, capacity: 0, timeouts: 0, duration: 0, buckets: BUCKETS.map(() => 0) };
    if (!Number.isFinite(current.duration + value.duration_seconds)) return;
    current.requests++;
    current.failures += value.failed;
    current.capacity += value.capacity_rejected;
    current.timeouts += value.timed_out;
    current.duration += value.duration_seconds;
    BUCKETS.forEach((boundary, index) => { if (value.duration_seconds <= boundary) current.buckets[index]++; });
    series.set(key, current);
    active = value.active_permits;
    lastEvent = now() / 1000;
  }

  function envelope(value) {
    if (!value || typeof value !== 'object') return;
    if (value.event === 'campus.metrics') { record(value); return; }
    if (!Array.isArray(value.logs)) return;
    for (const log of value.logs) {
      if (!Array.isArray(log?.message)) continue;
      for (const message of log.message) {
        if (typeof message !== 'string') continue;
        let candidate;
        try { candidate = JSON.parse(message); } catch { continue; }
        record(candidate);
      }
    }
  }

  return {
    consume(value) {
      if (Array.isArray(value)) value.forEach(envelope);
      else envelope(value);
    },
    setConnected(value) { connected = Number(Boolean(value)); },
    render() {
      const lines = [];
      for (const [name, field] of [
        ['requests', 'requests'], ['failures', 'failures'], ['capacity_rejections', 'capacity'], ['timeouts', 'timeouts'],
      ]) {
        lines.push(`# TYPE campus_edge_${name}_total counter`);
        for (const value of series.values()) {
          lines.push(`campus_edge_${name}_total{route="${value.route}",status_class="${value.statusClass}"} ${value[field]}`);
        }
      }
      lines.push('# TYPE campus_edge_request_duration_seconds histogram');
      for (const value of series.values()) {
        const labels = `route="${value.route}",status_class="${value.statusClass}"`;
        BUCKETS.forEach((boundary, index) => lines.push(`campus_edge_request_duration_seconds_bucket{${labels},le="${boundary}"} ${value.buckets[index]}`));
        lines.push(`campus_edge_request_duration_seconds_bucket{${labels},le="+Inf"} ${value.requests}`);
        lines.push(`campus_edge_request_duration_seconds_sum{${labels}} ${value.duration}`);
        lines.push(`campus_edge_request_duration_seconds_count{${labels}} ${value.requests}`);
      }
      lines.push('# HELP campus_edge_active_permits Last observed completion occupancy of one isolate; not global occupancy.');
      for (const [name, value] of [
        ['active_permits', active], ['last_event_timestamp_seconds', lastEvent], ['stdin_connected', connected],
      ]) lines.push(`# TYPE campus_edge_${name} gauge`, `campus_edge_${name} ${value}`);
      return lines.join('\n') + '\n';
    },
  };
}

export async function startEdgeMetrics({ input = process.stdin, port = 9401, maxBytes, now } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('INVALID_PORT');
  const metrics = edgeMetrics(now);
  const parser = jsonStream(metrics.consume, maxBytes);
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'GET' || request.url !== '/metrics') { response.writeHead(404).end(); return; }
    response.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    response.end(metrics.render());
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 5000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  function disconnect() {
    metrics.setConnected(false);
    input.off('data', read);
    input.pause();
    parser.end();
  }
  function read(chunk) {
    try { parser.push(chunk); } catch { disconnect(); }
  }
  metrics.setConnected(!input.readableEnded && !input.destroyed);
  input.on('data', read);
  input.once('end', disconnect);
  input.once('close', disconnect);
  input.on('error', disconnect);
  return {
    server,
    async close() {
      disconnect();
      input.off('end', disconnect);
      input.off('close', disconnect);
      input.off('error', disconnect);
      await new Promise(resolve => server.close(resolve));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const exporter = await startEdgeMetrics({ port: Number(process.env.EDGE_METRICS_PORT ?? 9401) });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => exporter.close().then(() => process.exit(0)));
  } catch {
    console.error('Edge metrics failed category=CONFIGURATION_OR_LISTENER');
    process.exitCode = 1;
  }
}
