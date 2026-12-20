// A stand-in for OpenRouter's speech API, so the narration screens can be tried without spending anything.
//
//   mise exec -- node apps/web/e2e/fake-openrouter.mjs            (listens on 127.0.0.1:3999)
//   OPENROUTER_BASE_URL=http://127.0.0.1:3999 … mise run dev       (point the server at it)
//
// Any API key works except one containing "bad" (try the key test's failure message with it).
// Speech returns a quiet tone about as long as the text would take to read (and word timings when asked).
// Tune it while it runs: POST /__control { "delayMs": 1500, "costMult": 3 }
//   delayMs  – how long each speech request takes (default FAKE_DELAY_MS or 800)
//   costMult – reported cost relative to characters × price (default FAKE_COST_MULT or 1);
//              above 1 makes a job reach its ceiling and pause.
// Env: PORT (3999), FAKE_DELAY_MS, FAKE_COST_MULT.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.PORT ?? 3999);
const state = {
  delayMs: Number(process.env.FAKE_DELAY_MS ?? 800),
  costMult: Number(process.env.FAKE_COST_MULT ?? 1),
  requests: 0,
};

const PRICES = {
  'elevenlabs/eleven-v4-turbo': 0.00004,
  'elevenlabs/eleven-v4': 0.00008,
  'microsoft/mai-voice-2.1-flash': 0.000015,
  'microsoft/mai-voice-2.1': 0.000022,
};
const ELEVEN = [
  'george',
  'sarah',
  'alice',
  'brian',
  'callum',
  'charlie',
  'daniel',
  'jessica',
  'laura',
  'lily',
  'matilda',
  'will',
];
const MS = [
  'en-US-Ethan',
  'en-US-Grant',
  'en-US-Harper',
  'en-US-Iris',
  'en-US-Jasper',
  'en-US-Olivia',
  'en-GB-Emily',
  'en-GB-Harry',
  'en-AU-Isla',
  'de-DE-Klaus',
];
const generations = new Map();

function mp3Of(seconds) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=330:duration=${seconds.toFixed(3)}`,
      '-af',
      'volume=0.05',
      '-ac',
      '1',
      '-ar',
      '22050',
      '-b:a',
      '32k',
      '-f',
      'mp3',
      'pipe:1',
    ]);
    const out = [];
    p.stdout.on('data', (d) => out.push(d));
    p.on('error', reject);
    p.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(out)) : reject(new Error('ffmpeg failed')),
    );
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname.replace(/^\/api\/v1/, '');
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const readBody = async () => {
    let raw = '';
    for await (const c of req) raw += c;
    return raw ? JSON.parse(raw) : {};
  };
  try {
    if (path === '/__control') {
      if (req.method === 'POST') Object.assign(state, await readBody());
      return send(200, state);
    }
    if (path === '/audio/speech/models') {
      const speech = (voices, ts) => [
        {
          type: 'speech',
          supported_parameters: {
            voice: { type: 'enum', values: voices },
            ...(ts ? { timestamp_granularities: { values: ['word', 'character'] } } : {}),
          },
        },
      ];
      const ms = (suffix) => MS.map((v) => `${v}:${suffix}`);
      return send(200, {
        data: [
          { id: 'elevenlabs/eleven-v4-turbo', output_modalities: speech(ELEVEN, true) },
          { id: 'elevenlabs/eleven-v4', output_modalities: speech(ELEVEN, true) },
          {
            id: 'microsoft/mai-voice-2.1-flash',
            output_modalities: speech(ms('MAI-Voice-2.1-Flash'), false),
          },
          { id: 'microsoft/mai-voice-2.1', output_modalities: speech(ms('MAI-Voice-2.1'), false) },
        ],
      });
    }
    if (path === '/models')
      return send(200, {
        data: Object.entries(PRICES).map(([id, p]) => ({
          id,
          pricing: { prompt: String(p), completion: '0' },
        })),
      });
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer ') || auth.includes('bad'))
      return send(401, { error: { message: 'No auth credentials found' } });
    if (path === '/key')
      return send(200, { data: { label: 'Fake key (no charges)', usage: 0, limit: null } });
    if (path === '/generation') {
      const cost = generations.get(url.searchParams.get('id') ?? '');
      return cost === undefined
        ? send(404, { error: { message: 'not found' } })
        : send(200, { data: { total_cost: cost } });
    }
    if (path === '/audio/speech' && req.method === 'POST') {
      const body = await readBody();
      const timestamps = !!body.timestamp_granularities?.includes('word');
      const id = `gen-fake-${++state.requests}`;
      generations.set(id, body.input.length * (PRICES[body.model] ?? 0.00004) * state.costMult);
      const tokens = body.input.match(/\S+/g) ?? [];
      const seconds = Math.max(0.6, body.input.length / 15);
      const [audio] = await Promise.all([mp3Of(seconds), sleep(state.delayMs)]);
      if (timestamps) {
        const per = seconds / Math.max(1, tokens.length);
        const words = tokens.map((t, i) => ({
          text: t,
          start: +(i * per).toFixed(3),
          end: +((i + 0.85) * per).toFixed(3),
        }));
        return send(
          200,
          { audio: audio.toString('base64'), media_type: 'audio/mpeg', words },
          { 'x-generation-id': id },
        );
      }
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'x-generation-id': id });
      return res.end(audio);
    }
    send(404, { error: { message: 'no such route' } });
  } catch (e) {
    send(500, { error: { message: String(e) } });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`fake OpenRouter on http://127.0.0.1:${PORT}`));
