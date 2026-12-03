/* Super XJ Player — PWA (vanilla JS, aucune étape de build). */
(() => {
  'use strict';
  const VERSION = '1.0.0';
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
      clear: () => tx('readwrite', (s) => s.clear()).catch(() => undefined),
    };
  })();

  // ---------- État ----------
  const state = {
    profiles: store.get('profiles', []),
    settings: store.get('settings', { proxy: '', proxyAll: false }),
    profile: null,
    data: { live: [], movies: [], series: [] },
    tab: 'live',
    filtered: [],
    rendered: 0,
    viewStack: ['profiles'],
    current: null,       // élément en lecture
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

  function proxify(url) {
    const p = (state.settings.proxy || '').trim();
    if (!p) return url;
    try {
      const u = new URL(p);
      u.searchParams.set('url', url);
      return u.toString();
    } catch { return url; }
  }
  const hasProxy = () => !!(state.settings.proxy || '').trim();
  const mustProxy = (url) => hasProxy() && ((isHttpsPage && isHttp(url)) || state.settings.proxyAll);
  const blockedWithoutProxy = (url) => isHttpsPage && isHttp(url) && !hasProxy();

  async function fetchText(url) {
    const tries = mustProxy(url) ? [proxify(url)] : hasProxy() ? [url, proxify(url)] : [url];
    let lastErr;
    for (const u of tries) {
      try {
        const r = await fetch(u, { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.text();
      } catch (e) { lastErr = e; }
    }
    if (blockedWithoutProxy(url)) {
      throw new Error("Adresse en http:// bloquée par le navigateur (page en https). Configurez un proxy dans ⚙ Réglages, ou importez la playlist en fichier.");
    }
    if (!hasProxy() && lastErr instanceof TypeError) {
      throw new Error("Le serveur refuse les requêtes du navigateur (CORS). Configurez un proxy dans ⚙ Réglages, ou importez la playlist en fichier.");
    }
    throw new Error(lastErr ? lastErr.message : 'Erreur réseau');
  }
  async function fetchJSON(url) {
    const t = await fetchText(url);
    try { return JSON.parse(t); } catch { throw new Error('Réponse invalide du serveur'); }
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

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const type = form.type.value;
    const id = form.id.value || uid();
    const name = form.name.value.trim();
    if (!name) return toast('Donnez un nom au profil');
    const p = { id, name, type };
    if (type === 'm3u') {
      p.url = form.url.value.trim();
      if (!p.url) return toast("Indiquez l'URL M3U");
    } else if (type === 'xtream') {
      p.serverUrl = form.serverUrl.value.trim().replace(/\/+$/, '');
      p.username = form.username.value.trim();
      p.password = form.password.value;
      if (!p.serverUrl || !p.username) return toast('Serveur et utilisateur requis');
      if (!/^https?:\/\//i.test(p.serverUrl)) p.serverUrl = 'http://' + p.serverUrl;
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
    $('#form-title').textContent = 'Modifier « ' + p.name + ' »';
    $('#btn-save').textContent = 'Enregistrer';
    $('#btn-cancel').classList.remove('hidden');
    syncFormType();
    form.scrollIntoView({ behavior: 'smooth' });
  }

  function renderProfiles() {
    const ul = $('#profile-list');
    if (!state.profiles.length) {
      ul.innerHTML = '<li class="muted center">Aucun profil. Ajoutez une playlist M3U ou un compte Xtream ci-dessus.</li>';
      return;
    }
    const label = { m3u: 'M3U', file: 'FICHIER', xtream: 'XTREAM' };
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
      let data;
      if (p.type === 'xtream') data = await loadXtream(p);
      else data = await loadM3UProfile(p);
      state.profile = p;
      state.data = data;
      state.favs = new Set(store.get('favs:' + p.id, []));
      store.set('lastProfile', p.id);
      const total = data.live.length + data.movies.length + data.series.length;
      if (!total) throw new Error('La playlist ne contient aucun élément lisible.');
      state.tab = data.live.length ? 'live' : data.movies.length ? 'movies' : 'series';
      updateTabCounts();
      selectTab(state.tab);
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
    // Laisse le loader s'afficher avant le parsing de grosses listes
    await new Promise((r) => setTimeout(r, 30));
    return window.XJM3U.parseM3U(text);
  }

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

  // ---------- Listes ----------
  function updateTabCounts() {
    const d = state.data;
    const counts = { live: d.live.length, movies: d.movies.length, series: d.series.length, favs: state.favs.size };
    $$('#tabs button').forEach((b) => {
      const n = counts[b.dataset.tab];
      b.querySelector('span').textContent = n ? `(${n})` : '';
      b.classList.toggle('hidden', !n && b.dataset.tab !== 'favs');
    });
  }

  function sourceItems() {
    if (state.tab === 'favs') {
      const d = state.data;
      return [...d.live, ...d.movies, ...d.series].filter((x) => state.favs.has(x.id));
    }
    return state.data[state.tab] || [];
  }

  function selectTab(tab) {
    state.tab = tab;
    $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    // Catégories dans l'ordre d'apparition
    const seen = new Set();
    for (const it of sourceItems()) seen.add(it.group || 'Sans catégorie');
    const sel = $('#group');
    sel.innerHTML = '<option value="">Toutes les catégories</option>' +
      [...seen].map((g) => `<option>${esc(g)}</option>`).join('');
    $('#search').value = '';
    applyFilter();
  }
  $('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) selectTab(b.dataset.tab); };

  let searchTimer;
  $('#search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(applyFilter, 200); };
  $('#group').onchange = applyFilter;

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  function applyFilter() {
    const q = norm($('#search').value.trim());
    const g = $('#group').value;
    state.filtered = sourceItems().filter((it) =>
      (!g || (it.group || 'Sans catégorie') === g) && (!q || norm(it.name).includes(q)));
    state.rendered = 0;
    $('#items').innerHTML = '';
    $('#empty').classList.toggle('hidden', state.filtered.length > 0);
    renderMore();
  }

  function itemHtml(it) {
    const isSeries = it.id.startsWith('s:');
    const isPoster = isSeries || it.id.startsWith('m:');
    const logo = it.logo ? `<img loading="lazy" src="${esc(it.logo)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph',textContent:'${isSeries ? '▤' : isPoster ? '🎬' : '📺'}'}))">`
      : `<div class="ph">${isSeries ? '▤' : isPoster ? '🎬' : '📺'}</div>`;
    return `<li class="item ${isPoster ? 'poster' : ''}" data-id="${esc(it.id)}">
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
    const d = state.data;
    return d.live.find((x) => x.id === id) || d.movies.find((x) => x.id === id) || d.series.find((x) => x.id === id);
  }
  function toggleFav(id) {
    if (state.favs.has(id)) state.favs.delete(id); else state.favs.add(id);
    store.set('favs:' + state.profile.id, [...state.favs]);
    updateTabCounts();
    return state.favs.has(id);
  }

  $('#items').onclick = (e) => {
    const li = e.target.closest('li.item');
    if (!li) return;
    const it = findItem(li.dataset.id);
    if (!it) return;
    if (e.target.closest('[data-star]')) {
      e.target.classList.toggle('on', toggleFav(it.id));
      return;
    }
    if (it.id.startsWith('s:')) openSeries(it);
    else play(it);
  };

  // ---------- Séries ----------
  async function openSeries(s) {
    state.seriesOpen = s;
    if (!s.seasons) {
      loading(true, 'Chargement des épisodes…');
      try { await loadXtreamSeries(s); } catch (e) { loading(false); return toast('Erreur : ' + e.message); }
      loading(false);
    }
    const nums = Object.keys(s.seasons).sort((a, b) => a - b);
    $('#series-head').innerHTML = `<div class="series-head">
      ${s.logo ? `<img src="${esc(s.logo)}" alt="" onerror="this.remove()">` : ''}
      <div><h2>${esc(s.name)}</h2>${s.plot ? `<p class="muted small">${esc(s.plot)}</p>` : ''}</div></div>`;
    $('#season-tabs').innerHTML = nums.map((n, i) => `<button data-s="${esc(n)}" class="${i ? '' : 'active'}">Saison ${esc(n)}</button>`).join('');
    renderEpisodes(nums[0]);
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
      if (ep) return play({ ...ep, name: `${s.name} — ${ep.name}`, favId: s.id });
    }
  };

  // ---------- Lecteur ----------
  const video = $('#video');
  let hls = null, ts = null;

  function teardown() {
    if (hls) { hls.destroy(); hls = null; }
    if (ts) { try { ts.pause(); ts.unload(); ts.detachMediaElement(); ts.destroy(); } catch {} ts = null; }
    video.removeAttribute('src');
    video.load();
  }
  function playerMsg(text) {
    const m = $('#player-msg');
    m.textContent = text || '';
    m.classList.toggle('hidden', !text);
  }

  function play(item) {
    state.current = item;
    $('#now-playing').textContent = item.name;
    const favId = item.favId || item.id;
    $('#btn-fav').textContent = state.favs.has(favId) ? '★' : '☆';
    $('#player').classList.remove('hidden');
    history.pushState({ player: true }, '');
    const candidates = [item.url];
    if (item.alt) candidates.push(item.alt);
    // URL "Xtream" sans extension : tenter aussi en HLS
    if (!/\.\w{2,4}(\?|$)/.test(item.url.split('/').pop())) candidates.push(item.url + '.m3u8');
    start(candidates, 0);
  }

  function start(cands, i) {
    teardown();
    playerMsg('');
    const raw = cands[i];
    if (!raw) {
      playerMsg(blockedWithoutProxy(state.current.url)
        ? "Ce flux est en http:// et le navigateur le bloque sur une page https. Ajoutez un proxy dans ⚙ Réglages."
        : "Impossible de lire ce flux dans le navigateur (format non supporté, serveur hors ligne ou refus CORS). Essayez avec un proxy dans ⚙ Réglages.");
      return;
    }
    if (blockedWithoutProxy(raw)) return start(cands, cands.length); // affiche le message
    const src = mustProxy(raw) ? proxify(raw) : raw;
    const next = () => start(cands, i + 1);
    const path = raw.split('?')[0].toLowerCase();
    const nativeHls = !!video.canPlayType('application/vnd.apple.mpegurl');

    video.onerror = () => { console.warn('video error', video.error); next(); };

    if (path.endsWith('.m3u8') || path.endsWith('.m3u')) {
      if (window.Hls && Hls.isSupported()) {
        hls = new Hls({ enableWorker: true, lowLatencyMode: false });
        hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) { console.warn('hls fatal', d); next(); } });
        hls.loadSource(src);
        hls.attachMedia(video);
      } else if (nativeHls) {
        video.src = src;
      } else return next();
    } else if (path.endsWith('.ts') || (!/\.\w{2,4}$/.test(path.split('/').pop()) && /\/\d+$/.test(path))) {
      const mp = window.mpegts;
      if (mp && mp.getFeatureList().mseLivePlayback) {
        ts = mp.createPlayer({ type: 'mpegts', isLive: true, url: src }, { enableWorker: true, liveBufferLatencyChasing: true });
        ts.on(mp.Events.ERROR, (t, d) => { console.warn('mpegts error', t, d); next(); });
        ts.attachMediaElement(video);
        ts.load();
      } else return next();
    } else {
      video.src = src;
    }
    const pr = video.play();
    if (pr && pr.catch) pr.catch(() => {});
  }

  function closePlayer(viaButton = true) {
    teardown();
    $('#player').classList.add('hidden');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (viaButton && history.state && history.state.player) { ignorePop = true; history.back(); }
  }
  $('#btn-close-player').onclick = () => closePlayer(true);
  $('#btn-fav').onclick = () => {
    const it = state.current;
    if (!it) return;
    const on = toggleFav(it.favId || it.id);
    $('#btn-fav').textContent = on ? '★' : '☆';
    const li = $(`#items li[data-id="${CSS.escape(it.favId || it.id)}"] .star`);
    if (li) li.classList.toggle('on', on);
  };

  // ---------- Réglages ----------
  function fillSettings() {
    $('#proxy').value = state.settings.proxy || '';
    $('#proxy-all').checked = !!state.settings.proxyAll;
    $('#proxy-status').textContent = '';
    $('#version').textContent = 'Version ' + VERSION;
  }
  $('#btn-save-settings').onclick = () => {
    state.settings = { proxy: $('#proxy').value.trim(), proxyAll: $('#proxy-all').checked };
    store.set('settings', state.settings);
    toast('Réglages enregistrés');
  };
  $('#btn-test-proxy').onclick = async () => {
    const p = $('#proxy').value.trim();
    const st = $('#proxy-status');
    if (!p) { st.textContent = 'Aucun proxy renseigné.'; return; }
    st.textContent = 'Test…';
    try {
      const u = new URL(p); u.searchParams.delete('url');
      const r = await fetch(u.toString(), { cache: 'no-store' });
      const t = await r.text();
      st.textContent = r.ok && /XJ proxy/i.test(t) ? '✅ Proxy opérationnel' : '⚠️ Réponse inattendue (' + r.status + ')';
    } catch (e) { st.textContent = '❌ Injoignable : ' + e.message; }
  };
  $('#btn-clear').onclick = async () => {
    // garde les fichiers importés, efface les caches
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
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e)));
  }

  // ---------- Démarrage ----------
  history.replaceState({ v: 'profiles' }, '');
  syncFormType();
  renderProfiles();
  state.favs = new Set();

  // Exposé pour les tests
  window.__xj = { state, loadProfile, play };
})();
