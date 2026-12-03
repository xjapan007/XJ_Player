/* Parser M3U robuste — utilisable dans le navigateur (window.XJM3U) et dans Node (module.exports). */
(function (root) {
  'use strict';

  const SERIES_RE = /^(.*?)[\s._\-|:]*S(\d{1,3})[\s._\-]*E(\d{1,4})\b/i;
  const VOD_EXT_RE = /\.(mp4|mkv|avi|mov|wmv|flv|m4v|webm)(\?|$)/i;
  const ATTR_RE = /([\w-]+)="([^"]*)"/g;

  /** Cherche la première virgule hors guillemets : tout ce qui suit est le titre. */
  function splitExtinf(line) {
    let inQuote = false;
    for (let i = 8; i < line.length; i++) {
      const c = line[i];
      if (c === '"') inQuote = !inQuote;
      else if (c === ',' && !inQuote) return [line.slice(8, i), line.slice(i + 1)];
    }
    return [line.slice(8), ''];
  }

  function parseAttrs(str) {
    const out = {};
    let m;
    ATTR_RE.lastIndex = 0;
    while ((m = ATTR_RE.exec(str))) out[m[1].toLowerCase()] = m[2];
    return out;
  }

  function classify(url, group) {
    if (/\/series\//i.test(url)) return 'series';
    if (/\/movie\//i.test(url)) return 'movie';
    if (VOD_EXT_RE.test(url)) {
      return /s[ée]rie|series|show/i.test(group || '') ? 'series' : 'movie';
    }
    return 'live';
  }

  function parseM3U(text) {
    if (typeof text !== 'string') throw new Error('Contenu vide');
    // Retire un éventuel BOM
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const head = text.slice(0, 2000).trim();
    if (!head.startsWith('#EXTM3U') && !head.includes('#EXTINF')) {
      if (/<html|<!doctype/i.test(head)) throw new Error("Le serveur a renvoyé une page web, pas une playlist M3U (identifiants ou URL incorrects ?)");
      throw new Error("Ce fichier n'est pas une playlist M3U");
    }

    const lines = text.split(/\r\n|\r|\n/);
    const live = [], movies = [];
    const seriesMap = new Map();
    let info = null;
    let extgrp = null;
    let epgUrl = null;

    for (let raw of lines) {
      const line = raw.trim();
      if (!line) continue;

      if (line.startsWith('#EXTM3U')) {
        const a = parseAttrs(line);
        epgUrl = a['url-tvg'] || a['x-tvg-url'] || null;
        continue;
      }
      if (line.startsWith('#EXTINF')) {
        const [attrStr, title] = splitExtinf(line);
        const a = parseAttrs(attrStr);
        info = {
          name: (title || a['tvg-name'] || 'Sans nom').trim(),
          logo: a['tvg-logo'] || undefined,
          group: a['group-title'] || '',
          tvgId: a['tvg-id'] || undefined,
        };
        continue;
      }
      if (line.startsWith('#EXTGRP:')) { extgrp = line.slice(8).trim(); continue; }
      if (line.startsWith('#')) continue; // #EXTVLCOPT, etc.

      // Ligne d'URL
      if (!info) info = { name: line.split('/').pop() || line, group: '' };
      const group = info.group || extgrp || 'Sans catégorie';
      const kind = classify(line, group);

      if (kind === 'movie') {
        movies.push({ id: 'm:' + line, name: info.name, url: line, logo: info.logo, group });
      } else if (kind === 'series') {
        const m = info.name.match(SERIES_RE);
        let sName, sNum, eNum, eName;
        if (m && m[1].trim()) {
          sName = m[1].trim();
          sNum = parseInt(m[2], 10);
          eNum = parseInt(m[3], 10);
          eName = info.name;
        } else {
          sName = info.name.split(/\s+S\d+/i)[0].trim() || info.name;
          sNum = 1;
          eNum = 0;
          eName = info.name;
        }
        let s = seriesMap.get(sName);
        if (!s) {
          s = { id: 's:' + sName, name: sName, logo: info.logo, group, seasons: {} };
          seriesMap.set(sName, s);
        }
        const season = (s.seasons[sNum] = s.seasons[sNum] || []);
        if (!eNum) eNum = season.length + 1;
        season.push({ id: 'e:' + line, name: eName, url: line, episode: eNum });
      } else {
        live.push({ id: 'l:' + line, name: info.name, url: line, logo: info.logo, group, tvgId: info.tvgId });
      }
      info = null;
      extgrp = null;
    }

    const series = Array.from(seriesMap.values());
    for (const s of series) {
      for (const k of Object.keys(s.seasons)) s.seasons[k].sort((a, b) => a.episode - b.episode);
    }
    return { live, movies, series, epgUrl };
  }

  const api = { parseM3U };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.XJM3U = api;
})(typeof self !== 'undefined' ? self : this);
