export const BASE = 'https://www.stundenplan24.de';
export const SCHOOL_RE = /^\d{5,10}$/;
export const FILE_RE = /^(PlanKl\d{8}|Klassen)\.xml$/;
const MAX_BYTES = 3e6;

export function decode(buf) {
  const head = new TextDecoder('latin1').decode(buf.subarray(0, 200));
  const enc = (head.match(/encoding=["']([\w-]+)["']/i) || [])[1] || 'utf-8';
  const latin = /^(iso-8859-1|iso-8859-15|latin1|windows-1252)$/i.test(enc);
  return new TextDecoder(latin ? 'windows-1252' : 'utf-8').decode(buf).replace(/^\uFEFF/, '');
}
export const looksLikePlan = (xml) => /<Kopf[\s>/]/.test(xml) && /<Klassen[\s>/]/.test(xml);

export async function fetchPlanFile({ school, user, pass, file }, opts = {}) {
  const doFetch = opts.fetch || fetch;
  const auth = 'Basic ' + Buffer.from(`${user}:${pass}`, 'utf8').toString('base64');
  let r;
  try {
    r = await doFetch(`${opts.base || BASE}/${school}/mobil/mobdaten/${file}`, {
      headers: { authorization: auth, 'user-agent': 'Indiware', accept: 'application/xml, text/xml' },
      signal: AbortSignal.timeout(opts.timeout || 10000),
    });
  } catch {
    return { status: 502, error: 'stundenplan24.de ist gerade nicht erreichbar.' };
  }
  if (r.status === 401 || r.status === 403) return { status: 401, error: 'Benutzer oder Passwort stimmen nicht.' };
  if (r.status === 404) return { none: true, status: 404, error: file === 'Klassen.xml' ? 'Zu dieser Schulnummer gibt es keinen Plan.' : 'Für diesen Tag gibt es keinen Plan.' };
  if (!r.ok) return { status: 502, error: `stundenplan24.de antwortet mit ${r.status}.` };
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) return { status: 502, error: 'Plan zu groß' };
  const xml = decode(buf);
  if (!looksLikePlan(xml)) return { status: 502, error: 'Unerwartete Antwort von stundenplan24.de.' };
  return { xml };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unent = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()]));
const attrsOf = (s) => { const a = {}; String(s || '').replace(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g, (_, k, __, d, q) => { a[k] = unent(d ?? q); return ''; }); return a; };
function all(xml, tag) {
  const out = []; const re = new RegExp(`<${tag}(\\s[^>]*?)?(/>|>([\\s\\S]*?)</${tag}>)`, 'g');
  let m; while ((m = re.exec(xml || ''))) out.push({ attrs: attrsOf(m[1]), inner: m[3] ?? '' });
  return out;
}
const one = (xml, tag) => all(xml, tag)[0];
const text = (xml, tag) => { const e = one(xml, tag); return e ? unent(e.inner.replace(/<[^>]*>/g, '')).trim() : ''; };
const vpTime = (s) => { const m = String(s || '').match(/(\d{1,2})[:.](\d{2})/); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : ''; };

export function classNames(xml) { return all((one(xml, 'Klassen') || {}).inner, 'Kl').map((k) => text(k.inner, 'Kurz')).filter(Boolean); }

export function parsePlan(xml, cls) {
  const kopf = (one(xml, 'Kopf') || {}).inner || '';
  const stamp = text(kopf, 'zeitstempel');
  const info = all((one(xml, 'ZusatzInfo') || {}).inner, 'ZiZeile').map((z) => unent(z.inner).trim()).filter(Boolean);
  const kl = all((one(xml, 'Klassen') || {}).inner, 'Kl').find((k) => text(k.inner, 'Kurz') === cls);
  if (!kl) return { stamp, info, lessons: [], units: [], missing: true };
  const times = {};
  all((one(kl.inner, 'KlStunden') || {}).inner, 'KlSt').forEach((s) => { times[unent(s.inner).trim()] = [vpTime(s.attrs.ZeitVon), vpTime(s.attrs.ZeitBis)]; });
  const units = all((one(kl.inner, 'Unterricht') || {}).inner, 'UeNr').map((u) => ({ nr: unent(u.inner).trim(), fa: u.attrs.UeFa || '', le: u.attrs.UeLe || '', gr: u.attrs.UeGr || '' })).filter((u) => u.nr);
  const lessons = all((one(kl.inner, 'Pl') || {}).inner, 'Std').map(({ inner }) => {
    const st = text(inner, 'St'); const tm = times[st] || [];
    const f = (n) => { const e = one(inner, n); return { v: e ? unent(e.inner).trim() : '', ch: !!(e && /geaendert/i.test(e.attrs[`${n}Ae`] || '')) }; };
    const fa = f('Fa'); const le = f('Le'); const ra = f('Ra'); const inf = text(inner, 'If');
    const cancel = fa.v === '---' || (!fa.v && fa.ch) || (/f(ä|ae)llt aus|entf(ä|ae)llt/i.test(inf) && !le.ch && !ra.ch && !/statt|verlegt|für /i.test(inf));
    return {
      st, start: vpTime(text(inner, 'Beginn')) || tm[0] || '', end: vpTime(text(inner, 'Ende')) || tm[1] || '',
      fa: fa.v === '---' ? '' : fa.v, le: le.v, ra: ra.v, faC: fa.ch, leC: le.ch, raC: ra.ch,
      nr: text(inner, 'Nr'), ku: text(inner, 'Ku2'), info: inf, cancel, changed: cancel || fa.ch || le.ch || ra.ch || !!inf,
    };
  });
  return { stamp, info, lessons, units };
}

export function mine(day, courses) {
  if (!day) return [];
  if (!Array.isArray(courses)) return day.lessons;
  const units = day.units || []; const lc = (x) => String(x || '').trim().toLowerCase();
  const known = new Set(units.map((u) => u.nr));
  const my = units.filter((u) => courses.includes(u.nr));
  const allGr = new Set(units.map((u) => lc(u.gr)).filter(Boolean)); const myGr = new Set(my.map((u) => lc(u.gr)).filter(Boolean));
  const allFa = new Set(units.map((u) => lc(u.fa)).filter(Boolean)); const myFa = new Set(my.map((u) => lc(u.fa)).filter(Boolean));
  const word = (text, t) => t && new RegExp(`(^|[^a-z0-9äöüß])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9äöüß])`, 'i').test(text);
  const teacherOk = (l, group) => {
    const mineLe = new Set(group.filter((u) => courses.includes(u.nr)).map((u) => lc(u.le)).filter(Boolean));
    const other = [...new Set(group.filter((u) => !courses.includes(u.nr)).map((u) => lc(u.le)).filter((t) => t && !mineLe.has(t)))];
    if (!other.length) return true;
    const le = lc(l.le);
    if (le && !l.leC) return !other.includes(le);
    const inf = lc(l.info);
    return !(other.some((t) => word(inf, t)) && ![...mineLe].some((t) => word(inf, t)));
  };
  return day.lessons.filter((l) => {
    if (l.nr && known.has(l.nr)) return courses.includes(l.nr);
    if (l.ku && allGr.has(lc(l.ku))) return myGr.has(lc(l.ku)) && teacherOk(l, units.filter((u) => lc(u.gr) === lc(l.ku)));
    if (l.fa && allFa.has(lc(l.fa))) return myFa.has(lc(l.fa)) && teacherOk(l, units.filter((u) => lc(u.fa) === lc(l.fa) && !u.gr));
    return true;
  });
}

const FACH = { MA: 'Mathe', M: 'Mathe', DE: 'Deutsch', D: 'Deutsch', EN: 'Englisch', E: 'Englisch', FR: 'Französisch', F: 'Französisch', LA: 'Latein', L: 'Latein', SN: 'Spanisch', SPA: 'Spanisch', RU: 'Russisch', SP: 'Sport', BIO: 'Biologie', BI: 'Biologie', CH: 'Chemie', PH: 'Physik', GE: 'Geschichte', G: 'Geschichte', GEO: 'Geografie', EK: 'Erdkunde', IF: 'Informatik', INF: 'Informatik', KU: 'Kunst', MU: 'Musik', RE: 'Religion', REL: 'Religion', EV: 'Ev. Religion', KR: 'Kath. Religion', ETH: 'Ethik', ET: 'Ethik', PL: 'Philosophie', PO: 'Politik', POL: 'Politik', GK: 'Gemeinschaftskunde', SOWI: 'Sozialwissenschaften', WI: 'Wirtschaft', WR: 'Wirtschaft/Recht', AST: 'Astronomie', DS: 'Darstellendes Spiel', TC: 'Technik', TE: 'Technik' };
export const fach = (k) => { const b = String(k || '').replace(/\d+$/, '').toUpperCase(); return FACH[b] || k; };
export function subjectOf(day, l) {
  const u = (day.units || []).find((x) => x.nr === l.nr) || {};
  return fach(l.fa || u.fa || '') || 'Stunde';
}
