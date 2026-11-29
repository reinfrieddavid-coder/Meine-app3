const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
export const VVO = 'https://webapi.vvo-online.de';
const STOP_RE = /^(\d{5,9}|de:\d{5}:\d{1,6}(:\d{1,6}){0,2})$/;
const HEADERS = { 'content-type': 'application/json;charset=UTF-8', accept: 'application/json', 'user-agent': 'Planer-Tagesplaner' };

export const vvoDate = (s) => { const m = /Date\((-?\d+)/.exec(String(s || '')); return m ? Number(m[1]) : null; };

export function parsePoint(p) {
  const f = String(p).split('|');
  if (!/^\d{5,9}$/.test(f[0] || '') || !f[3]) return null;
  return { id: f[0], name: f[3], place: f[2] || 'Dresden' };
}

export function departure(d, now = Date.now()) {
  const sched = vvoDate(d.ScheduledTime); const real = vvoDate(d.RealTime);
  const state = String(d.State || '');
  const cancelled = state === 'Cancelled' || (Array.isArray(d.CancelReasons) && d.CancelReasons.length > 0 && !real);
  const at = real ?? sched;
  return {
    line: String(d.LineName || '').slice(0, 12), dir: String(d.Direction || '').slice(0, 60),
    platform: d.Platform && d.Platform.Name ? String(d.Platform.Name).slice(0, 12) : '', mot: String(d.Mot || ''),
    sched, real, at, delay: real != null && sched != null ? Math.round((real - sched) / 60000) : null,
    state, cancelled, live: real != null, past: at != null && at < now - 60e3,
  };
}

async function upstream(url, init, opts) {
  try {
    const r = await (opts.fetch || fetch)(url, { ...init, headers: HEADERS, signal: AbortSignal.timeout(opts.timeout || 8000) });
    if (!r.ok) return { error: `VVO antwortet mit ${r.status}.`, status: 502 };
    return { data: await r.json() };
  } catch {
    return { error: 'VVO ist gerade nicht erreichbar.', status: 502 };
  }
}

export async function handle(req, opts = {}) {
  if (req.method !== 'POST') return json({ error: 'Methode nicht erlaubt' }, 405);
  let b;
  try { b = await req.json(); } catch { return json({ error: 'Kein gültiges JSON' }, 400); }
  const base = opts.base || VVO;

  if (b && b.op === 'find') {
    const q = String(b.q || '').trim();
    if (q.length < 2 || q.length > 60) return json({ error: 'Mindestens zwei Buchstaben eingeben.' }, 400);
    const u = `${base}/tr/pointfinder?${new URLSearchParams({ query: q, stopsOnly: 'true', limit: '12', format: 'json' })}`;
    const r = await upstream(u, { method: 'GET' }, opts);
    if (r.error) return json({ error: r.error }, r.status);
    const stops = (r.data.Points || []).map(parsePoint).filter(Boolean);
    stops.sort((x, y) => (x.place === 'Dresden' ? 0 : 1) - (y.place === 'Dresden' ? 0 : 1));
    return json({ stops: stops.slice(0, 10) });
  }

  if (b && b.op === 'dm') {
    const stop = String(b.stop || '').trim();
    if (!STOP_RE.test(stop)) return json({ error: 'Ungültige Haltestelle' }, 400);
    const n = Math.max(1, Math.min(60, Number(b.n) || 30));
    const r = await upstream(`${base}/dm`, { method: 'POST', body: JSON.stringify({ stopid: stop, limit: n, shorttermchanges: true, isarrival: false, mentzonly: false, format: 'json' }) }, opts);
    if (r.error) return json({ error: r.error }, r.status);
    const d = r.data || {};
    if (d.Status && d.Status.Code && d.Status.Code !== 'Ok') return json({ error: d.Status.Message === 'stop invalid' ? 'Haltestelle nicht gefunden.' : 'Für diese Haltestelle gibt es gerade keine Abfahrten.', name: d.Name || '', deps: [] }, 200);
    const now = opts.now ? opts.now() : Date.now();
    const deps = (d.Departures || []).map((x) => departure(x, now)).filter((x) => x.at != null && !x.past);
    return json({ name: String(d.Name || ''), place: String(d.Place || ''), deps });
  }

  return json({ error: 'Unbekannte Aktion' }, 400);
}

export default async (req) => handle(req);

export const config = { path: '/api/dvb' };
