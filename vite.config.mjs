import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Static ESM imports so the dev middleware never touches Vite's module runner
// (dynamic import() inside middleware throws "Vite module runner has been closed").
const harvestNet = await import('./api/_lib/harvesterNet.mjs');
const harvestCore = await import('./api/_lib/harvestCore.js');
const supabaseJs = await import('@supabase/supabase-js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const _require = createRequire(import.meta.url);

// Server-side NVIDIA key loading for the dev proxy. The key is read from the
// server env only (never a VITE_* var, which Vite would inline into the bundle).
const readNvidiaKey = () => {
  if (process.env.NVIDIA_API_KEY) return process.env.NVIDIA_API_KEY;
  for (const file of ['.env.local', '.env']) {
    try {
      const envPath = path.resolve(process.cwd(), file);
      if (fs.existsSync(envPath)) {
        const contents = fs.readFileSync(envPath, 'utf8');
        const match = contents.match(/^NVIDIA_API_KEY=(?:"([^"]+)"|([^"\r\n]+))/m);
        const key = match?.[1] || match?.[2] || '';
        if (key) return key.trim();
      }
    } catch {}
  }
  return '';
};

const readFmpKey = () => {
  try {
    const envPath = path.resolve(process.cwd(), '.env.local');
    const contents = fs.readFileSync(envPath, 'utf8');
    const match = contents.match(/^FMP_API_KEY=(?:"([^"]+)"|([^"\r\n]+))/m);
    return match?.[1] || match?.[2] || '';
  } catch {
    return '';
  }
};

const readFinnhubKey = () => {
  try {
    const envPath = path.resolve(process.cwd(), '.env.local');
    const contents = fs.readFileSync(envPath, 'utf8');
    const match = contents.match(/^FINNHUB_API_KEY=(?:"([^"]+)"|([^"\r\n]+))/m);
    return match?.[1] || match?.[2] || '';
  } catch {
    return '';
  }
};

const readCtraderEnv = (key) => {
  if (process.env[key]) return process.env[key];
  for (const file of ['.env.local', '.env']) {
    try {
      const envPath = path.resolve(process.cwd(), file);
      if (fs.existsSync(envPath)) {
        const contents = fs.readFileSync(envPath, 'utf8');
        const match = contents.match(new RegExp(`^${key}=("(?:[^"\\\\]|\\\\.)*"|[^"\\r\\n]+)`, 'm'));
        if (match) {
          const val = match[1].trim();
          return val.startsWith('"') && val.endsWith('"') ? val.slice(1, -1) : val;
        }
      }
    } catch {}
  }
  return '';
};

function runPythonScript(scriptName, args = []) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, 'scripts', scriptName);

    const python = spawn('python', [scriptPath, ...args], {
      windowsHide: true,
    });

    let output = '';
    let errorOutput = '';

    python.stdout.on('data', (data) => {
      output += data.toString();
    });

    python.stderr.on('data', (data) => {
      errorOutput += data.toString();
    });

    python.on('close', (code) => {
      if (code !== 0 && errorOutput) {
        reject(new Error(errorOutput.trim()));
      } else {
        try {
          resolve(JSON.parse(output.trim()));
        } catch (e) {
          reject(new Error('Invalid JSON from Python script'));
        }
      }
    });

    python.on('error', (err) => {
      reject(err);
    });

    setTimeout(() => {
      python.kill();
      reject(new Error('Python script timeout'));
    }, 30000);
  });
}

const mt5PythonPlugin = () => {
  return {
    name: 'mt5-python-plugin',
    configureServer(server) {
      const getFmpErrorMessage = (status, details) => {
        if (status === 401) return 'FMP rejected the API key with 401 Unauthorized. Verify the key is active and has access to this endpoint.';
        if (status === 403 || status === 404) return 'This endpoint requires a paid FMP plan. The free plan provides Quote, Profile, Treasury Rates, and Earnings Calendar.';
        if (status === 429) return 'FMP rate limit reached. Wait a moment and try again.';
        return details?.['Error Message'] || details?.message || `FMP returned HTTP ${status}.`;
      };

      const makeFmpHandler = (endpointUrl) => async (req, res) => {
        try {
          const apiKey = readFmpKey() || process.env.FMP_API_KEY;

          if (!apiKey) {
            res.setHeader('Content-Type', 'application/json');
            res.statusCode = 500;
            res.end(JSON.stringify({ error: 'Missing FMP_API_KEY environment variable' }));
            return;
          }

          const requestUrl = new URL(req.url || '', 'http://127.0.0.1');
          const params = new URLSearchParams({ apikey: apiKey });
          for (const [key, value] of requestUrl.searchParams) {
            if (key !== 'apikey') params.set(key, value);
          }

          const upstream = await fetch(`${endpointUrl}?${params.toString()}`);
          const payload = await upstream.json();

          res.setHeader('Content-Type', 'application/json');
          res.statusCode = upstream.status;
          res.end(JSON.stringify(upstream.ok ? { data: payload } : { error: getFmpErrorMessage(upstream.status, payload), status: upstream.status, details: payload }));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 500;
          res.end(JSON.stringify({ error: error.message || 'Failed to fetch FMP data' }));
        }
      };

      // FMP Data Tools routes
      server.middlewares.use('/api/fmp/quote', makeFmpHandler('https://financialmodelingprep.com/stable/quote'));
      server.middlewares.use('/api/fmp/profile', makeFmpHandler('https://financialmodelingprep.com/stable/profile'));
      server.middlewares.use('/api/fmp/earnings-calendar', makeFmpHandler('https://financialmodelingprep.com/stable/earnings-calendar'));
      server.middlewares.use('/api/fmp/treasury-rates', makeFmpHandler('https://financialmodelingprep.com/stable/treasury-rates'));
      server.middlewares.use('/api/fmp/key-metrics', makeFmpHandler('https://financialmodelingprep.com/stable/key-metrics-ttm'));
      server.middlewares.use('/api/fmp/income-statement', makeFmpHandler('https://financialmodelingprep.com/stable/income-statement'));
      server.middlewares.use('/api/fmp/balance-sheet', makeFmpHandler('https://financialmodelingprep.com/stable/balance-sheet-statement'));
      server.middlewares.use('/api/fmp/cash-flow', makeFmpHandler('https://financialmodelingprep.com/stable/cash-flow-statement'));
      server.middlewares.use('/api/fmp/ratios', makeFmpHandler('https://financialmodelingprep.com/stable/ratios-ttm'));
      server.middlewares.use('/api/fmp/financial-growth', makeFmpHandler('https://financialmodelingprep.com/stable/financial-growth'));
      server.middlewares.use('/api/fmp/price-change', makeFmpHandler('https://financialmodelingprep.com/stable/stock-price-change'));
      server.middlewares.use('/api/fmp/dcf', makeFmpHandler('https://financialmodelingprep.com/stable/discounted-cash-flow'));

      // In-memory cache for economic calendar to prevent rate-limiting
      let cachedCalendarEvents = null;
      let lastCalendarFetchTime = 0;
      const CALENDAR_CACHE_TTL = 15 * 60 * 1000; // 15 minutes

      server.middlewares.use('/api/economic-calendar', async (req, res) => {
        try {
          if (req.method !== 'GET' && req.method !== 'OPTIONS') {
            res.setHeader('Content-Type', 'application/json');
            res.statusCode = 405;
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
          }

          if (req.method === 'OPTIONS') {
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
            res.statusCode = 204;
            res.end();
            return;
          }

          const now = Date.now();
          let allEvents = [];

          // Use cache if fresh
          if (cachedCalendarEvents && (now - lastCalendarFetchTime < CALENDAR_CACHE_TTL)) {
            allEvents = cachedCalendarEvents;
          } else {
            const FF_HEADERS = {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              'Accept': 'application/json, text/plain, */*',
            };

            try {
              const upstream = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', {
                headers: FF_HEADERS,
              });

              if (upstream.ok) {
                const raw = await upstream.json();
                if (Array.isArray(raw)) {
                  for (const item of raw) {
                    const d = new Date(item.date);
                    if (isNaN(d.getTime())) continue;
                    allEvents.push({
                      event: item.title || '',
                      currency: item.country || '',
                      date: d.toISOString().split('T')[0],
                      time: d.toISOString().split('T')[1].slice(0, 8),
                      impact: (item.impact || 'Low').toLowerCase(),
                      forecast: item.forecast || '',
                      previous: item.previous || '',
                      actual: item.actual || '',
                      source: 'forexfactory-cdn',
                    });
                  }

                  if (allEvents.length > 0) {
                    cachedCalendarEvents = allEvents;
                    lastCalendarFetchTime = now;
                  }
                }
              }
            } catch (fetchErr) {
              console.warn('[EconomicCalendar] CDN fetch warning:', fetchErr.message);
            }

            // If fetch failed or was empty, fall back to stale cache
            if (allEvents.length === 0 && cachedCalendarEvents && cachedCalendarEvents.length > 0) {
              allEvents = cachedCalendarEvents;
            }
          }

          // Filter to requested date range if provided
          const requestUrl = new URL(req.url || '', 'http://127.0.0.1');
          const from = requestUrl.searchParams.get('from');
          const to = requestUrl.searchParams.get('to');

          let filtered = allEvents;
          if (from || to) {
            const rangeFiltered = allEvents.filter(e => {
              if (!e.date) return false;
              if (from && e.date < from) return false;
              if (to && e.date > to) return false;
              return true;
            });
            // If date filter matched events, use them; otherwise return all available weekly events
            if (rangeFiltered.length > 0) {
              filtered = rangeFiltered;
            }
          }

          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 200;
          res.end(JSON.stringify({
            data: filtered,
            source: 'ForexFactory CDN',
            cached: cachedCalendarEvents ? true : false,
            timestamp: Date.now()
          }));
        } catch (error) {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 500;
          res.end(JSON.stringify({
            error: error instanceof Error ? error.message : 'Failed to fetch economic calendar data',
          }));
        }
      });

      // Finnhub Data Tools routes
      const getFinnhubErrorMessage = (status) => {
        if (status === 401) return 'Finnhub rejected the API key with 401 Unauthorized. Verify the key is active.';
        if (status === 403) return 'This endpoint requires a paid Finnhub plan.';
        if (status === 429) return 'Finnhub rate limit reached. Wait a moment and try again.';
        return `Finnhub returned HTTP ${status}.`;
      };

      const makeFinnhubHandler = (endpointUrl) => async (req, res) => {
        try {
          const apiKey = readFinnhubKey();

          if (!apiKey) {
            res.setHeader('Content-Type', 'application/json');
            res.statusCode = 500;
            res.end(JSON.stringify({ error: 'Missing FINNHUB_API_KEY environment variable' }));
            return;
          }

          const requestUrl = new URL(req.url || '', 'http://127.0.0.1');
          const params = new URLSearchParams();
          for (const [key, value] of requestUrl.searchParams) {
            params.set(key, value);
          }
          params.set('token', apiKey);

          const upstream = await fetch(`${endpointUrl}?${params.toString()}`);
          const payload = await upstream.json();

          res.setHeader('Content-Type', 'application/json');
          res.statusCode = upstream.status;
          res.end(JSON.stringify(upstream.ok ? { data: payload } : { error: getFinnhubErrorMessage(upstream.status), status: upstream.status }));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 500;
          res.end(JSON.stringify({ error: error.message || 'Failed to fetch Finnhub data' }));
        }
      };

      server.middlewares.use('/api/finnhub/market-news', makeFinnhubHandler('https://finnhub.io/api/v1/news'));
      server.middlewares.use('/api/finnhub/company-news', makeFinnhubHandler('https://finnhub.io/api/v1/company-news'));
      server.middlewares.use('/api/finnhub/insider-transactions', makeFinnhubHandler('https://finnhub.io/api/v1/stock/insider-transactions'));
      server.middlewares.use('/api/finnhub/analyst-recommendations', makeFinnhubHandler('https://finnhub.io/api/v1/stock/recommendation'));
      server.middlewares.use('/api/finnhub/economic-calendar', makeFinnhubHandler('https://finnhub.io/api/v1/calendar/economic'));
      server.middlewares.use('/api/finnhub/sec-filings', makeFinnhubHandler('https://finnhub.io/api/v1/stock/filings'));
      server.middlewares.use('/api/finnhub/earnings-surprises', makeFinnhubHandler('https://finnhub.io/api/v1/stock/earnings'));
      server.middlewares.use('/api/finnhub/peer-companies', makeFinnhubHandler('https://finnhub.io/api/v1/stock/peers'));
      server.middlewares.use('/api/finnhub/market-status', makeFinnhubHandler('https://finnhub.io/api/v1/stock/market-status'));

      server.middlewares.use('/api/mt5/connect', async (req, res) => {
        try {
          const data = await runPythonScript('mt5.py', []);

          if (data.error) {
            throw new Error(data.error);
          }

          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({
            success: true,
            login: data.login,
            server: data.server,
            balance: data.balance,
            equity: data.equity,
            margin: data.margin,
            free_margin: data.free_margin,
            profit: data.profit,
            currency: data.currency,
          }));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 400;
          res.end(JSON.stringify({
            success: false,
            error: error.message || 'Could not connect to MT5',
          }));
        }
      });

      server.middlewares.use('/api/mt5/status', async (req, res) => {
        try {
          const data = await runPythonScript('mt5.py', ['status']);

          if (data.error) {
            throw new Error(data.error);
          }

          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({
            connected: true,
            login: data.login,
            server: data.server,
            balance: data.balance,
            equity: data.equity,
            margin: data.margin,
            free_margin: data.free_margin,
            profit: data.profit,
          }));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 400;
          res.end(JSON.stringify({
            connected: false,
            error: error.message,
          }));
        }
      });

      const routeCache = new Map();
      const MAX_CACHE_SIZE = 200;
      const CACHE_TTL_MS = 6000;

      const getCachedOrRun = async (cacheKey, runFn) => {
        const cached = routeCache.get(cacheKey);
        const now = Date.now();
        if (cached && (now - cached.timestamp < CACHE_TTL_MS)) {
          return cached.data;
        }

        const data = await runFn();
        if (data && !data.error) {
          // Bounded cache eviction if size grows too large
          if (routeCache.size >= MAX_CACHE_SIZE && !routeCache.has(cacheKey)) {
            const firstKey = routeCache.keys().next().value;
            if (firstKey !== undefined) routeCache.delete(firstKey);
          }
          routeCache.set(cacheKey, { timestamp: Date.now(), data });
        }
        return data;
      };

      server.middlewares.use('/api/mt5/positions', async (req, res) => {
        try {
          const cacheKey = '/api/mt5/positions';
          const data = await getCachedOrRun(cacheKey, () => runPythonScript('mt5.py', ['positions']));

          // Map to EAPosition shape expected by EASetup.tsx (open_price not price_open)
          const mapped = (data.positions || []).map(p => ({
            ticket: p.ticket,
            symbol: p.symbol,
            type: p.type,
            volume: p.volume,
            open_price: p.price_open,
            current_price: p.price_current,
            profit: p.profit,
            sl: p.sl,
            tp: p.tp,
            magic: p.magic,
            comment: p.comment,
            time: p.time,
          }));

          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.end(JSON.stringify({
            openPositions: mapped,
            positions: mapped,
            count: mapped.length,
          }));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 400;
          res.end(JSON.stringify({ error: error.message }));
        }
      });

      // /api/mt5/account — account info in EASetup-compatible shape
      server.middlewares.use('/api/mt5/account', async (req, res) => {
        try {
          const cacheKey = '/api/mt5/account';
          const data = await getCachedOrRun(cacheKey, () => runPythonScript('mt5.py', []));

          if (data.error) throw new Error(data.error);

          const account = {
            login: data.login,
            server: data.server,
            balance: data.balance,
            equity: data.equity,
            margin: data.margin,
            free_margin: data.free_margin,
            profit: data.profit,
            currency: data.currency,
            name: data.name,
            company: data.company,
            is_demo: true,
          };

          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.end(JSON.stringify({
            isHeartbeat: true,
            account,
            // Also expose flat fields for BrokerConnect compatibility
            broker_login: String(data.login),
            broker_server: data.server,
            account_name: data.name,
            account_type: data.company,
            balance: data.balance,
            equity: data.equity,
            currency: data.currency,
            broker_sync_enabled: true,
            mt_terminal_status: 'connected',
            last_sync_at: new Date().toISOString(),
          }));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 400;
          res.end(JSON.stringify({ connected: false, error: error.message }));
        }
      });

      // /api/mt5/history — closed deals in EASetup-compatible shape
      server.middlewares.use('/api/mt5/history', async (req, res) => {
        try {
          const requestUrl = new URL(req.url || '', 'http://127.0.0.1');
          const fromVal = requestUrl.searchParams.get('from') || '';
          const toVal = requestUrl.searchParams.get('to') || '';

          const cacheKey = `/api/mt5/history?from=${fromVal}&to=${toVal}`;
          const data = await getCachedOrRun(cacheKey, () => {
            const args = [];
            if (fromVal && toVal) {
              args.push(fromVal, toVal);
            }
            return runPythonScript('get_history.py', args);
          });

          const deals = data.deals || [];

          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.end(JSON.stringify({
            isHeartbeat: false,
            trades: deals,   // EASetup reads histData.trades
            deals,
          }));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 400;
          res.end(JSON.stringify({ trades: [], deals: [], error: error.message }));
        }
      });



      server.middlewares.use('/api/mt5/open', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        try {
          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
          });
          await new Promise((resolve) => req.on('end', resolve));
          const { symbol, volume, direction, sl, tp } = JSON.parse(body);

          const result = await runPythonScript('mt5.py', [
            'open',
            symbol,
            String(volume || 0.01),
            direction || 'BUY',
            String(sl || 0),
            String(tp || 0),
          ]);

          if (result.error) {
            throw new Error(result.error);
          }

          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(result));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 400;
          res.end(JSON.stringify({ error: error.message }));
        }
      });

      server.middlewares.use('/api/mt5/close', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        try {
          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
          });
          await new Promise((resolve) => req.on('end', resolve));
          const { ticket } = JSON.parse(body);

          if (!ticket) {
            throw new Error('Ticket required');
          }

          const result = await runPythonScript('mt5.py', ['close', String(ticket)]);

          if (result.error) {
            throw new Error(result.error);
          }

          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(result));
        } catch (error) {
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 400;
          res.end(JSON.stringify({ error: error.message }));
        }
      });

const readCtraderEnvScoped = (key) => readCtraderEnv(key);

      // -----------------------------------------------------------------------
      // /api/candles — shared candle store (dev middleware mirroring
      // api/candles/index.ts). Reads Supabase directly with the service role
      // key from .env.local. No auth: public read, same as production RLS.
      // -----------------------------------------------------------------------
      server.middlewares.use('/api/candles/harvest', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'POST') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return; }
        try {
          const { createServiceSession, listSymbols, fetchTrendbarsServer, closeSession } = harvestNet;
          const { mergeBars, capToNewest } = harvestCore;
          const { createClient } = supabaseJs;
          const url = readCtraderEnv('SUPABASE_URL') || process.env.VITE_SUPABASE_URL || '';
          const key = readCtraderEnv('SUPABASE_SERVICE_ROLE_KEY') || '';
          if (!url || !key) { res.statusCode = 503; res.end(JSON.stringify({ error: 'Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local' })); return; }
          const supabase = createClient(url, key);

          // Service-account credentials come from .env.local via readCtraderEnv
          // (vite middleware runs outside Vercel's process.env injection).
          const session = await createServiceSession({
            refreshToken: readCtraderEnv('CTRADER_SERVICE_REFRESH_TOKEN') || '',
            accountId: Number(readCtraderEnv('CTRADER_SERVICE_ACCOUNT_ID') || 0),
            isDemo: readCtraderEnv('CTRADER_SERVICE_IS_DEMO') || 'true',
            clientId: readCtraderEnv('VITE_CTRADER_CLIENT_ID') || process.env.CTRADER_CLIENT_ID || '',
            clientSecret: readCtraderEnv('CTRADER_CLIENT_SECRET') || process.env.CTRADER_CLIENT_SECRET || readCtraderEnv('VITE_CTRADER_CLIENT_SECRET') || '',
            // cTrader rotates refresh tokens on every mint — persist the
            // latest one so subsequent runs (and the Vercel cron) keep working.
            loadRotatedToken: async () => {
              const { data } = await supabase.from('service_config').select('value').eq('key', 'ctrader_service_refresh_token').maybeSingle();
              return data?.value || null;
            },
            saveRotatedToken: async (token) => {
              await supabase.from('service_config').upsert({ key: 'ctrader_service_refresh_token', value: token }, { onConflict: 'key' });
            },
          });

          const timeframes = (readCtraderEnv('HARVEST_TIMEFRAMES') || 'M1,M5,M15,M30,H1,H4,D1').split(',').map(t => t.trim().toUpperCase()).filter(Boolean);
          const batchSize = Math.max(1, Number(readCtraderEnv('HARVEST_BATCH_SIZE') || 5));
          const MAX_BARS = 10000;
          // Overfetch: cTrader sometimes returns one fewer bar than requested;
          // capToNewest below discards the surplus. Mirrors api/candles/harvest.ts.
          const FETCH_COUNT = MAX_BARS + 100;

          // Always ensure every symbol×timeframe pair exists (cheap no-op when
          // complete) so newly added timeframes seed without a full drain.
          const seedTargets = await listSymbols(session);
          const seedRows = seedTargets.flatMap(t => timeframes.map(tf => ({ symbol: t.symbolName, symbol_id: t.symbolId, digits: t.digits, timeframe: tf })));
          if (seedRows.length > 0) {
            await supabase.from('harvest_queue').upsert(seedRows, { onConflict: 'symbol_id,timeframe', ignoreDuplicates: true });
          }

          let { data: queue } = await supabase.from('harvest_queue')
            .select('id, symbol, symbol_id, digits, timeframe')
            .eq('status', 'pending').order('id', { ascending: true }).limit(batchSize);

          if (!queue || queue.length === 0) {
            closeSession(session);
            res.end(JSON.stringify({ ok: true, processed: 0, remaining: 0, note: 'queue empty or fully seeded' }));
            return;
          }

          let processed = 0;
          const errors = [];
          for (const job of queue) {
            try {
              const target = { symbolName: job.symbol, symbolId: job.symbol_id, digits: job.digits };
              const incoming = await fetchTrendbarsServer(session, target, job.timeframe, { count: FETCH_COUNT });
              const { data: existingRow } = await supabase.from('candle_series')
                .select('bars').eq('symbol', job.symbol).eq('timeframe', job.timeframe).maybeSingle();
              const merged = capToNewest(mergeBars(Array.isArray(existingRow?.bars) ? existingRow.bars : null, incoming), MAX_BARS);
              const { error: upsertErr } = await supabase.from('candle_series').upsert({
                symbol: job.symbol, timeframe: job.timeframe, bars: merged,
                bar_count: merged.length,
                last_bar_time: merged.length > 0 ? merged[merged.length - 1].time : 0,
                digits: job.digits, updated_at: new Date().toISOString(),
              }, { onConflict: 'symbol,timeframe' });
              if (upsertErr) throw upsertErr;
              await supabase.from('harvest_queue').update({ status: 'done', updated_at: new Date().toISOString() }).eq('id', job.id);
              processed++;
            } catch (err) {
              errors.push(`${job.symbol}/${job.timeframe}: ${err?.message || err}`);
              await supabase.from('harvest_queue').update({ status: 'error', updated_at: new Date().toISOString() }).eq('id', job.id);
              break;
            }
          }

          const { count: remaining } = await supabase.from('harvest_queue')
            .select('id', { count: 'exact', head: true }).eq('status', 'pending');

          closeSession(session);
          res.end(JSON.stringify({ ok: errors.length === 0, processed, remaining: remaining ?? 0, errors }));
        } catch (err) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: err?.message || String(err) }));
        }
      });

      server.middlewares.use('/api/candles', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return; }
        try {
          const requestUrl = new URL(req.url || '', 'http://127.0.0.1');
          const symbol = (requestUrl.searchParams.get('symbol') || '').toUpperCase().replace(/[/_]/g, '');
          const timeframe = (requestUrl.searchParams.get('timeframe') || '').toUpperCase();
          const since = Number(requestUrl.searchParams.get('since') || 0);
          if (!symbol || !timeframe) { res.statusCode = 400; res.end(JSON.stringify({ error: 'symbol and timeframe are required' })); return; }

          const { createClient } = supabaseJs;
          const url = readCtraderEnv('SUPABASE_URL') || process.env.VITE_SUPABASE_URL || '';
          const key = readCtraderEnv('SUPABASE_SERVICE_ROLE_KEY') || process.env.VITE_SUPABASE_ANON_KEY || '';
          if (!url || !key) { res.statusCode = 503; res.end(JSON.stringify({ error: 'Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local' })); return; }
          const supabase = createClient(url, key);

          const { data, error } = await supabase.from('candle_series')
            .select('symbol,timeframe,bars,bar_count,last_bar_time,digits,updated_at')
            .eq('symbol', symbol).eq('timeframe', timeframe).limit(1);
          if (error) { res.statusCode = 500; res.end(JSON.stringify({ error: error.message })); return; }
          const row = data?.[0];
          if (!row) { res.statusCode = 404; res.end(JSON.stringify({ error: 'not_found' })); return; }
          const bars = Array.isArray(row.bars) ? (since > 0 ? row.bars.filter(b => Number(b?.time) > since) : row.bars) : [];
          res.setHeader('Cache-Control', 'public, max-age=60');
          res.end(JSON.stringify({
            symbol: row.symbol, timeframe: row.timeframe, bar_count: row.bar_count,
            last_bar_time: row.last_bar_time, digits: row.digits, updated_at: row.updated_at, bars,
          }));
        } catch (err) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: err?.message || String(err) }));
        }
      });

      // -----------------------------------------------------------------------
      // DEV-ONLY: /api/ctrader/debug-session — prints the service-account
      // values needed for .env.local (refresh token from the httpOnly cookie
      // set by /api/ctrader/exchange). Never deployed: Vercel functions only
      // serve api/*.ts files, this exists solely in the Vite dev middleware.
      // Remove after the harvest env vars are captured.
      // -----------------------------------------------------------------------
      server.middlewares.use('/api/ctrader/debug-session', async (req, res) => {
        res.setHeader('Content-Type', 'text/plain');
        let refreshToken = '';
        const cookieHeader = req.headers.cookie || '';
        for (const part of cookieHeader.split(';')) {
          const eq = part.indexOf('=');
          if (eq === -1) continue;
          if (part.slice(0, eq).trim() === 'jfx_ctrader_refresh') {
            try { refreshToken = decodeURIComponent(part.slice(eq + 1).trim()); } catch { refreshToken = part.slice(eq + 1).trim(); }
          }
        }
        res.end(JSON.stringify({
          CTRADER_SERVICE_REFRESH_TOKEN: refreshToken || '(no cookie found — connect cTrader first)',
          hint: 'Copy the token above into .env.local. Account id comes from the accounts list below.',
        }, null, 2));
      });

      // Redirect cTrader OAuth callback to root so Vite serves the SPA through its normal pipeline.
      // Must forward `state` (mirrors api/ctrader/callback.ts): the SPA's
      // exchangeCode() rejects the code as "invalid or expired" when the
      // one-time state stored in sessionStorage is not echoed back.
      server.middlewares.use('/api/ctrader/callback', async (req, res) => {
        const requestUrl = new URL(req.url || '', 'http://127.0.0.1');
        const code = requestUrl.searchParams.get('code');
        const state = requestUrl.searchParams.get('state');
        const target = code ? `/?code=${encodeURIComponent(code)}${state ? `&state=${encodeURIComponent(state)}` : ''}` : '/';
        res.statusCode = 302;
        res.setHeader('Location', target);
        res.end();
      });

      server.middlewares.use('/api/ctrader/exchange', async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        if (req.method !== 'GET') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        const requestUrl = new URL(req.url || '', 'http://127.0.0.1');
        const code = requestUrl.searchParams.get('code');
        const redirectUri = requestUrl.searchParams.get('redirect_uri');

        if (!code || !redirectUri) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'Missing code or redirect_uri' }));
          return;
        }

        const cid = readCtraderEnv('VITE_CTRADER_CLIENT_ID');
        const csec = readCtraderEnv('CTRADER_CLIENT_SECRET') || readCtraderEnv('VITE_CTRADER_CLIENT_SECRET') || process.env.CTRADER_CLIENT_SECRET || '';

        if (!cid || !csec) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: 'cTrader credentials not found in .env.local' }));
          return;
        }

        try {
          const tokenUrl = new URL('https://openapi.ctrader.com/apps/token');
          tokenUrl.searchParams.set('grant_type', 'authorization_code');
          tokenUrl.searchParams.set('code', code);
          tokenUrl.searchParams.set('redirect_uri', redirectUri);
          tokenUrl.searchParams.set('client_id', cid);
          tokenUrl.searchParams.set('client_secret', csec);

          console.log('[cTrader] exchanging code via', tokenUrl.toString().replace(csec, '***'));

          const tokenRes = await fetch(tokenUrl.toString(), {
            headers: { Accept: 'application/json' },
          });

          const rawText = await tokenRes.text();
          let body;
          try { body = JSON.parse(rawText); } catch { body = {}; }

          console.log('[cTrader] token response', tokenRes.status, body);

          if (!tokenRes.ok) {
            const errMsg = body?.description || body?.error_description || body?.error || rawText;
            console.warn('[cTrader] exchange HTTP error:', tokenRes.status, errMsg);
            res.statusCode = 502;
            res.end(JSON.stringify({ error: errMsg || 'Token exchange failed', status: tokenRes.status, details: body }));
            return;
          }

          // cTrader sometimes returns HTTP 200 with an errorCode field
          if (body.errorCode) {
            const errMsg = body.description || body.errorCode;
            console.warn('[cTrader] exchange errorCode:', body.errorCode, body.description);
            res.statusCode = 400;
            res.end(JSON.stringify({ error: errMsg, errorCode: body.errorCode }));
            return;
          }

          // Mirror the production endpoint: keep the long-lived refresh token
          // in an httpOnly cookie so silent re-auth survives page reloads.
          // FIX: also persist per-user into user_ctrader_tokens (mirrors api/ctrader/exchange.ts persistTokenServerSide)
          // so API-key trading (which prefers user_ctrader_tokens over service_config) sees the new trading-scoped token.
          if (body.refreshToken) {
            res.setHeader('Set-Cookie', `jfx_ctrader_refresh=${encodeURIComponent(String(body.refreshToken))}; Path=/; HttpOnly; SameSite=Lax`);
            try {
              const surl = readCtraderEnv('SUPABASE_URL') || process.env.VITE_SUPABASE_URL || '';
              const skey = readCtraderEnv('SUPABASE_SERVICE_ROLE_KEY') || '';
              if (surl && skey) {
                // Try per-user insert when the browser sent its Supabase JWT (Connect & Import does)
                const authH = req.headers['authorization'] || req.headers['Authorization'] || '';
                const jwt = String(authH).replace(/^Bearer\s+/i, '').trim();
                let userId = null;
                if (jwt && jwt.split('.').length === 3) {
                  try {
                    const payloadB64 = jwt.split('.')[1];
                    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
                    userId = payload.sub || null;
                  } catch {}
                }
                const tok = String(body.refreshToken);
                if (userId) {
                  // Upsert per-user row — this is what /api/ctrader/trade checks first
                  fetch(`${surl}/rest/v1/user_ctrader_tokens`, {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      'apikey': skey,
                      'Authorization': `Bearer ${skey}`,
                      'Prefer': 'resolution=merge-duplicates',
                    },
                    body: JSON.stringify({ user_id: userId, refresh_token: tok, updated_at: new Date().toISOString() }),
                  }).catch(() => {});
                  // Also keep per-user service_config as secondary fallback
                  fetch(`${surl}/rest/v1/service_config`, {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      'apikey': skey,
                      'Authorization': `Bearer ${skey}`,
                      'Prefer': 'resolution=merge-duplicates',
                    },
                    body: JSON.stringify({ key: `ctrader_refresh_${userId}`, value: tok }),
                  }).catch(() => {});
                }
                // Always keep global fallback too
                fetch(`${surl}/rest/v1/service_config`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'apikey': skey,
                    'Authorization': `Bearer ${skey}`,
                    'Prefer': 'resolution=merge-duplicates',
                  },
                  body: JSON.stringify({
                    key: 'ctrader_service_refresh_token',
                    value: tok,
                  }),
                }).catch(() => {});
              }
            } catch {}
          }

          res.end(JSON.stringify({
            accessToken: body.accessToken,
            refreshToken: body.refreshToken,
            expiresIn: body.expiresIn,
          }));
        } catch (err) {
          console.error('[cTrader] exchange exception:', err);
          res.statusCode = 500;
          res.end(JSON.stringify({ error: err.message || 'Exchange failed' }));
        }
      });

      // -----------------------------------------------------------------------
      // /api/ctrader/accounts — server-side account fetching via Node.js WebSocket
      // Bypasses browser port/TLS restrictions entirely.
      // -----------------------------------------------------------------------
      server.middlewares.use('/api/ctrader/accounts', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

        if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

        const authHeader = req.headers['authorization'] || '';
        const accessToken = authHeader.replace(/^Bearer\s+/i, '').trim();
        if (!accessToken) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Missing Authorization header' }));
          return;
        }

        const cid = readCtraderEnv('VITE_CTRADER_CLIENT_ID');
        const csec = readCtraderEnv('CTRADER_CLIENT_SECRET') || readCtraderEnv('VITE_CTRADER_CLIENT_SECRET') || process.env.CTRADER_CLIENT_SECRET || '';
        if (!cid || !csec) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: 'cTrader credentials not configured' }));
          return;
        }

        const fetchFromEnv = (host) => new Promise((resolve) => {
          let WebSocketLib;
          try { WebSocketLib = _require('ws'); } catch (e) {
            console.error('[cTrader] Failed to require ws:', e.message);
            resolve([]); return;
          }

          console.log(`[cTrader] Connecting to wss://${host}:5036 ...`);
          const ws = new WebSocketLib(`wss://${host}:5036`);
          const timeout = setTimeout(() => {
            console.warn(`[cTrader] Timeout connecting to ${host}`);
            try { ws.close(); } catch {}
            resolve([]);
          }, 15000);
          let settled = false;
          const done = (val) => {
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              try { ws.close(); } catch {}
              resolve(val);
            }
          };

          let msgId = 0;
          const pending = new Map();
          const send = (payloadType, payload) => new Promise((res2, rej2) => {
            const clientMsgId = `srv_${++msgId}`;
            pending.set(clientMsgId, { resolve: res2, reject: rej2 });
            const msg = JSON.stringify({ clientMsgId, payloadType, payload });
            console.log(`[cTrader][${host}] SEND payloadType=${payloadType}`);
            ws.send(msg);
          });

          ws.on('message', (data) => {
            try {
              const msg = JSON.parse(data.toString());
              console.log(`[cTrader][${host}] RECV payloadType=${msg.payloadType} clientMsgId=${msg.clientMsgId}`);
              if (msg.clientMsgId && pending.has(msg.clientMsgId)) {
                const p = pending.get(msg.clientMsgId);
                pending.delete(msg.clientMsgId);
                if (msg.payloadType === 2142) p.reject(new Error(msg.payload?.errorCode || 'cTrader error'));
                else p.resolve(msg.payload);
              }
            } catch (e) { console.warn(`[cTrader][${host}] parse error:`, e.message); }
          });

          ws.on('error', (e) => { console.error(`[cTrader][${host}] WS error:`, e.message); done([]); });
          ws.on('close', (code, reason) => { console.log(`[cTrader][${host}] WS closed code=${code} reason=${reason}`); done([]); });
          ws.on('open', async () => {
            console.log(`[cTrader][${host}] WS connected`);
            try {
              const cid = readCtraderEnv('VITE_CTRADER_CLIENT_ID');
              const csec = readCtraderEnv('CTRADER_CLIENT_SECRET') || readCtraderEnv('VITE_CTRADER_CLIENT_SECRET') || process.env.CTRADER_CLIENT_SECRET || '';
              // 1. Authenticate the application
              const appAuthRes = await send(2100, { clientId: cid, clientSecret: csec });
              console.log(`[cTrader][${host}] App auth response:`, JSON.stringify(appAuthRes));
              // 2. Get accounts by token (ProtoOAGetAccountListByAccessTokenReq = 2149)
              const accountList = await send(2149, { accessToken });
              console.log(`[cTrader][${host}] Account list:`, JSON.stringify(accountList));
              const raw = accountList?.ctidTraderAccount || [];
              const isDemo = host.includes('demo');
              const mapped = raw.map((acc) => ({
                ctidTraderAccountId: Number(acc.ctidTraderAccountId),
                login: String(acc.traderLogin ?? acc.login ?? ''),
                server: acc.server || '',
                isDemo: acc.isLive === true ? false : acc.isLive === false ? true : isDemo,
                currency: acc.currency || 'USD',
                balance: Number(acc.balance ?? 0),
                equity: Number(acc.equity ?? 0),
                profit: Number(acc.profit ?? 0),
                margin: Number(acc.margin ?? 0),
                freeMargin: Number(acc.freeMargin ?? 0),
                name: acc.name || `Account #${acc.traderLogin ?? acc.ctidTraderAccountId}`,
                depositAssetId: Number(acc.depositAssetId ?? 0),
              }));
              console.log(`[cTrader][${host}] Mapped ${mapped.length} accounts`);
              done(mapped);
            } catch (e) {
              console.error(`[cTrader][${host}] accounts fetch error:`, e?.message);
              done([]);
            }
          });
        });

        try {
          const demoAccs = await fetchFromEnv('demo.ctraderapi.com');
          const liveAccs = await fetchFromEnv('live.ctraderapi.com');
          const merged = [...demoAccs, ...liveAccs];
          const seen = new Map();
          for (const acc of merged) {
            if (!seen.has(acc.ctidTraderAccountId)) {
              seen.set(acc.ctidTraderAccountId, acc);
            }
          }
          const all = Array.from(seen.values());
          console.log(`[cTrader] /api/ctrader/accounts → ${all.length} accounts (${demoAccs.length} demo, ${liveAccs.length} live)`);
          res.statusCode = 200;
          res.end(JSON.stringify({ accounts: all }));
        } catch (err) {
          console.error('[cTrader] accounts endpoint error:', err);
          res.statusCode = 500;
          res.end(JSON.stringify({ error: err.message || 'Failed to fetch accounts' }));
        }
      });

      // -----------------------------------------------------------------------
      // /api/ctrader/trade — local dev mirror of api/ctrader/trade.ts (API-key auth + live execution)
      // -----------------------------------------------------------------------
      // Dev-only order idempotency store (prod uses Supabase api_order_idempotency).
      const idemDevStore = new Map();
      server.middlewares.use('/api/ctrader/trade', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Access-Token');
        if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

        const TOKEN_PATTERN = /^jfx_pat_[a-z0-9]{8}_[A-Za-z0-9]{32}$/;
        const PT_DEV = { APPLICATION_AUTH_REQ: 2100, ACCOUNT_AUTH_REQ: 2102, NEW_ORDER_REQ: 2106, CANCEL_ORDER_REQ: 2108, AMEND_ORDER_REQ: 2109, AMEND_POSITION_SLTP_REQ: 2110, CLOSE_POSITION_REQ: 2111, SYMBOLS_LIST_REQ: 2114, RECONCILE_REQ: 2124, GET_ACCOUNTS_BY_TOKEN_REQ: 2149, ERROR_RES: 2142 };
        const toVolumeCentsDev = (v) => v >= 500 ? Math.round(v * 100) : Math.round(v * 10000000);
        // Dev trading-locks mirror (prod: api/_lib/tradingLocks.ts + Rust gate).
        const LOCK_COOLDOWN_DEV = 24 * 60 * 60 * 1000;
        const devUnlockLeft = (ts, now = Date.now()) => { if (!ts) return 0; const t = Date.parse(ts); return Number.isFinite(t) ? t + LOCK_COOLDOWN_DEV - now : 0; };
        const devRuleActive = (r, now = Date.now()) => !!(r && r.enabled && (!r.unlockRequestedAt || devUnlockLeft(r.unlockRequestedAt, now) > 0));
        const devPendingElapsed = (c, now = Date.now()) => { if (!c?.requestedAt) return false; const t = Date.parse(c.requestedAt); return Number.isFinite(t) && t <= now && t + LOCK_COOLDOWN_DEV <= now; };
        const devNormalizeLocks = (locks, now = Date.now()) => {
          if (!locks || typeof locks !== 'object') return null;
          const out = { ...locks };
          const norm = (r, apply) => {
            if (!r || typeof r !== 'object') return r;
            if (!r.enabled) return { ...r, pendingChange: null };
            if (r.unlockRequestedAt && devUnlockLeft(r.unlockRequestedAt, now) <= 0) return { ...r, enabled: false, unlockRequestedAt: null, pendingChange: null };
            if (r.pendingChange && !Number.isFinite(Date.parse(r.pendingChange.requestedAt))) return { ...r, pendingChange: null };
            if (r.pendingChange && devPendingElapsed(r.pendingChange, now)) return apply(r);
            return r;
          };
          const fb = (v) => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? undefined : n; };
          if (out.pairWhitelist) out.pairWhitelist = norm(out.pairWhitelist, (r) => { const v = r.pendingChange.value || {}; const ids = Array.isArray(v.symbolIds) ? [...new Set(v.symbolIds.map(Number).filter(Number.isFinite))] : (r.symbolIds || []); return { ...r, symbolIds: ids.length === 0 && (r.symbolIds || []).length > 0 ? r.symbolIds : ids, pendingChange: null }; });
          if (out.maxTrades) out.maxTrades = norm(out.maxTrades, (r) => { const pm = Number(r.pendingChange.value?.maxPerDay); return { ...r, maxPerDay: Number.isFinite(pm) ? Math.max(1, Math.floor(pm)) : r.maxPerDay, pendingChange: null }; });
          if (out.lotGuard) out.lotGuard = norm(out.lotGuard, (r) => { const v = r.pendingChange.value || {}; const n = { ...r, pendingChange: null }; if ('minLots' in v) n.minLots = fb(v.minLots); if ('maxLots' in v) n.maxLots = fb(v.maxLots); return n; });
          return out;
        };
        const hashTokenDev = (raw) => { try { const c = _require('crypto'); return c.createHash('sha256').update(raw).digest('hex'); } catch { return raw; } };
        const openCtraderSessionDev = (host, clientId, clientSecret, ctidTraderAccountId, accessToken, timeoutMs = 25000) => new Promise((resolve, reject) => {
          let ws; try { ws = new (_require('ws'))(`wss://${host}:5036`); } catch (e) { return reject(e); }
          const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error(`Connection timeout to ${host}`)); }, timeoutMs);
          let msgId = 0; const pending = new Map();
          const send = (payloadType, payload) => new Promise((res2, rej2) => {
            const clientMsgId = `dev_${++msgId}_${Date.now()}`; pending.set(clientMsgId, { resolve: res2, reject: rej2 }); ws.send(JSON.stringify({ clientMsgId, payloadType, payload }));
          });
          ws.on('message', (data) => {
            try {
              const msg = JSON.parse(data.toString());
              if (msg.clientMsgId && pending.has(msg.clientMsgId)) {
                const p = pending.get(msg.clientMsgId); pending.delete(msg.clientMsgId);
                if (msg.payloadType === PT_DEV.ERROR_RES) p.reject(new Error(msg.payload?.description || msg.payload?.errorCode || 'cTrader Error')); else p.resolve(msg.payload);
              }
            } catch {}
          });
          ws.on('error', (err) => { clearTimeout(timer); reject(err); });
          ws.on('open', async () => {
            try { await send(PT_DEV.APPLICATION_AUTH_REQ, { clientId, clientSecret }); if (ctidTraderAccountId && ctidTraderAccountId > 0) await send(PT_DEV.ACCOUNT_AUTH_REQ, { ctidTraderAccountId, accessToken }); clearTimeout(timer); resolve({ send, close: () => { try { ws.close(); } catch {} } }); } catch (err) { clearTimeout(timer); try { ws.close(); } catch {} reject(err); }
          });
        });
        const mintAccessTokenDev = async (clientId, clientSecret, refreshToken) => {
          const u = new URL('https://openapi.ctrader.com/apps/token');
          u.searchParams.set('grant_type', 'refresh_token'); u.searchParams.set('refresh_token', refreshToken); u.searchParams.set('client_id', clientId); u.searchParams.set('client_secret', clientSecret);
          const r = await fetch(u.toString(), { headers: { Accept: 'application/json' } }); const b = await r.json().catch(() => ({}));
          if (!r.ok || b.errorCode || !b.accessToken) throw new Error(b.description || b.errorCode || `cTrader refresh failed (HTTP ${r.status})`);
          return { accessToken: String(b.accessToken), refreshToken: b.refreshToken ? String(b.refreshToken) : null };
        };

        let rawBody = '';
        try {
          await new Promise((resolve) => {
            if (req.method === 'GET' || req.method === 'HEAD') return resolve();
            req.on('data', (c) => { rawBody += c; });
            req.on('end', resolve);
            req.on('error', resolve);
            setTimeout(resolve, 2000);
          });
        } catch {}
        let body = {};
        try { if (rawBody) body = JSON.parse(rawBody); } catch {}
        // Also merge query string for GET
        try {
          const qUrl = new URL(req.url || '', 'http://127.0.0.1');
          for (const [k, v] of qUrl.searchParams) if (!(k in body)) body[k] = v;
        } catch {}

        const authHeader = (req.headers['authorization'] || req.headers['x-api-key'] || req.headers['x-access-token'] || '');
        const rawKey = String(authHeader).replace(/^Bearer\s+/i, '').trim();
        const action = String(body.action || (req.method === 'GET' ? 'get_positions' : 'open')).toLowerCase();
        const isReadAction = action === 'get_positions' || action === 'positions' || action === 'get_accounts' || action === 'accounts' || action === 'get_portfolios' || action === 'portfolios' || req.method === 'GET';

        const clientId = readCtraderEnv('VITE_CTRADER_CLIENT_ID');
        const clientSecret = readCtraderEnv('CTRADER_CLIENT_SECRET') || process.env.CTRADER_CLIENT_SECRET || readCtraderEnv('VITE_CTRADER_CLIENT_SECRET') || '';
        const supabaseUrl = readCtraderEnv('SUPABASE_URL') || process.env.VITE_SUPABASE_URL || '';
        const serviceKey = readCtraderEnv('SUPABASE_SERVICE_ROLE_KEY') || '';

        if (!clientId || !clientSecret) { res.statusCode = 503; res.end(JSON.stringify({ error: 'cTrader credentials not configured on server' })); return; }

        let accessToken = '';
        let authenticatedUserId = null;
        let keyId = null;
        let defaultAccountId = null;
        let defaultIsDemo = true;

        if (TOKEN_PATTERN.test(rawKey)) {
          if (!supabaseUrl || !serviceKey) { res.statusCode = 503; res.end(JSON.stringify({ error: 'Database service not configured' })); return; }
          const keyHash = hashTokenDev(rawKey);
          let apiKey = null;
          try {
            let qr = await fetch(`${supabaseUrl}/rest/v1/api_keys?key_hash=eq.${keyHash}&select=id,user_id,scopes,expires_at,status,revoked_at`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
            if (!qr.ok) qr = await fetch(`${supabaseUrl}/rest/v1/api_keys?key_hash=eq.${keyHash}&select=id,user_id,scopes,expires_at`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
            const rows = await qr.json().catch(() => []);
            apiKey = Array.isArray(rows) ? rows[0] : null;
          } catch {}
          if (!apiKey) { res.statusCode = 401; res.end(JSON.stringify({ error: 'invalid_api_key' })); return; }
          if (apiKey.expires_at && new Date(apiKey.expires_at).getTime() <= Date.now()) { res.statusCode = 401; res.end(JSON.stringify({ error: 'expired_api_key' })); return; }
          if ((apiKey.status && apiKey.status !== 'active') || apiKey.revoked_at) { res.statusCode = 401; res.end(JSON.stringify({ error: 'revoked_api_key' })); return; }
          const scopes = apiKey.scopes || [];
          const requiredScope = isReadAction ? 'trades:read' : 'trades:write';
          if (!scopes.includes(requiredScope) && !scopes.includes('trades:write')) {
            res.statusCode = 403; res.end(JSON.stringify({ error: 'insufficient_scope', need: requiredScope, have: scopes, hint: requiredScope === 'trades:write' ? 'Recreate the key in Settings → Developer Tools with trades:write enabled' : 'Requires trades:read (or trades:write)' })); return;
          }
          authenticatedUserId = apiKey.user_id; keyId = apiKey.id;
          // rate limit (best-effort)
          try {
            const rl = await fetch(`${supabaseUrl}/rest/v1/rpc/consume_api_key_rate_limit`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }, body: JSON.stringify({ p_user_id: authenticatedUserId, p_key_id: keyId }) });
            const allowed = await rl.json().catch(() => true);
            if (allowed === false) { res.setHeader('Retry-After', '60'); res.statusCode = 429; res.end(JSON.stringify({ error: 'rate_limited', retry_after: 60 })); return; }
          } catch {}
          // lookup refresh token
          let userRefreshToken = '';
          try {
            const tr = await fetch(`${supabaseUrl}/rest/v1/user_ctrader_tokens?user_id=eq.${authenticatedUserId}&select=refresh_token,default_account_id,is_demo`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
            if (tr.ok) {
              const rows = await tr.json().catch(() => []);
              const ut = Array.isArray(rows) ? rows[0] : null;
              if (ut?.refresh_token) { userRefreshToken = ut.refresh_token; defaultAccountId = ut.default_account_id ? Number(ut.default_account_id) : null; defaultIsDemo = ut.is_demo !== undefined ? Boolean(ut.is_demo) : true; }
            }
          } catch {}
          if (!userRefreshToken) {
            try {
              const cr = await fetch(`${supabaseUrl}/rest/v1/service_config?key=in.(ctrader_refresh_${authenticatedUserId},ctrader_service_refresh_token)&select=key,value`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
              if (cr.ok) { const rows = await cr.json().catch(() => []); const ur = rows.find((r) => r.key === `ctrader_refresh_${authenticatedUserId}`); const gr = rows.find((r) => r.key === 'ctrader_service_refresh_token'); userRefreshToken = ur?.value || gr?.value || ''; }
            } catch {}
          }
          if (!userRefreshToken) { res.statusCode = 400; res.end(JSON.stringify({ error: 'ctrader_not_connected', message: 'Your JFX API key is valid, but your cTrader account has not been connected yet. Please connect cTrader once on the Connect & Import page.' })); return; }
          try {
            const minted = await mintAccessTokenDev(clientId, clientSecret, userRefreshToken);
            accessToken = minted.accessToken;
            // Persist rotated refresh token (cTrader rotates on each mint) — best-effort, never block trade
            // FIX: upsert per-user row via POST merge-duplicates so a missing row gets created (PATCH with 0 rows was silently ignored)
            if (minted.refreshToken && minted.refreshToken !== userRefreshToken) {
              const newTok = minted.refreshToken;
              const upsertUser = fetch(`${supabaseUrl}/rest/v1/user_ctrader_tokens`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Prefer: 'resolution=merge-duplicates' },
                body: JSON.stringify({ user_id: authenticatedUserId, refresh_token: newTok, updated_at: new Date().toISOString() }),
              }).catch(()=>{});
              // keep PATCH as well for existing rows (some Supabase configs need it)
              void fetch(`${supabaseUrl}/rest/v1/user_ctrader_tokens?user_id=eq.${authenticatedUserId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
                body: JSON.stringify({ refresh_token: newTok, updated_at: new Date().toISOString() }),
              }).catch(()=>{});
              void upsertUser.then(()=>{}); // ensure POST fires
              void fetch(`${supabaseUrl}/rest/v1/service_config`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ key: `ctrader_refresh_${authenticatedUserId}`, value: newTok }) }).catch(()=>{});
              void fetch(`${supabaseUrl}/rest/v1/service_config`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ key: 'ctrader_service_refresh_token', value: newTok }) }).catch(()=>{});
            }
          } catch (err) { res.statusCode = 502; res.end(JSON.stringify({ error: 'ctrader_auth_failed', message: `Failed to authenticate with cTrader: ${err?.message || 'Invalid session'}. Please reconnect cTrader on the Connect & Import page.` })); return; }
        } else if (rawKey) {
          accessToken = rawKey;
        } else {
          res.statusCode = 401; res.end(JSON.stringify({ error: 'Missing X-API-Key or Authorization header' })); return;
        }

        let accountId = Number(body.ctidTraderAccountId || defaultAccountId);
        const isDemo = body.isDemo !== undefined ? Boolean(body.isDemo) && String(body.isDemo) !== 'false' : defaultIsDemo;
        const host = isDemo ? 'demo.ctraderapi.com' : 'live.ctraderapi.com';
        let session = null;
        try {
          if (!accountId) {
            session = await openCtraderSessionDev(host, clientId, clientSecret, 0, accessToken);
            const accListRes = await session.send(PT_DEV.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken });
            const accounts = accListRes.ctidTraderAccount || [];
            if (accounts.length === 0) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: 'No cTrader accounts found for this user' })); return; }
            // Filter by demo/live to avoid "Cannot route request" when token has both
            const filtered = accounts.filter(a => isDemo ? a.isLive === false : a.isLive === true);
            const chosen = filtered.length ? filtered[0] : accounts[0];
            accountId = Number(chosen.ctidTraderAccountId); session.close(); session = null;
          } else {
            // Validate supplied account matches requested host; if mismatch, try to find matching account
            try {
              const tmp = await openCtraderSessionDev(host, clientId, clientSecret, 0, accessToken);
              const accRes = await tmp.send(PT_DEV.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken });
              tmp.close();
              const all = accRes.ctidTraderAccount || [];
              const target = all.find(a => Number(a.ctidTraderAccountId) === accountId);
              if (target && ((isDemo && target.isLive) || (!isDemo && !target.isLive))) {
                const alt = all.find(a => isDemo ? a.isLive === false : a.isLive === true);
                if (alt) accountId = Number(alt.ctidTraderAccountId);
              }
            } catch {}
          }
          session = await openCtraderSessionDev(host, clientId, clientSecret, accountId, accessToken);
          // Shared dev portfolio attribution (mirrors resolvePortfolioContext).
          const devPortfolioCtx = { fields: null, warnings: [], locks: null, locksUnchecked: false, portfolioId: null, linkedKnown: false, multiple: false };
          if (authenticatedUserId && supabaseUrl && serviceKey) {
            try {
              const pr = await fetch(`${supabaseUrl}/rest/v1/portfolios?user_id=eq.${authenticatedUserId}&select=id,name,is_archived,accounts`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
              if (pr.ok) {
                const rows3 = await pr.json().catch(() => []);
                const hits = (Array.isArray(rows3) ? rows3 : []).filter((r) => r?.is_archived !== true && ((r?.accounts) || []).some((x) => x?.provider === 'ctrader' && String(x?.externalAccountId) === String(accountId)));
                devPortfolioCtx.linkedKnown = true;
                if (hits.length > 0) {
                  devPortfolioCtx.fields = { portfolioId: String(hits[0].id), portfolioName: typeof hits[0].name === 'string' ? hits[0].name : null, ...(hits.length > 1 ? { portfolioIds: hits.map((h) => String(h.id)) } : {}) };
                  devPortfolioCtx.portfolioId = String(hits[0].id);
                  if (hits.length > 1) { devPortfolioCtx.warnings.push('multiple_portfolios_linked'); devPortfolioCtx.multiple = true; }
                  try {
                    const lr = await fetch(`${supabaseUrl}/rest/v1/portfolio_locks?user_id=eq.${authenticatedUserId}&portfolio_id=eq.${encodeURIComponent(hits[0].id)}&select=locks&limit=1`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
                    if (lr.ok) { const lrows = await lr.json().catch(() => []); devPortfolioCtx.locks = Array.isArray(lrows) && lrows[0]?.locks && typeof lrows[0].locks === 'object' ? lrows[0].locks : null; }
                    else devPortfolioCtx.locksUnchecked = true;
                  } catch { devPortfolioCtx.locksUnchecked = true; }
                } else { devPortfolioCtx.fields = { portfolioId: null, portfolioName: null }; devPortfolioCtx.warnings.push('account_not_linked_to_portfolio'); }
              } else devPortfolioCtx.warnings.push('locks_unchecked');
            } catch { devPortfolioCtx.warnings.push('locks_unchecked'); }
          }
          if (action === 'get_portfolios' || action === 'portfolios') {
            if (!authenticatedUserId || !supabaseUrl || !serviceKey) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: 'user_context_required', message: 'Portfolio listing needs a JFX API key or app session, not a raw broker token.' })); return; }
            const sH = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
            let rows = [];
            try {
              let pr = await fetch(`${supabaseUrl}/rest/v1/portfolios?user_id=eq.${authenticatedUserId}&select=id,name,is_default,is_archived,created_at,accounts`, { headers: sH });
              if (!pr.ok) pr = await fetch(`${supabaseUrl}/rest/v1/portfolios?user_id=eq.${authenticatedUserId}&select=id,accounts`, { headers: sH });
              if (pr.ok) { const j = await pr.json().catch(() => []); if (Array.isArray(j)) rows = j; }
            } catch {}
            const matchAcct = (accs, id) => (accs || []).some((a) => a?.provider === 'ctrader' && String(a?.externalAccountId) === String(id));
            const portfolios = [];
            for (const r of rows) {
              if (!r?.id || r?.is_archived === true) continue;
              const linked = ((r?.accounts) || []).filter((a) => a?.provider === 'ctrader' && a?.externalAccountId != null).map((a) => String(a.externalAccountId));
              let locks = null;
              try {
                const lr = await fetch(`${supabaseUrl}/rest/v1/portfolio_locks?user_id=eq.${authenticatedUserId}&portfolio_id=eq.${encodeURIComponent(String(r.id))}&select=locks&limit=1`, { headers: sH });
                if (lr.ok) { const lj = await lr.json().catch(() => []); const raw = Array.isArray(lj) ? lj[0]?.locks : null; if (raw && typeof raw === 'object') locks = { pairWhitelist: { active: !!raw.pairWhitelist?.enabled, symbolIds: (raw.pairWhitelist?.symbolIds || []).map(Number).filter(Number.isFinite) }, maxTrades: { active: !!raw.maxTrades?.enabled, maxPerDay: Number.isFinite(Number(raw.maxTrades?.maxPerDay)) ? Number(raw.maxTrades.maxPerDay) : null }, lotGuard: { active: !!raw.lotGuard?.enabled, minLots: Number.isFinite(Number(raw.lotGuard?.minLots)) ? Number(raw.lotGuard.minLots) : null, maxLots: Number.isFinite(Number(raw.lotGuard?.maxLots)) ? Number(raw.lotGuard.maxLots) : null } }; }
              } catch {}
              portfolios.push({ id: String(r.id), name: typeof r.name === 'string' ? r.name : null, isDefault: r.is_default === true, isArchived: false, createdAt: typeof r.created_at === 'string' ? r.created_at : null, linkedCtraderAccountIds: linked, locks });
            }
            session.close(); res.statusCode = 200; res.end(JSON.stringify({ ok: true, portfolios })); return;
          }
          if (action === 'get_accounts' || action === 'accounts') {
            const out = []; const errs = [];
            for (const env of [{ d: true, h: 'demo.ctraderapi.com' }, { d: false, h: 'live.ctraderapi.com' }]) {
              try {
                const tmp = await openCtraderSessionDev(env.h, clientId, clientSecret, 0, accessToken);
                const ar = await tmp.send(PT_DEV.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken }); tmp.close();
                for (const a of (ar.ctidTraderAccount || [])) {
                  const id = Number(a?.ctidTraderAccountId); if (!Number.isFinite(id) || id <= 0) continue;
                  let pid = null; let pname = null;
                  if (authenticatedUserId && supabaseUrl && serviceKey) {
                    try {
                      const pr = await fetch(`${supabaseUrl}/rest/v1/portfolios?user_id=eq.${authenticatedUserId}&select=id,name,accounts`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
                      if (pr.ok) { const rows2 = await pr.json().catch(() => []); const hit = (Array.isArray(rows2) ? rows2 : []).find((r) => ((r?.accounts) || []).some((x) => x?.provider === 'ctrader' && String(x?.externalAccountId) === String(id))); if (hit?.id) { pid = String(hit.id); pname = typeof hit.name === 'string' ? hit.name : null; } }
                    } catch {}
                  }
                  out.push({ ctidTraderAccountId: id, isDemo: env.d, isDefault: id === defaultAccountId && env.d === defaultIsDemo, portfolioId: pid, portfolioName: pname });
                }
              } catch (e) { errs.push(`${env.h}: ${e?.message || String(e)}`); }
            }
            out.sort((a, b) => ((b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0)) || ((b.isDemo ? 1 : 0) - (a.isDemo ? 1 : 0)) || (a.ctidTraderAccountId - b.ctidTraderAccountId));
            session.close();
            if (!out.length) { res.statusCode = errs.length ? 500 : 400; res.end(JSON.stringify({ error: errs.length ? 'Trading request failed' : 'No cTrader accounts found for this user', ...(errs.length ? { details: errs } : {}) })); return; }
            res.statusCode = 200; res.end(JSON.stringify({ ok: true, defaultAccountId, defaultIsDemo, accounts: out, ...(errs.length ? { warnings: errs.map((h) => `host_unreachable:${h}`) } : {}) })); return;
          }
          if (isReadAction) {
            const reconcile = await session.send(PT_DEV.RECONCILE_REQ, { ctidTraderAccountId: accountId });
            const rawPositions = reconcile.position || []; const rawOrders = reconcile.order || [];
            const positions = rawPositions.map((pos) => {
              const td = pos.tradeData || pos;
              return { positionId: Number(pos.positionId), symbol: td.symbolName || td.symbol || String(td.symbolId || ''), symbolId: Number(td.symbolId), volumeLots: Number(td.volume ?? 0) / 10000000, tradeSide: td.tradeSide === 1 ? 'buy' : 'sell', openPrice: Number(pos.price ?? td.openPrice ?? 0), currentPrice: Number(pos.currentPrice ?? 0), profit: Number(pos.profit ?? 0) / 100, stopLoss: pos.stopLoss ? Number(pos.stopLoss) : null, takeProfit: pos.takeProfit ? Number(pos.takeProfit) : null, openTimestamp: new Date(Number(td.openTimestamp ?? Date.now())).toISOString() };
            });
            const orders = rawOrders.map((ord) => ({ orderId: Number(ord.orderId), symbol: ord.symbolName || ord.symbol || String(ord.symbolId || ''), symbolId: Number(ord.symbolId), volumeLots: Number(ord.volume ?? 0) / 10000000, tradeSide: ord.tradeSide === 1 ? 'buy' : 'sell', orderType: ord.orderType === 1 ? 'market' : ord.orderType === 2 ? 'limit' : ord.orderType === 3 ? 'stop' : 'stop_limit', limitPrice: ord.limitPrice ? Number(ord.limitPrice) : null, stopPrice: ord.stopPrice ? Number(ord.stopPrice) : null, stopLoss: ord.stopLoss ? Number(ord.stopLoss) : null, takeProfit: ord.takeProfit ? Number(ord.takeProfit) : null }));
            session.close(); res.statusCode = 200; res.end(JSON.stringify({ ok: true, accountId, isDemo, ...(devPortfolioCtx.fields ? devPortfolioCtx.fields : {}), ...(devPortfolioCtx.warnings.length ? { warnings: devPortfolioCtx.warnings } : {}), positions, orders })); return;
          }
          if (action === 'open' || action === 'new_order' || action === 'order' || action === 'buy' || action === 'sell') {
            if ((action === 'buy' || action === 'sell') && !body.side && !body.tradeSide) body.side = action;
            const rawSymbol = body.symbol || body.pair || body.instrument || body.ticker;
            let symbolId = Number(body.symbolId);
            if (!symbolId && rawSymbol) {
              const symbolsRes = await session.send(PT_DEV.SYMBOLS_LIST_REQ, { ctidTraderAccountId: accountId });
              const cleanName = String(rawSymbol).toUpperCase().replace(/[^A-Z0-9]/g, '');
              const cleanDev = (s) => String(s.symbolName || s.name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
              const match = (symbolsRes.symbol || []).find((s) => cleanDev(s) === cleanName) || (symbolsRes.symbol || []).find((s) => cleanDev(s).includes(cleanName));
              if (match?.symbolId) symbolId = Number(match.symbolId); else { const sug = (symbolsRes.symbol || []).filter((s) => cleanDev(s).includes(cleanName)).slice(0, 5).map((s) => s.symbolName || s.name); session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: `Symbol '${rawSymbol}' not found on account ${accountId}`, ...(sug.length ? { suggestions: sug } : {}) })); return; }
            }
            if (!symbolId) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing symbol or symbolId' })); return; }
            const rawSide = String(body.side || body.tradeSide || 'buy').toLowerCase(); const tradeSide = rawSide === 'sell' ? 2 : 1;
            const rawType = String(body.orderType || 'market').toLowerCase(); let orderType = 1; if (rawType === 'limit') orderType = 2; else if (rawType === 'stop') orderType = 3; else if (rawType === 'stop_limit') orderType = 4;
            const volumeLots = Number(body.volume || body.volumeLots || 0.01); const volumeCents = toVolumeCentsDev(volumeLots);
            // Dev idempotency mirror (prod persists to api_order_idempotency): PAT opens require a key.
            const idemKey = String(req.headers['idempotency-key'] || body.idempotencyKey || body.idempotency_key || '').trim().slice(0, 128);
            const idemHash = `${accountId}|${symbolId}|${rawSide}|${orderType}|${volumeCents}|${Number(body.limitPrice) || ''}|${Number(body.stopPrice) || ''}|${Number(body.stopLoss) || ''}|${Number(body.takeProfit) || ''}`;
            if (keyId) {
              if (!idemKey) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: 'idempotency_key_required', message: 'Send a unique Idempotency-Key header (or idempotencyKey body field) with every open order.' })); return; }
              const prior = idemDevStore.get(`${authenticatedUserId}:${idemKey}`);
              if (prior) {
                session.close();
                if (prior.hash === idemHash) { res.statusCode = 200; res.end(JSON.stringify({ ...prior.result, deduplicated: true })); return; }
                res.statusCode = 409; res.end(JSON.stringify({ error: 'idempotency_conflict', message: 'This Idempotency-Key was already used for a different order.' })); return;
              }
            }
            // Dev trading-locks gate (runs after dev idempotency replay, mirrors prod).
            if (authenticatedUserId && supabaseUrl && serviceKey) {
              if (devPortfolioCtx.linkedKnown && !devPortfolioCtx.portfolioId) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ ok: false, error: 'account_not_linked', message: 'This cTrader account is not linked to any portfolio. Link it to a portfolio before trading so discipline rules can be enforced.' })); return; }
              if (devPortfolioCtx.multiple) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ ok: false, error: 'multiple_portfolios_linked', message: 'This cTrader account is linked to multiple portfolios. A broker account must only belong to one portfolio.' })); return; }
              if (devPortfolioCtx.portfolioId && devPortfolioCtx.locks) {
                const locks = devNormalizeLocks(devPortfolioCtx.locks);
                const volumeLots = volumeCents / 10000000;
                let blocked = null;
                if (devRuleActive(locks.pairWhitelist) && !(locks.pairWhitelist.symbolIds || []).map(Number).includes(Number(symbolId))) blocked = { rule: 'pairWhitelist', message: "This pair isn't on the portfolio's allowed-pairs list.", context: { allowedSymbolIds: (locks.pairWhitelist.symbolIds || []).map(Number) } };
                if (!blocked && devRuleActive(locks.maxTrades)) {
                  let fillsToday = null;
                  try {
                    const tz = 'Africa/Johannesburg';
                    const dayKey = (ts) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts)); } catch { return new Date(ts).toISOString().slice(0, 10); } };
                    const todayK = dayKey(Date.now());
                    const rec = await session.send(PT_DEV.RECONCILE_REQ, { ctidTraderAccountId: accountId });
                    const dealsRes = await session.send(2133, { ctidTraderAccountId: accountId, fromTimestamp: 0, toTimestamp: Date.now() }).catch(() => ({ deal: [] }));
                    const seen = new Set(); let anon = 0;
                    for (const p of (rec.position || [])) { const ts = p?.tradeData?.openTimestamp; const t = typeof ts === 'number' ? ts : Date.parse(String(ts ?? '')); if (Number.isFinite(t) && dayKey(t) === todayK) { const pid = p?.positionId ?? p?.tradeData?.positionId; if (pid != null && String(pid) !== '') seen.add(String(pid)); else anon += 1; } }
                    for (const d of (dealsRes.deal || [])) { const raw = d?.closePositionDetail?.openTimestamp ?? d?.tradeData?.openTimestamp ?? d?.openTimestamp; const t = typeof raw === 'number' ? raw : Date.parse(String(raw ?? '')); if (!Number.isFinite(t) || dayKey(t) !== todayK) continue; const pid = d?.positionId ?? d?.tradeData?.positionId ?? d?.closePositionDetail?.positionId; if (pid != null && String(pid) !== '') seen.add(String(pid)); else anon += 1; }
                    fillsToday = seen.size + anon;
                  } catch { fillsToday = null; }
                  const maxD = Math.max(1, Math.floor(Number(locks.maxTrades.maxPerDay) || 1));
                  if (fillsToday === null) blocked = { rule: 'maxTrades', message: "Couldn't confirm today's trade count. Try again in a moment.", context: { reason: 'count_unavailable' } };
                  else if (fillsToday >= maxD) blocked = { rule: 'maxTrades', message: `Daily limit reached (${fillsToday}/${maxD}) — resets 00:00.`, context: { maxPerDay: maxD, fillsToday } };
                }
                if (!blocked && devRuleActive(locks.lotGuard)) {
                  const g = locks.lotGuard; const mn = g.minLots !== undefined ? Number(g.minLots) : undefined; const mx = g.maxLots !== undefined ? Number(g.maxLots) : undefined;
                  const invalid = mn !== undefined && mx !== undefined && mn > mx;
                  if (invalid || (mn !== undefined && volumeLots < mn) || (mx !== undefined && volumeLots > mx)) blocked = { rule: 'lotGuard', message: invalid ? 'Lot limits are invalid (min above max). Fix them in Trading Locks.' : `Lot size ${volumeLots} is outside the allowed range.`, context: { ...(mn !== undefined ? { minLots: mn } : {}), ...(mx !== undefined ? { maxLots: mx } : {}), volumeLots } };
                }
                if (blocked) {
                  void fetch(`${supabaseUrl}/rest/v1/lock_blocks`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }, body: JSON.stringify({ user_id: authenticatedUserId, portfolio_id: devPortfolioCtx.portfolioId, rule: blocked.rule }) }).catch(() => {});
                  session.close(); res.statusCode = 403; res.end(JSON.stringify({ ok: false, error: 'locked_by_rule', rule: blocked.rule, message: blocked.message, portfolioId: devPortfolioCtx.portfolioId, accountId, isDemo, context: blocked.context })); return;
                }
              }
            }
            const payload = { ctidTraderAccountId: accountId, symbolId, orderType, tradeSide, volume: volumeCents };
            if (body.limitPrice) payload.limitPrice = Number(body.limitPrice); if (body.stopPrice) payload.stopPrice = Number(body.stopPrice); if (body.stopLoss) payload.stopLoss = Number(body.stopLoss); if (body.takeProfit) payload.takeProfit = Number(body.takeProfit); if (body.comment) payload.comment = String(body.comment);
            const result = await session.send(PT_DEV.NEW_ORDER_REQ, payload); session.close();
            const devBody = { ok: true, message: 'Order submitted', accountId, isDemo, ...(devPortfolioCtx.fields ? devPortfolioCtx.fields : {}), ...(devPortfolioCtx.warnings.length ? { warnings: devPortfolioCtx.warnings } : {}), result };
            if (keyId && idemKey) idemDevStore.set(`${authenticatedUserId}:${idemKey}`, { hash: idemHash, result: devBody });
            res.statusCode = 200; res.end(JSON.stringify(devBody)); return;
          }
          if (action === 'close' || action === 'close_position') {
            const positionId = Number(body.positionId); if (!positionId) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing positionId' })); return; }
            let volumeCents; if (body.volume || body.volumeLots) volumeCents = toVolumeCentsDev(Number(body.volume || body.volumeLots)); else { const rec = await session.send(PT_DEV.RECONCILE_REQ, { ctidTraderAccountId: accountId }); const pos = (rec.position || []).find((p) => Number(p.positionId) === positionId); volumeCents = Number(pos?.tradeData?.volume || pos?.volume || 10000000); }
            const result = await session.send(PT_DEV.CLOSE_POSITION_REQ, { ctidTraderAccountId: accountId, positionId, volume: volumeCents }); session.close(); res.statusCode = 200; res.end(JSON.stringify({ ok: true, message: 'Position closed', result })); return;
          }
          if (action === 'modify_position' || action === 'modify_sltp') {
            const positionId = Number(body.positionId); if (!positionId) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing positionId' })); return; }
            const payload = { ctidTraderAccountId: accountId, positionId, guaranteedStopLoss: false }; if (body.stopLoss !== undefined) payload.stopLoss = Number(body.stopLoss); if (body.takeProfit !== undefined) payload.takeProfit = Number(body.takeProfit);
            const result = await session.send(PT_DEV.AMEND_POSITION_SLTP_REQ, payload); session.close(); res.statusCode = 200; res.end(JSON.stringify({ ok: true, message: 'Position SL/TP modified', result })); return;
          }
          if (action === 'modify_order' || action === 'amend_order') {
            const orderId = Number(body.orderId); if (!orderId) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing orderId' })); return; }
            const payload = { ctidTraderAccountId: accountId, orderId }; if (body.volume || body.volumeLots) payload.volume = toVolumeCentsDev(Number(body.volume || body.volumeLots)); if (body.limitPrice) payload.limitPrice = Number(body.limitPrice); if (body.stopPrice) payload.stopPrice = Number(body.stopPrice); if (body.stopLoss !== undefined) payload.stopLoss = Number(body.stopLoss); if (body.takeProfit !== undefined) payload.takeProfit = Number(body.takeProfit);
            const result = await session.send(PT_DEV.AMEND_ORDER_REQ, payload); session.close(); res.statusCode = 200; res.end(JSON.stringify({ ok: true, message: 'Pending order modified', result })); return;
          }
          if (action === 'cancel_order' || action === 'cancel') {
            const orderId = Number(body.orderId); if (!orderId) { session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing orderId' })); return; }
            const result = await session.send(PT_DEV.CANCEL_ORDER_REQ, { ctidTraderAccountId: accountId, orderId }); session.close(); res.statusCode = 200; res.end(JSON.stringify({ ok: true, message: 'Pending order cancelled', result })); return;
          }
          session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: `Unknown action '${action}'` }));
        } catch (err) { if (session) try { session.close(); } catch {} res.statusCode = 500; res.end(JSON.stringify({ error: err?.message || 'Trading request failed' })); }
      });

      // -----------------------------------------------------------------------
      // /api/ctrader/candles — local dev mirror of api/ctrader/candles.ts
      // (live per-user trendbars; PAT with trades:read or raw cTrader token)
      // -----------------------------------------------------------------------
      server.middlewares.use('/api/ctrader/candles', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Access-Token');
        if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
        if (req.method !== 'GET') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return; }
        const TOKEN_PATTERN_C = /^jfx_pat_[a-z0-9]{8}_[A-Za-z0-9]{32}$/;
        const PT_C = { APPLICATION_AUTH_REQ: 2100, ACCOUNT_AUTH_REQ: 2102, SYMBOLS_LIST_REQ: 2114, GET_TRENDBARS_REQ: 2137, GET_ACCOUNTS_BY_TOKEN_REQ: 2149, ERROR_RES: 2142 };
        const periodFor = (tf) => { const t = String(tf || 'H1').toUpperCase().trim(); const m = { M1: 1, M2: 2, M3: 3, M4: 4, M5: 5, M10: 6, M15: 7, M30: 8, H1: 9, H4: 10, D1: 11, W1: 12, MN1: 13 }; return m[t] || 9; };
        const cleanSym = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const openSession = (host, cid, csec, acct, tok, ms = 25000) => new Promise((resolve, reject) => {
          let ws; try { ws = new (_require('ws'))(`wss://${host}:5036`); } catch (e) { return reject(e); }
          const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error(`Connection timeout to ${host}`)); }, ms);
          let msgId = 0; const pending = new Map();
          const send = (pt, p) => new Promise((res2, rej2) => { const id = `devc_${++msgId}_${Date.now()}`; pending.set(id, { resolve: res2, reject: rej2 }); ws.send(JSON.stringify({ clientMsgId: id, payloadType: pt, payload: p })); });
          ws.on('message', (d) => { try { const m = JSON.parse(d.toString()); if (m.clientMsgId && pending.has(m.clientMsgId)) { const q = pending.get(m.clientMsgId); pending.delete(m.clientMsgId); if (m.payloadType === PT_C.ERROR_RES) q.reject(new Error(m.payload?.description || m.payload?.errorCode || 'cTrader Error')); else q.resolve(m.payload); } } catch {} });
          ws.on('error', (e) => { clearTimeout(timer); reject(e); });
          ws.on('open', async () => { try { await send(PT_C.APPLICATION_AUTH_REQ, { clientId: cid, clientSecret: csec }); if (acct && acct > 0) await send(PT_C.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: acct, accessToken: tok }); clearTimeout(timer); resolve({ send, close: () => { try { ws.close(); } catch {} } }); } catch (e) { clearTimeout(timer); try { ws.close(); } catch {} reject(e); } });
        });
        let q = {};
        try { const u = new URL(req.url || '', 'http://127.0.0.1'); for (const [k, v] of u.searchParams) q[k] = v; } catch {}
        const cid = readCtraderEnv('VITE_CTRADER_CLIENT_ID'); const csec = readCtraderEnv('CTRADER_CLIENT_SECRET') || process.env.CTRADER_CLIENT_SECRET || readCtraderEnv('VITE_CTRADER_CLIENT_SECRET') || '';
        const sUrl = readCtraderEnv('SUPABASE_URL') || process.env.VITE_SUPABASE_URL || ''; const sKey = readCtraderEnv('SUPABASE_SERVICE_ROLE_KEY') || '';
        if (!cid || !csec) { res.statusCode = 503; res.end(JSON.stringify({ error: 'cTrader credentials not configured on server' })); return; }
        const hk = (req.headers['authorization'] || req.headers['x-api-key'] || req.headers['x-access-token'] || '');
        const rawKey = String(hk).replace(/^Bearer\s+/i, '').trim();
        let accessToken = ''; let defaultAccountId = null; let defaultIsDemo = true;
        if (TOKEN_PATTERN_C.test(rawKey)) {
          if (!sUrl || !sKey) { res.statusCode = 503; res.end(JSON.stringify({ error: 'Database service not configured' })); return; }
          try {
            const { createHash } = _require('crypto'); const kh = createHash('sha256').update(rawKey).digest('hex');
            let qr = await fetch(`${sUrl}/rest/v1/api_keys?key_hash=eq.${kh}&select=id,user_id,scopes,expires_at,status,revoked_at`, { headers: { apikey: sKey, Authorization: `Bearer ${sKey}` } });
            if (!qr.ok) qr = await fetch(`${sUrl}/rest/v1/api_keys?key_hash=eq.${kh}&select=id,user_id,scopes,expires_at`, { headers: { apikey: sKey, Authorization: `Bearer ${sKey}` } });
            const rows = await qr.json().catch(() => []); const k = Array.isArray(rows) ? rows[0] : null;
            if (!k) { res.statusCode = 401; res.end(JSON.stringify({ error: 'invalid_api_key' })); return; }
            if (k.expires_at && new Date(k.expires_at).getTime() <= Date.now()) { res.statusCode = 401; res.end(JSON.stringify({ error: 'expired_api_key' })); return; }
            if ((k.status && k.status !== 'active') || k.revoked_at) { res.statusCode = 401; res.end(JSON.stringify({ error: 'revoked_api_key' })); return; }
            const sc = k.scopes || [];
            if (!sc.includes('trades:read') && !sc.includes('trades:write')) { res.statusCode = 403; res.end(JSON.stringify({ error: 'insufficient_scope', need: 'trades:read', have: sc })); return; }
            const tr = await fetch(`${sUrl}/rest/v1/user_ctrader_tokens?user_id=eq.${k.user_id}&select=refresh_token,default_account_id,is_demo`, { headers: { apikey: sKey, Authorization: `Bearer ${sKey}` } });
            let rt = ''; if (tr.ok) { const rws = await tr.json().catch(() => []); const ut = Array.isArray(rws) ? rws[0] : null; if (ut?.refresh_token) { rt = ut.refresh_token; defaultAccountId = ut.default_account_id ? Number(ut.default_account_id) : null; defaultIsDemo = ut.is_demo !== undefined ? Boolean(ut.is_demo) : true; } }
            if (!rt) { res.statusCode = 400; res.end(JSON.stringify({ error: 'ctrader_not_connected' })); return; }
            const tu = new URL('https://openapi.ctrader.com/apps/token'); tu.searchParams.set('grant_type', 'refresh_token'); tu.searchParams.set('refresh_token', rt); tu.searchParams.set('client_id', cid); tu.searchParams.set('client_secret', csec);
            const mr = await fetch(tu.toString(), { headers: { Accept: 'application/json' } }); const mb = await mr.json().catch(() => ({}));
            if (!mr.ok || !mb.accessToken) { res.statusCode = 502; res.end(JSON.stringify({ error: 'ctrader_auth_failed' })); return; }
            accessToken = String(mb.accessToken);
          } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: e?.message || 'auth failed' })); return; }
        } else if (rawKey) { accessToken = rawKey; } else { res.statusCode = 401; res.end(JSON.stringify({ error: 'Missing X-API-Key or Authorization header' })); return; }
        const rawSymbol = String(q.symbol || q.pair || '');
        if (!rawSymbol) { res.statusCode = 400; res.end(JSON.stringify({ error: "Query param 'symbol' is required" })); return; }
        const timeframe = String(q.timeframe || 'H1').toUpperCase();
        const count = Math.min(5000, Math.max(1, Number(q.count || 500) || 500));
        let accountId = Number(q.ctidTraderAccountId || q.accountId || defaultAccountId) || null;
        const isDemo = q.isDemo !== undefined ? (String(q.isDemo).toLowerCase() !== 'false' && String(q.isDemo) !== '0') : defaultIsDemo;
        const host = isDemo ? 'demo.ctraderapi.com' : 'live.ctraderapi.com';
        let session = null;
        try {
          if (!accountId) {
            session = await openSession(host, cid, csec, 0, accessToken);
            const al = await session.send(PT_C.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken });
            const accs = al.ctidTraderAccount || []; session.close(); session = null;
            if (!accs.length) { res.statusCode = 400; res.end(JSON.stringify({ error: 'No cTrader accounts found for this user' })); return; }
            accountId = Number(accs[0].ctidTraderAccountId);
          }
          session = await openSession(host, cid, csec, accountId, accessToken);
          const sl = await session.send(PT_C.SYMBOLS_LIST_REQ, { ctidTraderAccountId: accountId });
          const list = sl.symbol || []; const cq = cleanSym(rawSymbol);
          let hit = list.find((s) => cleanSym(s.symbolName || s.name) === cq) || list.find((s) => cleanSym(s.symbolName || s.name).includes(cq));
          if (!hit?.symbolId) { const sug = list.filter((s) => cleanSym(s.symbolName || s.name).includes(cq)).slice(0, 5).map((s) => s.symbolName || s.name); session.close(); res.statusCode = 400; res.end(JSON.stringify({ error: `Symbol '${rawSymbol}' not found on account ${accountId}`, ...(sug.length ? { suggestions: sug } : {}) })); return; }
          const digits = Number.isFinite(Number(hit.digits)) ? Number(hit.digits) : (/JPY/.test(cq) ? 3 : 5);
          const tp = { ctidTraderAccountId: accountId, symbolId: Number(hit.symbolId), period: periodFor(timeframe), count };
          if (Number(q.from)) tp.fromTimestamp = Number(q.from); if (Number(q.to)) tp.toTimestamp = Number(q.to);
          const br = await session.send(PT_C.GET_TRENDBARS_REQ, tp); session.close(); session = null;
          const div = Math.pow(10, digits);
          const bars = (br.trendbar || []).map((b) => { const lo = Number(b.low || 0) / div; let t = 0; if (b.utcTimestampInMinutes) t = Number(b.utcTimestampInMinutes) * 60; else if (b.utcTimestamp) t = Math.floor(Number(b.utcTimestamp) / 1000); else if (b.timestamp) t = Math.floor(Number(b.timestamp) / 1000); return { time: t, open: Number((lo + Number(b.deltaOpen || 0) / div).toFixed(digits)), high: Number((lo + Number(b.deltaHigh || 0) / div).toFixed(digits)), low: Number(lo.toFixed(digits)), close: Number((lo + Number(b.deltaClose || 0) / div).toFixed(digits)) }; }).sort((a, b2) => a.time - b2.time);
          res.statusCode = 200; res.end(JSON.stringify({ ok: true, symbol: hit.symbolName || hit.name, symbolId: Number(hit.symbolId), timeframe, digits, accountId, isDemo, count: bars.length, bars })); return;
        } catch (e) { if (session) try { session.close(); } catch {} res.statusCode = 500; res.end(JSON.stringify({ error: e?.message || 'Candles request failed' })); }
      });


      // -----------------------------------------------------------------------
      // /api/ctrader/refresh — server-side token refresh
      // -----------------------------------------------------------------------
      server.middlewares.use('/api/ctrader/refresh', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'POST') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return; }

        let rawBody = '';
        req.on('data', (chunk) => { rawBody += chunk; });
        req.on('end', async () => {
          try {
            // Prefer the httpOnly cookie set by /api/ctrader/exchange above,
            // falling back to the JSON body the client sends in dev.
            let refreshToken = '';
            const cookieHeader = req.headers.cookie || '';
            for (const part of cookieHeader.split(';')) {
              const eq = part.indexOf('=');
              if (eq === -1) continue;
              if (part.slice(0, eq).trim() === 'jfx_ctrader_refresh') {
                const rawVal = part.slice(eq + 1).trim();
                try { refreshToken = decodeURIComponent(rawVal); } catch { refreshToken = rawVal; }
              }
            }
            if (!refreshToken) {
              try {
                const parsed = JSON.parse(rawBody || '{}');
                refreshToken = parsed.refresh_token || parsed.refreshToken || '';
              } catch { /* ignore malformed body */ }
            }
            if (!refreshToken) { res.statusCode = 401; res.end(JSON.stringify({ error: 'Missing cTrader session' })); return; }

            const cid = readCtraderEnv('VITE_CTRADER_CLIENT_ID');
            const csec = readCtraderEnv('CTRADER_CLIENT_SECRET') || readCtraderEnv('VITE_CTRADER_CLIENT_SECRET') || process.env.CTRADER_CLIENT_SECRET || '';

            const tokenUrl = new URL('https://openapi.ctrader.com/apps/token');
            tokenUrl.searchParams.set('grant_type', 'refresh_token');
            tokenUrl.searchParams.set('refresh_token', refreshToken);
            tokenUrl.searchParams.set('client_id', cid);
            tokenUrl.searchParams.set('client_secret', csec);

            const tokenRes = await fetch(tokenUrl.toString(), { headers: { Accept: 'application/json' } });
            const data = await tokenRes.json().catch(() => ({}));
            if (!tokenRes.ok || !data.accessToken) {
              console.warn('[cTrader] refresh failed:', tokenRes.status, data?.error || data?.errorCode || '');
              res.statusCode = 502;
              res.end(JSON.stringify({ error: data?.error || 'Refresh failed' }));
              return;
            }

            // Rotate the cookie when cTrader issues a new refresh token.
            if (data.refreshToken) {
              res.setHeader('Set-Cookie', `jfx_ctrader_refresh=${encodeURIComponent(String(data.refreshToken))}; Path=/; HttpOnly; SameSite=Lax`);
            }
            res.statusCode = 200;
            // Respond with both naming conventions so the client and any
            // server-side consumers can read the fields.
            res.end(JSON.stringify({
              access_token: data.accessToken,
              expires_in: data.expiresIn,
              refresh_token: data.refreshToken,
              accessToken: data.accessToken,
              expiresIn: data.expiresIn,
              refreshToken: data.refreshToken,
            }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: err.message || 'Refresh error' }));
          }
        });
      });

      // DEV-ONLY: /api/ctrader/logout — expires the dev refresh cookie.
      // Never deployed: Vercel production uses api/ctrader/logout.ts.
      server.middlewares.use('/api/ctrader/logout', async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'POST') { res.statusCode = 405; res.end(JSON.stringify({ error: 'Method not allowed' })); return; }
        res.setHeader('Set-Cookie', 'jfx_ctrader_refresh=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax');
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true }));
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: './test/setup.ts',
      exclude: ['**/.ref-web/**', '**/.ref-audit/**', '**/.ref-web2/**', '**/node_modules/**', '**/.git/**', 'tests/e2e/**'],
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom'],
            'vendor-charts': ['lightweight-charts'],
            'vendor-tiptap': [
              '@tiptap/react',
              '@tiptap/starter-kit',
              '@tiptap/extension-bubble-menu',
              '@tiptap/extension-image',
              '@tiptap/extension-link',
              '@tiptap/extension-color',
              '@tiptap/extension-text-style',
              '@tiptap/extension-underline',
              '@tiptap/extension-task-list',
              '@tiptap/extension-task-item',
            ],
            'vendor-ui': ['@dnd-kit/core', '@dnd-kit/sortable', 'motion', 'lucide-react'],
          },
        },
      },
      chunkSizeWarningLimit: 600,
    },
    server: {
      port: 3000,
      host: '127.0.0.1',
      // Dev only: never let phones/browsers cache index.html or transforms,
      // otherwise localhost testing shows a stale mix of old and new UI.
      headers: { 'Cache-Control': 'no-store' },
      hmr: {
        host: '127.0.0.1',
        protocol: 'ws',
      },
      proxy: {
        '/ctrader-ws/demo': {
          target: 'wss://demo.ctraderapi.com:5036',
          ws: true,
          changeOrigin: true,
          secure: false,
          rewrite: (path) => '/',
        },
        '/ctrader-ws/live': {
          target: 'wss://live.ctraderapi.com:5036',
          ws: true,
          changeOrigin: true,
          secure: false,
          rewrite: (path) => '/',
        },
        '/api/nvidia': {
          target: 'https://integrate.api.nvidia.com',
          changeOrigin: true,
          secure: true,
          rewrite: () => '/v1/chat/completions',
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq) => {
              const nvidiaKey = readNvidiaKey();
              if (nvidiaKey) {
                proxyReq.setHeader('Authorization', `Bearer ${nvidiaKey}`);
              }
            });
          },
        },
      },
    },
    plugins: [react(), mt5PythonPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
        'use-sync-external-store/shim': path.resolve(__dirname, 'shims/use-sync-external-store/shim'),
      },
    },
    optimizeDeps: {
      noDiscovery: true,
      entries: ['index.html'],
      include: [
        '@dnd-kit/core',
        '@dnd-kit/sortable',
        '@dnd-kit/utilities',
        '@supabase/supabase-js',
        '@tabler/icons-react',
        '@tiptap/react',
        '@tiptap/starter-kit',
        '@tiptap/extension-bubble-menu',
        '@tiptap/extension-color',
        '@tiptap/extension-image',
        '@tiptap/extension-link',
        '@tiptap/extension-placeholder',
        '@tiptap/extension-table',
        '@tiptap/extension-table-cell',
        '@tiptap/extension-table-header',
        '@tiptap/extension-table-row',
        '@tiptap/extension-task-item',
        '@tiptap/extension-task-list',
        '@tiptap/extension-text-style',
        '@tiptap/extension-underline',
        'clsx',
        'lightweight-charts',
        'lucide-react',
        'motion',
        'react',
        'react-dom',
        'react-dom/client',
        'react-joyride',
        'react-markdown',
        'recharts',
        'remark-gfm',
        'tailwind-merge',
      ],
    },
  };
});
