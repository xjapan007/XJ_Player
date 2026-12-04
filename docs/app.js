/* Super XJ Player — PWA (vanilla JS, aucune étape de build). */
(() => {
  'use strict';
  const VERSION = '1.2.0';
  // Proxy Cloudflare du propriétaire, utilisé par défaut (modifiable dans ⚙ Réglages)
  const DEFAULT_PROXY = 'https://xj-player.brunomiguel050678.workers.dev';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const PAGE = 100;

  // ---------- Stockage ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('xj.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('xj.' + k, JSON.stringify(v)); } catch (e) { toast('Stockage plein : ' + e.message); } },
  };

  // IndexedDB : contenu brut des playlists (fichiers importés + cache hors-ligne)
  const idb = (() => {
    let dbp;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('xj-player', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('blobs');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const tx = async (mode, fn) => {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction('blobs', mode);
        const req = fn(t.objectStore('blobs'));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(t.error);
      });
    };
    return {
      get: (k) => tx('readonly', (s) => s.get(k)).catch(() => undefined),
      set: (k, v) => tx('readwrite', (s) => s.put(v, k)).catch(() => undefined),
      del: (k) => tx('readwrite', (s) => s.delete(k)).catch(() => undefined),
    };
  })();

  // ---------- État ----------
  const state = {
    profiles: store.get('profiles', []),
    settings: store.get('settings', { proxy: DEFAULT_PROXY, proxyAll: false }),
    profile: null,
    data: { live: [], movies: [], series: [] },
    lazy: null,          // Stalker : { movies: [{id,title}], series: [...] } catégories chargées à la demande
    lazyCache: {},       // 'movies:12' -> items
    stalker: null,       // session Stalker
    favs: new Map(),     // id -> objet
    tab: 'live',
    filtered: [],
    rendered: 0,
    viewStack: ['profiles'],
    current: null,
    seriesOpen: null,
  };

  // ---------- Utilitaires ----------
  let toastTimer;
  function toast(msg, ms = 3500) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }
  function loading(on, text = 'Chargement…') {
    $('#loader').classList.toggle('hidden', !on);
    $('#loader-text').textContent = text;
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const isHttpsPage = location.protocol === 'https:';
  const isHttp = (u) => /^http:\/\//i.test(u);
  const b64 = (str) => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const proxyBase = () => (state.settings.proxy || '').trim();
  const hasProxy = () => !!proxyBase();
  /** URL passant par le proxy ; `headers` sont transmis au serveur IPTV (Cookie, User-Agent…). */
  function proxify(url, headers) {
    const p = proxyBase();
    if (!p) return url;
    try {
      const u = new URL(/^https?:\/\//i.test(p) ? p : 'https://' + p);
      u.searchParams.set('url', url);
      if (headers) u.searchParams.set('h', b64(JSON.stringify(headers)));
      return u.toString();
    } catch { return url; }
  }
  const mustProxy = (url) => hasProxy() && ((isHttpsPage && isHttp(url)) || state.settings.proxyAll);
  const blockedWithoutProxy = (url) => isHttpsPage && isHttp(url) && !hasProxy();

  async function fetchText(url, { headers, forceProxy } = {}) {
    if (forceProxy && !hasProxy()) throw new Error('Ce type de profil a besoin du proxy : voir ⚙ Réglages.');
    const tries = forceProxy || mustProxy(url) ? [proxify(url, headers)] : hasProxy() ? [url, proxify(url, headers)] : [url];
    let lastErr;
    for (const u of tries) {
      try {
        const r = await fetch(u, { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status + (r.status === 403 && u !== url ? ' (proxy refusé : vérifiez son adresse)' : ''));
        return await r.text();
      } catch (e) { lastErr = e; }
    }
    if (blockedWithoutProxy(url)) {
      throw new Error("Adresse en http:// bloquée par le navigateur (la page est en https). Installez le proxy dans ⚙ Réglages, ou importez la playlist en fichier.");
    }
    if (!hasProxy() && lastErr instanceof TypeError) {
      throw new Error("Le serveur refuse les requêtes du navigateur (CORS). Installez le proxy dans ⚙ Réglages, ou importez la playlist en fichier.");
    }
    throw new Error(lastErr ? lastErr.message : 'Erreur réseau');
  }
  async function fetchJSON(url, opts) {
    const t = await fetchText(url, opts);
    try { return JSON.parse(t); } catch { throw new Error('Réponse invalide du serveur' + (t ? ' : ' + t.slice(0, 80) : '')); }
  }

  // ---------- Vues / navigation ----------
  const VIEWS = ['profiles', 'browse', 'series', 'settings'];
  function show(view, push = true) {
    VIEWS.forEach((v) => $('#view-' + v).classList.toggle('hidden', v !== view));
    if (push && state.viewStack[state.viewStack.length - 1] !== view) {
      state.viewStack.push(view);
      history.pushState({ v: view }, '');
    }
    $('#btn-back').classList.toggle('hidden', view === 'profiles');
    $('#title').textContent =
      view === 'browse' ? (state.profile?.name || 'XJ Player') :
      view === 'series' ? (state.seriesOpen?.name || 'Série') :
      view === 'settings' ? 'Réglages' : 'Super XJ Player';
    window.scrollTo(0, 0);
  }
  let ignorePop = false;
  window.addEventListener('popstate', () => {
    if (ignorePop) { ignorePop = false; return; }
    if (!$('#player').classList.contains('hidden')) { closePlayer(false); return; }
    if (state.viewStack.length > 1) {
      state.viewStack.pop();
      show(state.viewStack[state.viewStack.length - 1], false);
    }
  });
  $('#btn-back').onclick = () => history.back();
  $('#btn-settings').onclick = () => { fillSettings(); show('settings'); };

  // ---------- Profils ----------
  const form = $('#profile-form');
  function syncFormType() {
    const type = form.type.value;
    $$('[data-for]', form).forEach((d) => d.classList.toggle('hidden', d.dataset.for !== type));
  }
  form.type.onchange = syncFormType;

  function resetForm() {
    form.reset();
    form.id.value = '';
    form.type.disabled = false;
    $('#form-title').textContent = 'Ajouter un profil';
    $('#btn-save').textContent = 'Ajouter';
    $('#btn-cancel').classList.add('hidden');
    syncFormType();
  }
  $('#btn-cancel').onclick = resetForm;

  function normMac(m) {
    const hex = String(m || '').toUpperCase().replace(/[^0-9A-F]/g, '');
    return hex.length === 12 ? hex.match(/.{2}/g).join(':') : null;
  }

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const type = form.type.value;
    const id = form.id.value || uid();
    const name = form.name.value.trim();
    if (!name) return toast('Donnez un nom au profil');
    const p = { id, name, type };
    const withScheme = (u) => (/^https?:\/\//i.test(u) ? u : 'http://' + u);
    if (type === 'm3u') {
      p.url = form.url.value.trim();
      if (!p.url) return toast("Indiquez l'URL M3U");
    } else if (type === 'xtream') {
      p.serverUrl = withScheme(form.serverUrl.value.trim().replace(/\/+$/, ''));
      p.username = form.username.value.trim();
      p.password = form.password.value;
      if (!form.serverUrl.value.trim() || !p.username) return toast('Serveur et utilisateur requis');
    } else if (type === 'stalker') {
      if (!form.portalUrl.value.trim()) return toast("Indiquez l'URL du portail");
      p.portalUrl = withScheme(form.portalUrl.value.trim());
      p.mac = normMac(form.mac.value);
      if (!p.mac) return toast('Adresse MAC invalide (format 00:1A:79:12:34:56)');
    } else if (type === 'file') {
      const f = form.file.files[0];
      if (f) {
        const text = await f.text();
        try { window.XJM3U.parseM3U(text); } catch (e) { return toast(e.message); }
        await idb.set('file:' + id, text);
        p.fileName = f.name;
      } else if (!form.id.value) return toast('Choisissez un fichier .m3u');
      else p.fileName = (state.profiles.find((x) => x.id === id) || {}).fileName;
    }
    const i = state.profiles.findIndex((x) => x.id === id);
    if (i >= 0) state.profiles[i] = p; else state.profiles.push(p);
    store.set('profiles', state.profiles);
    toast(i >= 0 ? 'Profil mis à jour' : 'Profil ajouté');
    if (type === 'stalker' && !hasProxy()) toast('Profil ajouté. Stalker a besoin du proxy : voir ⚙ Réglages.', 6000);
    resetForm();
    renderProfiles();
  };

  function editProfile(p) {
    resetForm();
    form.id.value = p.id;
    form.type.value = p.type;
    form.type.disabled = true;
    form.name.value = p.name;
    if (p.type === 'm3u') form.url.value = p.url;
    if (p.type === 'xtream') { form.serverUrl.value = p.serverUrl; form.username.value = p.username; form.password.value = p.password || ''; }
    if (p.type === 'stalker') { form.portalUrl.value = p.portalUrl; form.mac.value = p.mac; }
    $('#form-title').textContent = 'Modifier « ' + p.name + ' »';
    $('#btn-save').textContent = 'Enregistrer';
    $('#btn-cancel').classList.remove('hidden');
    syncFormType();
    form.scrollIntoView({ behavior: 'smooth' });
  }

  function renderProfiles() {
    const ul = $('#profile-list');
    if (!state.profiles.length) {
      ul.innerHTML = '<li class="muted center">Aucun profil. Ajoutez une playlist M3U, un compte Xtream ou un portail Stalker ci-dessus.</li>';
      return;
    }
    const label = { m3u: 'M3U', file: 'FICHIER M3U', xtream: 'XTREAM', stalker: 'STALKER' };
    ul.innerHTML = state.profiles.map((p) => `
      <li class="card" data-id="${esc(p.id)}">
        <div class="grow"><b>${esc(p.name)}</b><small>${label[p.type] || p.type}</small></div>
        <button class="btn primary sm" data-act="load">Charger</button>
        <button class="btn sm" data-act="edit">Éditer</button>
        <button class="btn danger sm" data-act="del" aria-label="Supprimer">✕</button>
      </li>`).join('');
  }
  $('#profile-list').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const p = state.profiles.find((x) => x.id === b.closest('li').dataset.id);
    if (!p) return;
    if (b.dataset.act === 'load') loadProfile(p);
    if (b.dataset.act === 'edit') editProfile(p);
    if (b.dataset.act === 'del' && confirm(`Supprimer « ${p.name} » ?`)) {
      state.profiles = state.profiles.filter((x) => x.id !== p.id);
      store.set('profiles', state.profiles);
      idb.del('file:' + p.id); idb.del('cache:' + p.id);
      renderProfiles();
    }
  };

  // ---------- Chargement ----------
  async function loadProfile(p) {
    $('#load-error').classList.add('hidden');
    loading(true, 'Chargement de « ' + p.name + ' »…');
    try {
      state.lazy = null; state.lazyCache = {}; state.stalker = null;
      let data;
      if (p.type === 'xtream') data = await loadXtream(p);
      else if (p.type === 'stalker') data = await loadStalker(p);
      else data = await loadM3UProfile(p);
      state.profile = p;
      state.data = data;
      state.favs = new Map((store.get('favs:' + p.id, []) || []).filter((x) => x && typeof x === 'object').map((x) => [x.id, x]));
      const total = data.live.length + data.movies.length + data.series.length +
        (state.lazy ? state.lazy.movies.length + state.lazy.series.length : 0);
      if (!total) throw new Error('La playlist ne contient aucun élément lisible.');
      updateTabCounts();
      const first = $$('#tabs button:not(.hidden)')[0];
      selectTab(first ? first.dataset.tab : 'live');
      show('browse');
    } catch (e) {
      console.error(e);
      const el = $('#load-error');
      el.textContent = 'Erreur : ' + e.message;
      el.classList.remove('hidden');
    } finally {
      loading(false);
    }
  }

  async function loadM3UProfile(p) {
    let text;
    if (p.type === 'file') {
      text = await idb.get('file:' + p.id);
      if (!text) throw new Error('Fichier introuvable : ré-importez-le via « Éditer ».');
    } else {
      try {
        text = await fetchText(p.url);
        idb.set('cache:' + p.id, text);
      } catch (e) {
        const cached = await idb.get('cache:' + p.id);
        if (!cached) throw e;
        toast('Hors-ligne : version en cache utilisée');
        text = cached;
      }
    }
    await new Promise((r) => setTimeout(r, 30));
    return window.XJM3U.parseM3U(text);
  }

  // ----- Xtream Codes -----
  function xtreamApi(p, params = '') {
    return `${p.serverUrl}/player_api.php?username=${encodeURIComponent(p.username)}&password=${encodeURIComponent(p.password || '')}${params}`;
  }
  async function loadXtream(p) {
    const auth = await fetchJSON(xtreamApi(p));
    if (!auth || !auth.user_info || String(auth.user_info.auth) === '0') throw new Error('Authentification refusée : vérifiez vos identifiants.');
    if (auth.user_info.status && auth.user_info.status !== 'Active') toast('Compte : ' + auth.user_info.status);
    const get = (a) => fetchJSON(xtreamApi(p, '&action=' + a)).catch(() => []);
    const [lc, vc, sc, live, vod, series] = await Promise.all([
      get('get_live_categories'), get('get_vod_categories'), get('get_series_categories'),
      get('get_live_streams'), get('get_vod_streams'), get('get_series'),
    ]);
    const catMap = (arr) => new Map((Array.isArray(arr) ? arr : []).map((c) => [String(c.category_id), c.category_name]));
    const lcm = catMap(lc), vcm = catMap(vc), scm = catMap(sc);
    const base = p.serverUrl, u = encodeURIComponent(p.username), pw = encodeURIComponent(p.password || '');
    const arr = (x) => (Array.isArray(x) ? x : []);
    return {
      live: arr(live).map((c) => ({
        id: 'l:' + c.stream_id, name: c.name, logo: c.stream_icon || undefined,
        group: lcm.get(String(c.category_id)) || 'Live TV', tvgId: c.epg_channel_id,
        url: `${base}/live/${u}/${pw}/${c.stream_id}.m3u8`,
        alt: `${base}/live/${u}/${pw}/${c.stream_id}.ts`,
      })),
      movies: arr(vod).map((m) => ({
        id: 'm:' + m.stream_id, name: m.name, logo: m.stream_icon || undefined,
        group: vcm.get(String(m.category_id)) || 'Films',
        url: `${base}/movie/${u}/${pw}/${m.stream_id}.${m.container_extension || 'mp4'}`,
      })),
      series: arr(series).map((s) => ({
        id: 's:' + s.series_id, xtreamId: s.series_id, name: s.name, logo: s.cover || undefined,
        group: scm.get(String(s.category_id)) || 'Séries', seasons: null,
      })),
    };
  }
  async function loadXtreamSeries(s) {
    const p = state.profile;
    const info = await fetchJSON(xtreamApi(p, '&action=get_series_info&series_id=' + s.xtreamId));
    const u = encodeURIComponent(p.username), pw = encodeURIComponent(p.password || '');
    const seasons = {};
    const eps = info && info.episodes ? info.episodes : {};
    for (const [num, list] of Object.entries(eps)) {
      seasons[num] = (list || []).map((e) => ({
        id: 'e:' + e.id, name: e.title || ('Épisode ' + e.episode_num),
        episode: Number(e.episode_num) || 0,
        url: `${p.serverUrl}/series/${u}/${pw}/${e.id}.${e.container_extension || 'mp4'}`,
      })).sort((a, b) => a.episode - b.episode);
    }
    s.seasons = seasons;
    if (info && info.info && info.info.plot) s.plot = info.info.plot;
  }

  // ----- Stalker / MAG -----
  const MAG_UA = 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3';
  function stalkerRoot(portalUrl) {
    let u = portalUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
    u = u.replace(/\/c(\/index\.html)?$/i, '').replace(/\/(portal|server\/load)\.php$/i, '');
    return u;
  }
  function stalkerHeaders(st) {
    const h = {
      'User-Agent': MAG_UA,
      'X-User-Agent': 'Model: MAG250; Link: WiFi',
      'Cookie': `mac=${encodeURIComponent(st.mac)}; stb_lang=fr; timezone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Paris')}`,
      'Referer': st.root + '/c/',
      'Accept': '*/*',
    };
    if (st.token) h.Authorization = 'Bearer ' + st.token;
    return h;
  }
  async function stalkerRaw(st, endpoint, params) {
    const q = new URLSearchParams({ ...params, JsHttpRequest: '1-xml' });
    const json = await fetchJSON(`${endpoint}?${q}`, { headers: stalkerHeaders(st), forceProxy: true });
    return json && json.js !== undefined ? json.js : json;
  }
  async function stalkerHandshake(st) {
    const candidates = st.endpoint ? [st.endpoint] :
      [st.root + '/portal.php', st.root + '/server/load.php', st.root + '/stalker_portal/server/load.php'];
    let lastErr;
    for (const ep of candidates) {
      try {
        st.token = null;
        const js = await stalkerRaw(st, ep, { type: 'stb', action: 'handshake', token: '' });
        if (js && js.token) {
          st.endpoint = ep;
          st.token = js.token;
          try {
            await stalkerRaw(st, ep, {
              type: 'stb', action: 'get_profile', hd: '1', ver: 'ImageDescription: 0.2.18-r23-250; ImageDate: Thu Sep 13 11:31:16 EEST 2018; PORTAL version: 5.6.2; API Version: JS API version: 343;',
              num_banks: '2', sn: st.mac.replace(/:/g, ''), stb_type: 'MAG250', client_type: 'STB', image_version: '218',
              video_out: 'hdmi', device_id: '', device_id2: '', signature: '', auth_second_step: '1', hw_version: '1.7-BD-00',
              not_valid_token: '0', metrics: '', hw_version_2: '', timestamp: String(Math.floor(Date.now() / 1000)),
              api_signature: '262', prehash: '',
            });
          } catch (e) { console.warn('get_profile', e); }
          return;
        }
        lastErr = new Error('Pas de jeton reçu');
      } catch (e) { lastErr = e; }
    }
    throw new Error('Connexion au portail impossible : ' + (lastErr ? lastErr.message : 'inconnu') + '. Vérifiez l’URL du portail et la MAC.');
  }
  /** Appel API avec re-connexion automatique si le jeton a expiré. */
  async function stalker(params) {
    const st = state.stalker;
    try {
      const js = await stalkerRaw(st, st.endpoint, params);
      if (typeof js === 'string' && /authori[sz]ation failed/i.test(js)) throw new Error('auth');
      return js;
    } catch (e) {
      if (/HTTP 5|HTTP 4|auth|invalide/i.test(e.message)) {
        await stalkerHandshake(st);
        return stalkerRaw(st, st.endpoint, params);
      }
      throw e;
    }
  }
  const stalkerLogo = (st, l) => (!l ? undefined : /^https?:\/\//i.test(l) ? l : undefined);
  const cleanCmd = (c) => String(c || '').replace(/^(ffmpeg|ffrt\d*|auto)\s+/i, '').trim();

  async function loadStalker(p) {
    if (!hasProxy()) throw new Error('Stalker a besoin du proxy. Ouvrez ⚙ Réglages (en haut à droite) et suivez les 3 étapes.');
    const st = { root: stalkerRoot(p.portalUrl), mac: p.mac, token: null, endpoint: null };
    state.stalker = st;
    await stalkerHandshake(st);
    const asArr = (x) => (Array.isArray(x) ? x : x && Array.isArray(x.data) ? x.data : []);
    const [genres, channels, vodCats, serCats] = await Promise.all([
      stalker({ type: 'itv', action: 'get_genres' }).catch(() => []),
      stalker({ type: 'itv', action: 'get_all_channels' }).catch(() => []),
      stalker({ type: 'vod', action: 'get_categories' }).catch(() => []),
      stalker({ type: 'series', action: 'get_categories' }).catch(() => []),
    ]);
    const gmap = new Map(asArr(genres).map((g) => [String(g.id), g.title]));
    const cats = (x) => asArr(x).filter((c) => c && c.id !== '*' && c.id !== undefined).map((c) => ({ id: String(c.id), title: c.title || c.name || ('Catégorie ' + c.id) }));
    state.lazy = { movies: cats(vodCats), series: cats(serCats) };
    return {
      live: asArr(channels).map((c) => ({
        id: 'l:st:' + c.id, name: c.name, logo: stalkerLogo(st, c.logo),
        group: gmap.get(String(c.tv_genre_id)) || 'Live TV', cmd: c.cmd, stalker: 'itv',
      })),
      movies: [],
      series: [],
    };
  }

  /** Charge une catégorie Films/Séries Stalker (pagination). */
  async function loadStalkerCategory(tab, cat) {
    const key = tab + ':' + cat.id;
    if (state.lazyCache[key]) return state.lazyCache[key];
    const type = tab === 'movies' ? 'vod' : 'series';
    const page = (n) => stalker({ type, action: 'get_ordered_list', category: cat.id, genre: cat.id, p: String(n), sortby: 'added', fav: '0' });
    const first = await page(1);
    const total = Number(first && first.total_items) || 0;
    const per = Number(first && first.max_page_items) || (first && first.data ? first.data.length : 14) || 14;
    let rows = (first && first.data) || [];
    const pages = Math.min(Math.ceil(total / per), 60);
    for (let n = 2; n <= pages; n += 5) {
      $('#loader-text').textContent = `Chargement de « ${cat.title} »… ${Math.min(n * per, total)}/${total}`;
      const batch = await Promise.all([n, n + 1, n + 2, n + 3, n + 4].filter((x) => x <= pages).map((x) => page(x).catch(() => null)));
      for (const b of batch) if (b && b.data) rows = rows.concat(b.data);
    }
    if (Math.ceil(total / per) > pages) toast(`Catégorie très grande : ${rows.length} premiers éléments affichés`);
    const items = rows.map((r) => tab === 'movies'
      ? { id: 'm:st:' + r.id, name: r.name, logo: stalkerLogo(state.stalker, r.screenshot_uri), group: cat.title, cmd: r.cmd, stalker: 'vod' }
      : { id: 's:st:' + r.id, stalkerId: r.id, name: r.name, logo: stalkerLogo(state.stalker, r.screenshot_uri), group: cat.title, cmd: r.cmd, seasons: null });
    state.lazyCache[key] = items;
    return items;
  }

  async function loadStalkerSeries(s) {
    const js = await stalker({ type: 'series', action: 'get_ordered_list', movie_id: s.stalkerId, season_id: '0', episode_id: '0', p: '1' });
    const seasonsRaw = (js && js.data) || [];
    const seasons = {};
    for (const [i, se] of seasonsRaw.entries()) {
      const num = Number(se.season_number || (String(se.name || '').match(/\d+/) || [])[0]) || i + 1;
      if (Array.isArray(se.series) && se.series.length) {
        // Format classique : une "saison" avec une liste de numéros d'épisodes et un cmd commun
        seasons[num] = se.series.map((n) => ({ id: `e:st:${se.id}:${n}`, name: 'Épisode ' + n, episode: Number(n), cmd: se.cmd, seriesNum: n, stalker: 'vod' }));
      } else {
        // Format récent : il faut demander les épisodes de la saison
        const ep = await stalker({ type: 'series', action: 'get_ordered_list', movie_id: s.stalkerId, season_id: se.id, episode_id: '0', p: '1' }).catch(() => null);
        seasons[num] = ((ep && ep.data) || []).map((e, j) => ({
          id: 'e:st:' + e.id, name: e.name || ('Épisode ' + (j + 1)),
          episode: Number(e.series_number || e.episode_number) || j + 1, cmd: e.cmd, stalker: 'vod',
          seriesNum: e.series_number || '',
        }));
      }
    }
    s.seasons = seasons;
  }

  async function stalkerLink(item) {
    const js = await stalker({
      type: item.stalker, action: 'create_link', cmd: item.cmd, series: item.seriesNum ? String(item.seriesNum) : '',
      forced_storage: 'undefined', disable_ad: '0', download: '0',
    });
    const url = cleanCmd(js && js.cmd);
    if (!/^https?:\/\//i.test(url)) throw new Error('Lien de lecture refusé par le portail');
    return url;
  }

  // ---------- Listes ----------
  function updateTabCounts() {
    const d = state.data, lz = state.lazy;
    const counts = {
      live: d.live.length,
      movies: lz ? lz.movies.length : d.movies.length,
      series: lz ? lz.series.length : d.series.length,
      favs: state.favs.size,
    };
    $$('#tabs button').forEach((b) => {
      const t = b.dataset.tab, n = counts[t];
      const unit = lz && (t === 'movies' || t === 'series') ? ' cat.' : '';
      b.querySelector('span').textContent = n ? `(${n}${unit})` : '';
      b.classList.toggle('hidden', !n && t !== 'favs');
    });
  }
  const isLazyTab = () => state.lazy && (state.tab === 'movies' || state.tab === 'series');

  function sourceItems() {
    if (state.tab === 'favs') return [...state.favs.values()];
    if (isLazyTab()) {
      const g = $('#group').value;
      return g ? (state.lazyCache[state.tab + ':' + g] || []) : [];
    }
    return state.data[state.tab] || [];
  }

  function selectTab(tab) {
    state.tab = tab;
    $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    const sel = $('#group');
    if (isLazyTab()) {
      sel.innerHTML = '<option value="">— Choisissez une catégorie —</option>' +
        state.lazy[tab].map((c) => `<option value="${esc(c.id)}">${esc(c.title)}</option>`).join('');
    } else {
      const seen = new Set();
      for (const it of sourceItems()) seen.add(it.group || 'Sans catégorie');
      sel.innerHTML = '<option value="">Toutes les catégories</option>' +
        [...seen].map((g) => `<option>${esc(g)}</option>`).join('');
    }
    $('#search').value = '';
    applyFilter();
  }
  $('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) selectTab(b.dataset.tab); };

  let searchTimer;
  $('#search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(applyFilter, 200); };
  $('#group').onchange = async () => {
    if (isLazyTab() && $('#group').value) {
      const cat = state.lazy[state.tab].find((c) => c.id === $('#group').value);
      loading(true, `Chargement de « ${cat.title} »…`);
      try { await loadStalkerCategory(state.tab, cat); } catch (e) { toast('Erreur : ' + e.message); }
      loading(false);
    }
    applyFilter();
  };

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  function applyFilter() {
    const q = norm($('#search').value.trim());
    const g = isLazyTab() ? '' : $('#group').value;
    state.filtered = sourceItems().filter((it) =>
      (!g || (it.group || 'Sans catégorie') === g) && (!q || norm(it.name).includes(q)));
    state.rendered = 0;
    $('#items').innerHTML = '';
    const empty = $('#empty');
    empty.textContent = isLazyTab() && !$('#group').value ? 'Choisissez une catégorie dans la liste ci-dessus.' :
      state.tab === 'favs' ? 'Aucun favori : touchez ★ sur une chaîne ou un film.' : 'Aucun élément.';
    empty.classList.toggle('hidden', state.filtered.length > 0);
    renderMore();
  }

  const kindOf = (id) => id.startsWith('s:') ? 'series' : id.startsWith('m:') ? 'movie' : 'live';
  function itemHtml(it) {
    const k = kindOf(it.id);
    const icon = k === 'series' ? '▤' : k === 'movie' ? '🎬' : '📺';
    const logo = it.logo ? `<img loading="lazy" src="${esc(it.logo)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph',textContent:'${icon}'}))">`
      : `<div class="ph">${icon}</div>`;
    return `<li class="item ${k !== 'live' ? 'poster' : ''}" data-id="${esc(it.id)}">
      ${logo}
      <div class="grow"><span>${esc(it.name)}</span><small>${esc(it.group || '')}</small></div>
      <span class="star ${state.favs.has(it.id) ? 'on' : ''}" data-star>★</span>
    </li>`;
  }
  function renderMore() {
    const next = state.filtered.slice(state.rendered, state.rendered + PAGE);
    if (!next.length) return;
    $('#items').insertAdjacentHTML('beforeend', next.map(itemHtml).join(''));
    state.rendered += next.length;
  }
  new IntersectionObserver((ents) => { if (ents[0].isIntersecting) renderMore(); }, { rootMargin: '800px' })
    .observe($('#sentinel'));

  function findItem(id) {
    return state.filtered.find((x) => x.id === id) || state.favs.get(id);
  }
  function toggleFav(item) {
    if (state.favs.has(item.id)) state.favs.delete(item.id);
    else {
      const copy = { ...item };
      if (kindOf(item.id) === 'series' && (item.xtreamId || item.stalkerId)) copy.seasons = null; // rechargé à l'ouverture
      state.favs.set(item.id, copy);
    }
    store.set('favs:' + state.profile.id, [...state.favs.values()]);
    updateTabCounts();
    return state.favs.has(item.id);
  }

  $('#items').onclick = (e) => {
    const li = e.target.closest('li.item');
    if (!li) return;
    const it = findItem(li.dataset.id);
    if (!it) return;
    if (e.target.closest('[data-star]')) {
      e.target.classList.toggle('on', toggleFav(it));
      return;
    }
    if (kindOf(it.id) === 'series') openSeries(it);
    else play(it);
  };

  // ---------- Séries ----------
  async function openSeries(s) {
    state.seriesOpen = s;
    if (!s.seasons) {
      loading(true, 'Chargement des épisodes…');
      try {
        if (s.stalkerId) await loadStalkerSeries(s);
        else await loadXtreamSeries(s);
      } catch (e) { loading(false); return toast('Erreur : ' + e.message); }
      loading(false);
    }
    const nums = Object.keys(s.seasons).sort((a, b) => a - b);
    $('#series-head').innerHTML = `<div class="series-head">
      ${s.logo ? `<img src="${esc(s.logo)}" alt="" onerror="this.remove()">` : ''}
      <div><h2>${esc(s.name)}</h2>${s.plot ? `<p class="muted small">${esc(s.plot)}</p>` : ''}</div></div>`;
    $('#season-tabs').innerHTML = nums.map((n, i) => `<button data-s="${esc(n)}" class="${i ? '' : 'active'}">Saison ${esc(n)}</button>`).join('');
    if (nums.length) renderEpisodes(nums[0]); else $('#episodes').innerHTML = '<li class="muted center">Aucun épisode.</li>';
    show('series');
  }
  function renderEpisodes(n) {
    const s = state.seriesOpen;
    $$('#season-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.s === String(n)));
    const eps = (s.seasons[n] || []);
    $('#episodes').innerHTML = eps.length ? eps.map((e) => `<li class="item" data-id="${esc(e.id)}">
      <div class="ph">${e.episode || '▶'}</div><div class="grow"><span>${esc(e.name)}</span></div></li>`).join('')
      : '<li class="muted center">Aucun épisode.</li>';
  }
  $('#season-tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) renderEpisodes(b.dataset.s); };
  $('#episodes').onclick = (e) => {
    const li = e.target.closest('li.item');
    if (!li) return;
    const s = state.seriesOpen;
    for (const list of Object.values(s.seasons)) {
      const ep = list.find((x) => x.id === li.dataset.id);
      if (ep) return play({ ...ep, name: `${s.name} — ${ep.name}`, favOf: s });
    }
  };

  // ---------- Lecteur ----------
  const video = $('#video');
  let hls = null, ts = null, playToken = 0;

  function teardown() {
    if (hls) { hls.destroy(); hls = null; }
    if (ts) { try { ts.pause(); ts.unload(); ts.detachMediaElement(); ts.destroy(); } catch {} ts = null; }
    video.onerror = null;
    video.removeAttribute('src');
    video.load();
  }
  function playerMsg(text) {
    const m = $('#player-msg');
    m.textContent = text || '';
    m.classList.toggle('hidden', !text);
  }

  /** Type probable d'un flux d'après son URL. */
  function guessKind(url) {
    const u = url.toLowerCase();
    const path = u.split('?')[0];
    if (/\.m3u8?$/.test(path) || /[?&](extension|type|output)=m3u8/.test(u)) return 'hls';
    if (/\.ts$/.test(path) || /[?&](extension|output)=(ts|mpegts)/.test(u) || /\/live\.php$/.test(path)) return 'ts';
    if (/\.(mp4|mkv|webm|mov|m4v|avi|flv|wmv)$/.test(path)) return 'file';
    if (/\/\d+$/.test(path)) return 'ts'; // URL "Xtream" sans extension
    return 'unknown';
  }

  async function play(item) {
    const token = ++playToken;
    state.current = item;
    $('#now-playing').textContent = item.name;
    const favItem = item.favOf || item;
    $('#btn-fav').textContent = state.favs.has(favItem.id) ? '★' : '☆';
    $('#player').classList.remove('hidden');
    history.pushState({ player: true }, '');
    teardown();
    playerMsg('');

    let url = item.url;
    if (item.stalker) {
      playerMsg('Connexion au portail…');
      try { url = await stalkerLink(item); }
      catch (e) { if (token === playToken) playerMsg('Erreur : ' + e.message); return; }
      if (token !== playToken) return;
      playerMsg('');
    }

    const attempts = [];
    const add = (u) => {
      const k = guessKind(u);
      if (k === 'hls') attempts.push(['hls', u]);
      else if (k === 'ts') attempts.push(['ts', u], ['direct', u]);
      else if (k === 'file') attempts.push(['direct', u]);
      else attempts.push(['direct', u], ['ts', u], ['hls', u]);
    };
    add(url);
    if (item.alt) add(item.alt);
    if (guessKind(url) === 'ts' && !item.alt && !/\?/.test(url)) {
      add(url.replace(/\.ts$/i, '') + '.m3u8');
      // URL Xtream "http://hote/user/pass/123" : la version HLS est souvent "http://hote/live/user/pass/123.m3u8"
      try {
        const u = new URL(url);
        const m = u.pathname.match(/^\/(?!live\/)([^/]+)\/([^/]+)\/(\d+)(\.ts)?$/);
        if (m) add(`${u.origin}/live/${m[1]}/${m[2]}/${m[3]}.m3u8`);
      } catch {}
    }
    // Sur iPhone, mpegts.js ne fonctionne pas : on essaie d'abord le HLS
    if (!(window.mpegts && mpegts.getFeatureList().mseLivePlayback)) {
      attempts.sort((a, b) => (a[0] === 'hls' ? -1 : 0) - (b[0] === 'hls' ? -1 : 0));
    }
    state.tried = [];
    start(attempts, 0, token, !!item.stalker);
  }

  function start(attempts, i, token, isStalker) {
    if (token !== playToken) return;
    teardown();
    const att = attempts[i];
    if (!att) {
      diagnose(attempts, isStalker);
      return;
    }
    const [mode, raw] = att;
    if (blockedWithoutProxy(raw)) return start(attempts, attempts.length, token, isStalker);
    const headers = isStalker ? { 'User-Agent': MAG_UA } : undefined;
    const src = mustProxy(raw) || (isStalker && hasProxy()) ? proxify(raw, headers) : raw;
    const next = () => {
      state.tried.push(`${mode}${src !== raw ? ' (proxy)' : ''}`);
      start(attempts, i + 1, token, isStalker);
    };
    const nativeHls = !!video.canPlayType('application/vnd.apple.mpegurl');
    // Si rien ne démarre en 15 s, on essaie la méthode suivante
    const watchdog = setTimeout(() => { if (token === playToken && video.readyState < 2) next(); }, 15000);
    video.onplaying = () => clearTimeout(watchdog);
    video.onerror = () => { clearTimeout(watchdog); console.warn('video error', mode, video.error); next(); };

    if (mode === 'hls') {
      if (nativeHls) {
        video.src = src;
      } else if (window.Hls && Hls.isSupported()) {
        hls = new Hls({ enableWorker: true });
        hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) { clearTimeout(watchdog); console.warn('hls fatal', d); next(); } });
        hls.loadSource(src);
        hls.attachMedia(video);
      } else { clearTimeout(watchdog); return next(); }
    } else if (mode === 'ts') {
      const mp = window.mpegts;
      if (mp && mp.getFeatureList().mseLivePlayback) {
        ts = mp.createPlayer({ type: 'mpegts', isLive: true, url: src }, { enableWorker: true, liveBufferLatencyChasing: true });
        ts.on(mp.Events.ERROR, (t, d) => { clearTimeout(watchdog); console.warn('mpegts error', t, d); next(); });
        ts.attachMediaElement(video);
        ts.load();
      } else { clearTimeout(watchdog); return next(); }
    } else {
      video.src = src;
    }
    const pr = video.play();
    if (pr && pr.catch) pr.catch(() => {});
  }

  /** Échec de tous les essais : on interroge le flux pour afficher une cause précise. */
  async function diagnose(attempts, isStalker) {
    const raw = attempts[0] && attempts[0][1];
    const lines = [];
    if (!raw) { playerMsg('Aucune adresse de flux.'); return; }
    if (blockedWithoutProxy(raw)) {
      playerMsg("Ce flux est en http:// et le navigateur le bloque sur une page https. Indiquez le proxy dans ⚙ Réglages.\n(v" + VERSION + ')');
      return;
    }
    playerMsg('Analyse du flux…');
    const src = mustProxy(raw) || (isStalker && hasProxy()) ? proxify(raw, isStalker ? { 'User-Agent': MAG_UA } : undefined) : raw;
    let cause;
    try {
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(), 10000);
      const r = await fetch(src, { headers: { Range: 'bytes=0-2047' }, signal: ctl.signal, cache: 'no-store' });
      const ct = r.headers.get('content-type') || '?';
      let head = '';
      try { head = (await r.text()).slice(0, 60).replace(/\s+/g, ' '); } catch {}
      if (!r.ok) {
        cause = r.status === 403 && src !== raw && /autoris|Clé/.test(head)
          ? 'Le proxy refuse la requête (' + head + ').'
          : `Le serveur IPTV répond « HTTP ${r.status} » : abonnement expiré, trop de connexions, ou serveur qui bloque le proxy.`;
      } else if (/mpegurl/i.test(ct) || head.startsWith('#EXTM3U')) {
        cause = 'Flux HLS reçu mais illisible ici (format vidéo non supporté par ce navigateur ?).';
      } else if (/mp2t|octet-stream/i.test(ct)) {
        cause = 'Flux MPEG-TS reçu : ' + (window.mpegts && mpegts.getFeatureList().mseLivePlayback
          ? 'le décodeur n’a pas pu le lire.' : 'ce navigateur ne sait pas le lire (cas de l’iPhone) et le serveur ne propose pas de version HLS (.m3u8).');
      } else {
        cause = `Réponse inattendue (${ct}) : ${head}`;
      }
    } catch (e) {
      cause = src === raw
        ? 'Le serveur ne répond pas au navigateur (bloqué ou hors ligne).' + (hasProxy() ? '' : ' Indiquez le proxy dans ⚙ Réglages.')
        : 'Le proxy ne répond pas : vérifiez son adresse dans ⚙ Réglages (' + e.message + ').';
    }
    lines.push('Lecture impossible. ' + cause);
    lines.push(`Essais : ${(state.tried || []).join(', ') || 'aucun'} · proxy : ${hasProxy() ? 'oui' : 'non'} · v${VERSION}`);
    playerMsg(lines.join('\n'));
  }

  function closePlayer(viaButton = true) {
    playToken++;
    teardown();
    $('#player').classList.add('hidden');
    playerMsg('');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (viaButton && history.state && history.state.player) { ignorePop = true; history.back(); }
  }
  $('#btn-close-player').onclick = () => closePlayer(true);
  $('#btn-fav').onclick = () => {
    const it = state.current;
    if (!it) return;
    const target = it.favOf || it;
    const on = toggleFav(target);
    $('#btn-fav').textContent = on ? '★' : '☆';
    const star = $(`#items li[data-id="${CSS.escape(target.id)}"] .star`);
    if (star) star.classList.toggle('on', on);
  };

  // ---------- Réglages ----------
  function fillSettings() {
    $('#proxy').value = state.settings.proxy || '';
    $('#proxy-all').checked = !!state.settings.proxyAll;
    $('#proxy-status').textContent = '';
    $('#version').textContent = 'Version ' + VERSION;
  }
  $('#btn-save-settings').onclick = async () => {
    let p = $('#proxy').value.trim();
    if (p && !/^https?:\/\//i.test(p)) p = 'https://' + p;
    $('#proxy').value = p;
    state.settings = { proxy: p, proxyAll: $('#proxy-all').checked };
    store.set('settings', state.settings);
    toast('Réglages enregistrés');
    if (p) $('#btn-test-proxy').click();
  };
  $('#btn-test-proxy').onclick = async () => {
    let p = $('#proxy').value.trim();
    const st = $('#proxy-status');
    if (!p) { st.textContent = 'Aucun proxy renseigné.'; return; }
    if (!/^https?:\/\//i.test(p)) p = 'https://' + p;
    st.textContent = 'Test…';
    try {
      const u = new URL(p); u.searchParams.delete('url');
      const r = await fetch(u.toString(), { cache: 'no-store' });
      const t = await r.text();
      st.textContent = r.ok && /XJ proxy/i.test(t) ? '✅ Proxy opérationnel' : '⚠️ Ce n’est pas le proxy XJ (réponse ' + r.status + '). Vérifiez l’adresse.';
    } catch (e) { st.textContent = '❌ Injoignable : vérifiez l’adresse (' + e.message + ')'; }
  };
  $('#btn-clear').onclick = async () => {
    for (const p of state.profiles) await idb.del('cache:' + p.id);
    toast('Cache effacé');
  };

  // ---------- Installation PWA ----------
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    $('#btn-install').classList.remove('hidden');
  });
  $('#btn-install').onclick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    $('#btn-install').classList.add('hidden');
  };
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !standalone) $('#ios-hint').classList.remove('hidden');

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch((e) => console.warn('SW', e)));
    // Nouvelle version installée : on recharge une fois pour l'utiliser
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) { reloaded = true; location.reload(); }
    });
  }

  // ---------- Démarrage ----------
  history.replaceState({ v: 'profiles' }, '');
  syncFormType();
  renderProfiles();
  window.__xj = { state, loadProfile, play };
})();
