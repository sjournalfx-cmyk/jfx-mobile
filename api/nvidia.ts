import { Readable } from 'node:stream';
import { requireUser } from './_lib/auth.js';
import { rateLimit } from './_lib/rateLimit.js';
import { applyCorsHeaders } from './_lib/cors.js';

type VercelRequest = {
  method?: string;
  body?: any;
  headers: Record<string, string | string[] | undefined>;
};

type VercelResponse = {
  status: (code: number) => VercelResponse;
  setHeader: (name: string, value: string) => void;
  json: (body: any) => void;
  send: (body: any) => void;
  end: (body?: any) => void;
  write: (chunk: any) => void;
  flushHeaders?: () => void;
};

const NVIDIA_CHAT_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCorsHeaders(res, req.headers);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  // Require an authenticated Supabase user so this paid proxy cannot be abused.
  const auth = await requireUser(req.headers);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  // Per-user rate limit so one account cannot burn the paid NVIDIA quota.
  const rl = await rateLimit(`nvidia:${auth.userId}`, 60, 60_000);
  if (rl.unavailable) {
    res.status(503).json({ error: 'Rate limiter is temporarily unavailable. Please try again shortly.' });
    return;
  }
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(Math.ceil((rl.retryAfterMs ?? 0) / 1000)));
    res.status(429).json({ error: 'Rate limit exceeded. Please slow down and try again in a moment.' });
    return;
  }

  // Server-only key. Never fall back to a hardcoded or VITE_* value — VITE_* vars
  // get inlined into the client bundle.
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: 'NVIDIA API key is not configured on the server' });
    return;
  }

  // Clamp request size / token budget to limit abuse of the paid quota.
  const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
  // Model allowlist: the client may request any of the app's known models,
  // but an arbitrary model id must never reach the paid upstream (a crafted
  // id could burn quota on expensive models). Mirrors CHAT_MODELS +
  // NVIDIA_CHAT_MODEL_ID/FALLBACK in services/nvidiaAiService.ts.
  const ALLOWED_MODELS = new Set([
    'nvidia/nemotron-3-super-120b-a12b',
    'nvidia/nemotron-3-ultra-550b-a55b',
    'z-ai/glm-5.3-flash',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    'meta/llama-3.2-11b-vision-instruct',
    'big-pickle',
    'mimo-v2.5-free',
    'ling-3.0-flash-fin-free',
    'nemotron-3-ultra-free',
    'nemotron-3.5-lightning-free',
    'muse-spark-1.3-contributor-free',
    'muse-spark-1.2-contributor-free',
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'openai/gpt-oss-20b',
  ]);
  if (body.model !== undefined && !ALLOWED_MODELS.has(String(body.model))) {
    res.status(400).json({ error: 'model_not_allowed' });
    return;
  }
  const maxTokens = Number(body.max_tokens);
  if (Number.isFinite(maxTokens) && maxTokens > 4096) {
    body.max_tokens = 4096;
  }
  const contentLength = Number(req.headers['content-length'] || 0);
  if (contentLength > 512 * 1024) {
    res.status(413).json({ error: 'Request body too large' });
    return;
  }

  // Bound the upstream call so a hung NVIDIA request returns a clear 504
  // instead of hanging until Vercel kills the function (default 10s on
  // Hobby) while the client keeps waiting for its own 90/120s timeout.
  // Keep this just under maxDuration (see vercel.json) to always respond.
  const UPSTREAM_TIMEOUT_MS = 55000;

  try {
    const upstreamController = new AbortController();
    const upstreamTimer = setTimeout(() => upstreamController.abort(), UPSTREAM_TIMEOUT_MS);
    let upstream: Response;
    try {
      upstream = await fetch(NVIDIA_CHAT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: upstreamController.signal,
      });
    } catch (error) {
      if (upstreamController.signal.aborted) {
        res.status(504).json({ error: `NVIDIA request timeout after ${UPSTREAM_TIMEOUT_MS / 1000}s. Please try again with a shorter prompt.` });
        return;
      }
      throw error;
    } finally {
      clearTimeout(upstreamTimer);
    }

    res.status(upstream.status);
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (['content-length', 'connection', 'transfer-encoding', 'content-encoding'].includes(lower)) {
        return;
      }
      res.setHeader(key, value);
    });

    if (!upstream.body) {
      const text = await upstream.text();
      res.send(text);
      return;
    }

    if (req.body?.stream && 'fromWeb' in Readable) {
      res.flushHeaders?.();
      Readable.fromWeb(upstream.body as any).pipe(res as any);
      return;
    }

    const text = await upstream.text();
    res.send(text);
  } catch (error) {
    console.error('NVIDIA proxy error:', error);
    res.status(500).json({
      error: 'Failed to proxy request to NVIDIA',
      details: error instanceof Error ? error.message : String(error),
    });
  }
}
