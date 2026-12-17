// Subtítulos automáticos desde OpenSubtitles.com (API REST v1).
//
// Reglas de OpenSubtitles para integradores: una sola clave de API por aplicación (la de LocalFlix, abajo),
// y cada persona inicia sesión con su propia cuenta gratuita (20 descargas por día). Los subtítulos se
// guardan al lado del video, para quien los pidió. Hay que mostrar el crédito "Subtitles provided by
// OpenSubtitles.com" donde se buscan.

import fs from 'node:fs';
import path from 'node:path';
import { config, saveConfig, DATA } from './config.js';
import { externalSubs, fullInfo } from './media.js';
import { JsonStore } from './util.js';

// Clave de la aplicación LocalFlix en OpenSubtitles (sección "API consumers" del perfil del desarrollador).
// Se puede reemplazar en config.json → "opensubtitles": { "apiKey": "…" }.
const APP_KEY = '';
const UA = 'LocalFlix v1.0';
const API = 'https://api.opensubtitles.com/api/v1';

// Código de idioma de LocalFlix (ISO 639-2, como en los .mkv) -> código de OpenSubtitles.
const OS_LANG = { spa: 'es', eng: 'en', fre: 'fr', ger: 'de', ita: 'it', por: 'pt-PT', jpn: 'ja', dut: 'nl', rus: 'ru', pol: 'pl', swe: 'sv', dan: 'da', fin: 'fi', nor: 'no', kor: 'ko', chi: 'zh-CN', ara: 'ar', tur: 'tr', heb: 'he', gre: 'el', cze: 'cs', hun: 'hu', rum: 'ro', ukr: 'uk', cat: 'ca' };
const L3 = { es: 'spa', en: 'eng', fr: 'fre', de: 'ger', it: 'ita', pt: 'por', ja: 'jpn', fra: 'fre', deu: 'ger' };
const norm = (l) => L3[l] || l || '';

const opts = () => config.opensubtitles || {};
const apiKey = () => opts().apiKey || APP_KEY;
export const wantedLang = () => norm((config.preferredSubLang || 'spa').toLowerCase());

export function status() {
  const o = opts();
  return {
    available: !!apiKey(),
    user: o.username || '',
    configured: !!(apiKey() && o.username && o.password),
    auto: o.auto !== false,
    pausedUntil: state.data.pausedUntil > Date.now() ? state.data.pausedUntil : 0,
    lang: wantedLang(),
  };
}

// ---------- llamadas a la API ----------

let session = null; // { token, base, at, user }

async function call(method, url, { body, auth } = {}) {
  const headers = { Accept: '*/*', 'Api-Key': apiKey(), 'User-Agent': UA };
  if (body) headers['Content-Type'] = 'application/json';
  if (auth && session) headers.Authorization = `Bearer ${session.token}`;
  const base = auth && session ? `https://${session.base}/api/v1` : API;
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {}
  if (!r.ok) {
    const e = new Error((j && (j.message || (j.errors && j.errors.join(' ')))) || `OpenSubtitles respondió ${r.status}`);
    e.status = r.status;
    e.body = j;
    throw e;
  }
  return j;
}

async function login(force = false) {
  const o = opts();
  if (!o.username || !o.password) throw new Error('Falta la cuenta de OpenSubtitles: cárgala en la pantalla de carpetas, en la PC.');
  if (!force && session && session.user === o.username && Date.now() - session.at < 20 * 3600e3) return session;
  const j = await call('POST', '/login', { body: { username: o.username, password: o.password } });
  session = { token: j.token, base: j.base_url || 'api.opensubtitles.com', at: Date.now(), user: o.username, allowed: j.user && j.user.allowed_downloads, level: j.user && j.user.level };
  return session;
}

/** Prueba y guarda la cuenta (se llama desde la pantalla de carpetas). */
export async function setAccount(username, password) {
  if (!apiKey()) throw new Error('Esta copia de LocalFlix no tiene clave de API de OpenSubtitles.');
  const prev = opts();
  saveConfig({ opensubtitles: { ...prev, username: String(username || '').trim(), password: String(password || '') } });
  session = null;
  try {
    const s = await login(true);
    return { ok: true, user: s.user, allowed: s.allowed, level: s.level };
  } catch (e) {
    saveConfig({ opensubtitles: prev });
    session = null;
    if (e.status === 401) throw new Error('Usuario o contraseña de OpenSubtitles incorrectos.');
    if (e.status === 403) throw new Error(`OpenSubtitles rechazó la clave de API de LocalFlix (${e.message}).`);
    throw e;
  }
}

export function clearAccount() {
  const { username, password, ...rest } = opts();
  saveConfig({ opensubtitles: rest });
  session = null;
}

// ---------- huella del archivo (moviehash de OpenSubtitles) ----------
// Tamaño del archivo + suma de los primeros y últimos 64 KB leídos como enteros de 64 bits, módulo 2^64.

export function moviehash(file) {
  const CHUNK = 65536;
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < CHUNK * 2) return null;
    let h = BigInt(size);
    const buf = Buffer.alloc(CHUNK);
    for (const pos of [0, size - CHUNK]) {
      fs.readSync(fd, buf, 0, CHUNK, pos);
      for (let i = 0; i < CHUNK; i += 8) h = (h + buf.readBigUInt64LE(i)) & 0xffffffffffffffffn;
    }
    return h.toString(16).padStart(16, '0');
  } finally {
    fs.closeSync(fd);
  }
}

// ---------- búsqueda ----------

// La API pide los parámetros en orden alfabético y en minúsculas para no redirigir.
const qs = (o) =>
  Object.keys(o)
    .filter((k) => o[k] !== undefined && o[k] !== '')
    .sort()
    .map((k) => `${k}=${encodeURIComponent(String(o[k]).toLowerCase()).replace(/%20/g, '+')}`)
    .join('&');

const words = (s) => new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1));

function score(sub, item) {
  const a = sub.attributes || {};
  let s = 0;
  if (a.moviehash_match) s += 1000;
  if (a.from_trusted) s += 50;
  if (a.hearing_impaired) s -= 30;
  if (a.foreign_parts_only) s -= 500;
  if (a.ai_translated || a.machine_translated) s -= 200;
  const fileWords = words(item.file);
  for (const w of words(a.release)) if (fileWords.has(w)) s += 10;
  s += Math.min(100, Math.log10((a.download_count || 0) + 1) * 25);
  return s;
}

async function search(item, showName) {
  const lang = OS_LANG[wantedLang()] || 'es';
  const base = { ai_translated: 'exclude', foreign_parts_only: 'exclude', languages: lang };
  const hash = moviehash(item.path);
  const tries = [];
  if (hash) tries.push({ ...base, moviehash: hash, moviehash_match: 'only' });
  if (item.type === 'episode') {
    tries.push({ ...base, query: showName, season_number: item.season, episode_number: item.episode, type: 'episode' });
  } else {
    tries.push({ ...base, query: item.title, type: 'movie', year: item.year || undefined });
  }
  for (const q of tries) {
    const j = await call('GET', `/subtitles?${qs(q)}`);
    let list = (j && j.data) || [];
    if (item.type === 'episode') {
      // Por nombre puede devolver otro episodio: solo aceptamos el que coincide.
      list = list.filter((x) => {
        const f = (x.attributes && x.attributes.feature_details) || {};
        return q.moviehash || (f.season_number === item.season && f.episode_number === item.episode);
      });
    }
    list = list.filter((x) => x.attributes && x.attributes.files && x.attributes.files.length === 1);
    if (list.length) return list.sort((a, b) => score(b, item) - score(a, item))[0];
    await new Promise((r) => setTimeout(r, 300)); // límite de la API: 5 pedidos por segundo
  }
  return null;
}

// ---------- descarga ----------

function hasWanted(info) {
  const want = wantedLang();
  return info.subs.some((s) => norm(s.lang) === want && !s.forced && (s.text || s.image));
}

async function downloadOne(item, showName) {
  const info = await fullInfo(item);
  if (hasWanted(info)) return { status: 'skip' };
  const best = await search(item, showName);
  if (!best) return { status: 'none' };
  await login();
  let d;
  try {
    d = await call('POST', '/download', { body: { file_id: best.attributes.files[0].file_id }, auth: true });
  } catch (e) {
    if (e.status === 401) {
      await login(true);
      d = await call('POST', '/download', { body: { file_id: best.attributes.files[0].file_id }, auth: true });
    } else throw e;
  }
  const r = await fetch(d.link, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`No se pudo bajar el archivo (${r.status})`);
  const text = Buffer.from(await r.arrayBuffer());
  const lang2 = OS_LANG[wantedLang()] ? OS_LANG[wantedLang()].slice(0, 2) : wantedLang();
  const out = path.join(path.dirname(item.path), `${path.parse(item.path).name}.${lang2}.opensubtitles.srt`);
  fs.writeFileSync(out, text);
  return { status: 'ok', remaining: d.remaining, reset: d.reset_time, hashMatch: !!best.attributes.moviehash_match, file: path.basename(out) };
}

// ---------- tarea en segundo plano (una a la vez) ----------

// Recuerda qué no se encontró (para no buscarlo de nuevo en cada escaneo) y hasta cuándo esperar si se acabó la cuota.
const state = new JsonStore(path.join(DATA, 'opensubs.json'), { none: {}, pausedUntil: 0 });
const RETRY_NONE_MS = 7 * 86400e3;

// OpenSubtitles renueva las descargas a medianoche UTC.
function nextReset() {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5);
}

let job = { running: false };

export const jobStatus = () => ({ ...job, items: undefined });

/** entries: [{ item, showName }] (showName solo para episodios). */
export function startJob(entries, label, { auto = false } = {}) {
  if (job.running) throw new Error('Ya se están buscando subtítulos. Espera a que termine.');
  if (!status().configured) throw new Error('Falta la cuenta de OpenSubtitles: cárgala en la pantalla de carpetas, en la PC.');
  job = { running: true, auto, label, total: entries.length, done: 0, ok: 0, none: 0, skip: 0, failed: 0, remaining: null, message: '', startedAt: Date.now() };
  (async () => {
    for (const { item: it, showName } of entries) {
      try {
        const r = await downloadOne(it, showName);
        job[r.status]++;
        if (r.status === 'none') state.data.none[it.id] = Date.now();
        else delete state.data.none[it.id];
        state.save();
        if (r.remaining != null) job.remaining = r.remaining;
        if (r.status === 'ok') console.log(`[subs] ${r.file}${r.hashMatch ? ' (coincidencia exacta)' : ''} · quedan ${r.remaining}`);
      } catch (e) {
        job.failed++;
        job.message = e.message;
        console.warn(`[subs] ${it.file}: ${e.message}`);
        // Cuota agotada o cuenta inválida: no tiene sentido seguir.
        if (e.status === 406 || e.status === 401 || e.status === 403) {
          job.stopped = true;
          if (e.status === 406) {
            // Cuota del día agotada: el modo automático sigue mañana con los que faltan.
            state.data.pausedUntil = nextReset();
            state.save();
            job.message = `Se terminaron las descargas de hoy. Sigue sola después de las ${new Date(state.data.pausedUntil).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}.`;
          }
          break;
        }
      }
      job.done++;
      await new Promise((r) => setTimeout(r, 400));
    }
    job.running = false;
    job.finishedAt = Date.now();
  })();
  return jobStatus();
}

// ---------- modo automático ----------
// Después de cada escaneo de la biblioteca (y una vez por hora) busca lo que falte, sin tocar ningún botón.

export async function autoRun(listEntries) {
  const s = status();
  if (!s.configured || !s.auto || job.running) return;
  if (state.data.pausedUntil > Date.now()) return;
  const now = Date.now();
  const pending = [];
  for (const e of listEntries()) {
    if (now - (state.data.none[e.item.id] || 0) < RETRY_NONE_MS) continue;
    const info = await fullInfo(e.item).catch(() => null);
    if (info && !hasWanted(info)) pending.push(e);
  }
  if (!pending.length) return;
  console.log(`[subs] búsqueda automática: ${pending.length} video(s) sin subtítulos en ${s.lang}`);
  startJob(pending, 'automático', { auto: true });
}

export function setAuto(on) {
  saveConfig({ opensubtitles: { ...opts(), auto: !!on } });
}

export { externalSubs };
