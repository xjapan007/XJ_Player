/**
 * Client minimal pour les portails Stalker / MAG (MAC).
 * Dans l'app native, fetch peut envoyer les en-têtes Cookie / Authorization : pas besoin de proxy.
 */
import type { Channel, StalkerProfile } from '../types';

const MAG_UA =
  'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3';

export interface StalkerSession {
  root: string;
  mac: string;
  endpoint: string | null;
  token: string | null;
}

export const normalizeMac = (m: string): string | null => {
  const hex = String(m || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  return hex.length === 12 ? hex.match(/.{2}/g)!.join(':') : null;
};

const rootOf = (portalUrl: string) => {
  let u = portalUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  return u.replace(/\/c(\/index\.html)?$/i, '').replace(/\/(portal|server\/load)\.php$/i, '');
};

const headers = (s: StalkerSession): Record<string, string> => {
  const h: Record<string, string> = {
    'User-Agent': MAG_UA,
    'X-User-Agent': 'Model: MAG250; Link: WiFi',
    Cookie: `mac=${encodeURIComponent(s.mac)}; stb_lang=fr; timezone=Europe%2FParis`,
    Referer: s.root + '/c/',
    Accept: '*/*',
  };
  if (s.token) h.Authorization = 'Bearer ' + s.token;
  return h;
};

const call = async (s: StalkerSession, endpoint: string, params: Record<string, string>) => {
  const q = Object.entries({ ...params, JsHttpRequest: '1-xml' })
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  const res = await fetch(`${endpoint}?${q}`, { headers: headers(s) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { throw new Error('auth: ' + text.slice(0, 60)); }
  return json && json.js !== undefined ? json.js : json;
};

export const handshake = async (s: StalkerSession) => {
  const candidates = s.endpoint
    ? [s.endpoint]
    : [s.root + '/portal.php', s.root + '/server/load.php', s.root + '/stalker_portal/server/load.php'];
  let lastErr: any;
  for (const ep of candidates) {
    try {
      s.token = null;
      const js = await call(s, ep, { type: 'stb', action: 'handshake', token: '' });
      if (js && js.token) {
        s.endpoint = ep;
        s.token = js.token;
        try {
          await call(s, ep, {
            type: 'stb', action: 'get_profile', hd: '1', sn: s.mac.replace(/:/g, ''), stb_type: 'MAG250',
            client_type: 'STB', image_version: '218', auth_second_step: '1', hw_version: '1.7-BD-00',
            not_valid_token: '0', api_signature: '262', timestamp: String(Math.floor(Date.now() / 1000)),
          });
        } catch {}
        return;
      }
    } catch (e) { lastErr = e; }
  }
  throw new Error(`Connexion au portail impossible (${lastErr?.message || 'pas de jeton'}). Vérifiez l'URL et la MAC.`);
};

const api = async (s: StalkerSession, params: Record<string, string>) => {
  try {
    const js = await call(s, s.endpoint!, params);
    if (typeof js === 'string' && /authori[sz]ation failed/i.test(js)) throw new Error('auth');
    return js;
  } catch (e: any) {
    await handshake(s); // jeton expiré : on se reconnecte une fois
    return call(s, s.endpoint!, params);
  }
};

export const openStalker = async (profile: StalkerProfile): Promise<StalkerSession> => {
  const mac = normalizeMac(profile.macAddress);
  if (!mac) throw new Error('Adresse MAC invalide');
  const s: StalkerSession = { root: rootOf(profile.portalUrl), mac, endpoint: null, token: null };
  await handshake(s);
  return s;
};

const asArr = (x: any): any[] => (Array.isArray(x) ? x : x && Array.isArray(x.data) ? x.data : []);

/** Chaînes en direct. L'URL est "stalker:<cmd>" : le vrai lien est créé au moment de la lecture. */
export const getStalkerChannels = async (s: StalkerSession): Promise<Channel[]> => {
  const [genres, channels] = await Promise.all([
    api(s, { type: 'itv', action: 'get_genres' }).catch(() => []),
    api(s, { type: 'itv', action: 'get_all_channels' }),
  ]);
  const g = new Map(asArr(genres).map((x: any) => [String(x.id), x.title]));
  return asArr(channels).map((c: any) => ({
    id: 'st:' + c.id,
    name: c.name,
    url: 'stalker:' + c.cmd,
    logo: /^https?:\/\//i.test(c.logo || '') ? c.logo : undefined,
    group: (g.get(String(c.tv_genre_id)) as string) || 'Live TV',
  }));
};

export const createStalkerLink = async (s: StalkerSession, cmd: string, type: 'itv' | 'vod' = 'itv'): Promise<string> => {
  const js = await api(s, { type, action: 'create_link', cmd, series: '', forced_storage: 'undefined', disable_ad: '0', download: '0' });
  const url = String(js?.cmd || '').replace(/^(ffmpeg|ffrt\d*|auto)\s+/i, '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Lien de lecture refusé par le portail');
  return url;
};
