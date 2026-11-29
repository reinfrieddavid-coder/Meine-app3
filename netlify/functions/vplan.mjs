import { FILE_RE, SCHOOL_RE, fetchPlanFile } from '../lib/vplan.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export async function handle(req, opts = {}) {
  if (req.method !== 'POST') return json({ error: 'Methode nicht erlaubt' }, 405);
  let b;
  try { b = await req.json(); } catch { return json({ error: 'Kein gültiges JSON' }, 400); }
  const school = String((b && b.school) || '').trim();
  const user = String((b && b.user) || '').trim();
  const pass = String((b && b.pass) || '');
  const file = String((b && b.file) || '');
  if (!SCHOOL_RE.test(school)) return json({ error: 'Die Schulnummer besteht aus Ziffern, z. B. 10123456.' }, 400);
  if (!user || user.length > 100 || !pass || pass.length > 200) return json({ error: 'Benutzer und Passwort fehlen.' }, 400);
  if (!FILE_RE.test(file)) return json({ error: 'Ungültige Datei' }, 400);
  const r = await fetchPlanFile({ school, user, pass, file }, opts);
  if (r.xml) return new Response(r.xml, { status: 200, headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'no-store' } });
  return json(r.none ? { none: true, error: r.error } : { error: r.error }, r.status);
}

export default async (req) => handle(req);

export const config = { path: '/api/vplan' };
