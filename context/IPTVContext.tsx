import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { openStalker, getStalkerChannels, createStalkerLink, StalkerSession } from '../services/stalkerService';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { 
  IPTVContextType, 
  IPTVProfile, 
  XtreamProfile, 
  Channel, 
  Movie, 
  Series,
  Season,
  Episode
} from '../types'; 

const seriesRegex = /^(.*?)[\s._\-|:]*S(\d{1,3})[\s._\-]*E(\d{1,4})\b/i;
const PROFILES_STORAGE_KEY = 'IPTV_PROFILES';

const IPTVContext = createContext<IPTVContextType | undefined>(undefined);

export const IPTVProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [profiles, setProfiles] = useState<IPTVProfile[]>([]);
  const [currentProfile, setCurrentProfile] = useState<IPTVProfile | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [movies, setMovies] = useState<Movie[]>([]);
  const [series, setSeries] = useState<Series[]>([]);
  const [currentStream, setCurrentStream] = useState<{ url: string; id: string; } | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const stalkerRef = useRef<StalkerSession | null>(null);
 
  useEffect(() => {
    const loadProfilesFromStorage = async () => {
      try {
        const profilesJson = await AsyncStorage.getItem(PROFILES_STORAGE_KEY);
        if (profilesJson) {
          try {
            const storedProfiles = JSON.parse(profilesJson);
            setProfiles(storedProfiles);
          } catch (parseError) {
            console.error("Données de profil corrompues, nettoyage...", parseError);
            await AsyncStorage.removeItem(PROFILES_STORAGE_KEY);
            setProfiles([]);
          }
        }
      } catch (e) {
        console.error("Échec du chargement des profils depuis le stockage", e);
      }
    };
    loadProfilesFromStorage();
  }, []);

  const addProfile = async (profile: IPTVProfile) => {
    try {
      const newProfiles = [...profiles, profile];
      setProfiles(newProfiles);
      await AsyncStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(newProfiles));
    } catch (e) {
      console.error("Failed to save profile", e);
    }
  };

  const removeProfile = async (id: string) => {
    try {
      const newProfiles = profiles.filter(profile => profile.id !== id);
      setProfiles(newProfiles);
      await AsyncStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(newProfiles));
      if (currentProfile?.id === id) {
        unloadProfile();
      }
    } catch (e) {
      console.error("Failed to remove profile", e);
    }
  };
    
  const editProfile = async (updatedProfile: IPTVProfile) => {
    try {
      const newProfiles = profiles.map(profile => 
        profile.id === updatedProfile.id ? updatedProfile : profile
      );
      setProfiles(newProfiles);
      await AsyncStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(newProfiles));
      
      if (currentProfile?.id === updatedProfile.id) {
        setCurrentProfile(updatedProfile);
      }
    } catch (e) {
      console.error("Failed to edit profile", e);
    }
  };
  
  const loadProfile = async (profile: IPTVProfile) => {
    setIsLoading(true);
    setError(null);
    setChannels([]);
    setMovies([]);
    setSeries([]);
    
    try {
      if (profile.type === 'm3u') {
        await loadM3U(profile.url);
      } 
      else if (profile.type === 'xtream') {
        
        await loadXtream(profile); 
      }
      else if (profile.type === 'stalker') {
        const session = await openStalker(profile);
        stalkerRef.current = session;
        const ch = await getStalkerChannels(session);
        if (!ch.length) throw new Error("Le portail n'a renvoyé aucune chaîne.");
        setChannels(ch);
      }
      setCurrentProfile(profile);
    } catch (e: any) {
      console.error("Échec du chargement du profil:", e);
      setError(e.message || "Erreur inconnue"); 
    } finally {
      setIsLoading(false);
    }
  };
  
  const unloadProfile = () => {
    setCurrentProfile(null);
    setChannels([]);
    setMovies([]);
    setSeries([]);
    setError(null);
    setCurrentStream(null);
  };

  const loadM3U = async (url: string) => {
    let m3uContent = '';
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Erreur réseau: ${response.status}`);
      m3uContent = await response.text();
    } catch (fetchError: any) {
      throw new Error(`Impossible de télécharger la liste : ${fetchError.message}`);
    }

    try {
      const { channels, movies, series } = parseM3U(m3uContent);
      setChannels(channels);
      setMovies(movies);
      setSeries(series);
      
      if (channels.length === 0 && movies.length === 0 && series.length === 0) {
        throw new Error("Le fichier M3U est valide mais ne contient aucun média.");
      }
    } catch (parseError: any) {
      console.error("Erreur de parsing M3U:", parseError);
      throw new Error(`Erreur de format M3U : ${parseError.message}`);
    }
  };

  const parseM3U = (m3uContent: string): { channels: Channel[], movies: Movie[], series: Series[] } => {
    // Gère les fins de ligne Windows (\r\n) et le BOM UTF-8
    const lines = m3uContent.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    const channels: Channel[] = [];
    const movies: Movie[] = [];
    const seriesMap = new Map<string, Series>();
    let currentItemInfo: { name: string, logo?: string, group: string, tvgId?: string } | null = null;
    const tvgIdRegex = /tvg-id="([^"]*)"/;
    const tvgLogoRegex = /tvg-logo="([^"]*)"/;
    const groupTitleRegex = /group-title="([^"]*)"/;

    // Le titre commence après la première virgule HORS guillemets
    // (l'ancienne regex coupait au mauvais endroit si group-title ou le nom contenaient une virgule)
    const splitExtinf = (l: string): [string, string] => {
      let inQuote = false;
      for (let i = 8; i < l.length; i++) {
        if (l[i] === '"') inQuote = !inQuote;
        else if (l[i] === ',' && !inQuote) return [l.slice(8, i), l.slice(i + 1)];
      }
      return [l.slice(8), ''];
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#EXTINF:')) {
        const [attributes, name] = splitExtinf(line);
        currentItemInfo = { name: (name || 'Sans nom').trim(), tvgId: attributes.match(tvgIdRegex)?.[1], logo: attributes.match(tvgLogoRegex)?.[1], group: attributes.match(groupTitleRegex)?.[1] || 'Inconnu' };
      } else if (!line.startsWith('#') && currentItemInfo) {
        const url = line;
        if (url.includes('/movie/')) {
          movies.push({ id: url, name: currentItemInfo.name, streamUrl: url, cover: currentItemInfo.logo, group: currentItemInfo.group });
        } 
        else if (url.includes('/series/')) {
          const match = currentItemInfo.name.match(seriesRegex);
          let seriesName: string, seasonNum: number, episodeNum: number, episodeName: string;
          
          if (match) {
            seriesName = match[1].trim();
            seasonNum = parseInt(match[2]);
            episodeNum = parseInt(match[3]);
            episodeName = `Épisode ${episodeNum}`;
          } else {
            seriesName = currentItemInfo.name.split(/ S\d+/i)[0].trim();
            if (seriesName === "") { seriesName = currentItemInfo.name; }
            seasonNum = 1;
            episodeNum = (seriesMap.get(seriesName)?.seasons[0]?.episodes.length || 0) + 1;
            episodeName = currentItemInfo.name;
          }

          if (!seriesMap.has(seriesName)) {
            seriesMap.set(seriesName, { id: seriesName, name: seriesName, cover: currentItemInfo.logo, group: currentItemInfo.group, seasons: [] });
          }
          const currentSeries = seriesMap.get(seriesName)!;

          let currentSeason = currentSeries.seasons.find(s => s.seasonNumber === seasonNum);
          if (!currentSeason) {
            currentSeason = { id: `${seriesName}-S${seasonNum}`, name: `Saison ${seasonNum}`, seasonNumber: seasonNum, episodes: [] };
            currentSeries.seasons.push(currentSeason);
            currentSeries.seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);
          }
          
          currentSeason.episodes.push({ id: url, name: episodeName, streamUrl: url, episodeNumber: episodeNum });
          currentSeason.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);

        } else {
          channels.push({ id: currentItemInfo.tvgId || url, name: currentItemInfo.name, url: url, logo: currentItemInfo.logo, group: currentItemInfo.group, tvgId: currentItemInfo.tvgId });
        }
        currentItemInfo = null;
      }
    }
    const series = Array.from(seriesMap.values());
    return { channels, movies, series };
  };
  
  // --- NOUVELLE LOGIQUE DE CHARGEMENT XTREAM ---
  const loadXtream = async (profile: IPTVProfile) => {
    // S'assurer que le profil est de type Xtream
    if (profile.type !== 'xtream') return;

    const { serverUrl, username, password } = profile;
    const baseUrl = `${serverUrl}/player_api.php?username=${username}&password=${password}`;

    // 1. Authentification
    let authResponse;
    try {
      authResponse = await fetch(baseUrl);
      if (!authResponse.ok) throw new Error(`Erreur serveur: ${authResponse.status}`);
      
      const authData = await authResponse.json();
      if (!authData?.user_info || String(authData.user_info.auth) === '0') {
        throw new Error("Authentification échouée. Vérifiez vos identifiants.");
      }
    } catch (e: any) {
      throw new Error(`Connexion au serveur échouée: ${e.message}`);
    }

    // 2. Récupérer tous les types de flux
    const allStreamsUrl = `${baseUrl}&action=get_live_streams`;
    const vodStreamsUrl = `${baseUrl}&action=get_vod_streams`;
    const seriesStreamsUrl = `${baseUrl}&action=get_series`;

    try {
      const getJson = async (u: string) => {
        try { const r = await fetch(u); const j = await r.json(); return Array.isArray(j) ? j : []; } catch { return []; }
      };
      const [liveData, vodData, seriesData, liveCats, vodCats, seriesCats] = await Promise.all([
        getJson(allStreamsUrl),
        getJson(vodStreamsUrl),
        getJson(seriesStreamsUrl),
        getJson(`${baseUrl}&action=get_live_categories`),
        getJson(`${baseUrl}&action=get_vod_categories`),
        getJson(`${baseUrl}&action=get_series_categories`),
      ]);
      // Les flux Xtream ne contiennent que category_id : on récupère les noms à part
      const catMap = (arr: any[]) => new Map<string, string>(arr.map((c: any) => [String(c.category_id), c.category_name]));
      const liveCatMap = catMap(liveCats), vodCatMap = catMap(vodCats), seriesCatMap = catMap(seriesCats);
      
      // 3. Parser les données
      
      const parsedChannels: Channel[] = liveData.map((channel: any): Channel => ({
        id: channel.stream_id.toString(),
        name: channel.name,
        url: `${serverUrl}/live/${username}/${password}/${channel.stream_id}.ts`,
        logo: channel.stream_icon,
        group: liveCatMap.get(String(channel.category_id)) || 'Live TV',
        tvgId: channel.epg_channel_id,
      }));
      setChannels(parsedChannels);

      const parsedMovies: Movie[] = vodData.map((movie: any): Movie => ({
        id: movie.stream_id.toString(),
        name: movie.name,
        streamUrl: `${serverUrl}/movie/${username}/${password}/${movie.stream_id}.${movie.container_extension}`,
        cover: movie.stream_icon,
        group: vodCatMap.get(String(movie.category_id)) || 'VOD',
      }));
      setMovies(parsedMovies);
      
      const parsedSeries: Series[] = seriesData.map((series: any): Series => ({
        id: series.series_id.toString(),
        name: series.name,
        cover: series.cover,
        group: seriesCatMap.get(String(series.category_id)) || 'Séries',
        seasons: [] // Vide pour l'instant
      }));
      setSeries(parsedSeries);
      // Note: La logique pour charger les saisons/épisodes de Xtream
      // doit être ajoutée dans 'SeasonScreen.tsx' (un appel API
      // au moment où l'utilisateur clique sur la série).

    } catch (e: any) {
      console.error("Erreur lors de la récupération des flux Xtream", e);
      throw new Error("Impossible de charger les listes de flux.");
    }
  };
  // --- FIN DE LA LOGIQUE XTREAM ---
  
  const playStream = async (stream: { url: string; id: string; }) => {
    // Stalker : le lien réel (avec jeton) est créé au moment de la lecture
    if (stream.url.startsWith('stalker:')) {
      setCurrentStream(null);
      try {
        if (!stalkerRef.current) throw new Error('Session Stalker absente, rechargez le profil.');
        const url = await createStalkerLink(stalkerRef.current, stream.url.slice(8));
        setCurrentStream({ url, id: stream.id });
      } catch (e: any) {
        setError(e.message || 'Lecture impossible');
      }
      return;
    }
    setCurrentStream(stream);
  };
  
  return (
    <IPTVContext.Provider
      value={{
        profiles,
        currentProfile,
        channels,
        movies,
        series,
        currentStream,
        isLoading,
        error,
        addProfile,
        removeProfile,
        editProfile, 
        loadProfile,
        unloadProfile,
        setCurrentProfile, 
        playStream,
      }}
    >
      {children}
    </IPTVContext.Provider>
  );
};

export const useIPTV = () => {
  const context = useContext(IPTVContext);
  if (!context) {
    throw new Error('useIPTV() doit être utilisé à l\'intérieur d\'un IPTVProvider');
  }
  return context;
};