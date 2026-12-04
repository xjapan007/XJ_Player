# Super XJ Player

![Project Header Image](./assets/images/header.jpg.jpg)

Lecteur IPTV open-source, disponible en **deux versions** :

| Version | Pour qui | Où |
|---|---|---|
| **PWA (web)** | iPhone, Android, PC — aucune installation de store, aucun build | [`docs/`](./docs) → **https://xjapan007.github.io/XJ_Player/** |
| **App native** (React Native / Expo + VLC) | Android / iOS avec un *development build* | racine du dépôt |

Formats pris en charge : **M3U** (URL ou fichier), **Xtream Codes**, **Stalker / MAG (MAC)**.

---

## 📱 Version PWA

### Fonctions
* Profils **M3U par URL**, **M3U par fichier** (importé depuis le téléphone), **Xtream Codes**, **Stalker / MAG**
* Onglets **Chaînes / Films / Séries / Favoris**, catégories, recherche
* Séries avec **saisons et épisodes** (M3U, Xtream et Stalker)
* Lecteur **HLS** (`hls.js`, ou natif sur iPhone) et **MPEG-TS** (`mpegts.js`), avec essais automatiques de plusieurs formats
* **Favoris**, cache hors-ligne de la dernière playlist, installation sur l'écran d'accueil

### Mise en ligne (à faire une seule fois)
1. Sur GitHub : **Settings → Pages**
2. *Build and deployment → Source* : **Deploy from a branch**
3. Branche **`main`**, dossier **`/docs`** → **Save**
4. Après 1–2 minutes l'app est sur **https://xjapan007.github.io/XJ_Player/**

### Installer sur le téléphone
* **iPhone** : ouvrir le lien dans **Safari** → bouton **Partager** → **Sur l'écran d'accueil**
* **Android / PC (Chrome, Edge)** : bouton **Installer** en haut de l'app

### Le proxy (gratuit, en un clic)
Une page web en `https://` **ne peut pas** lire des flux en `http://` (la plupart des serveurs IPTV), certains serveurs
bloquent les navigateurs, et **Stalker** demande d'envoyer l'adresse MAC dans un cookie, ce qu'un navigateur ne sait pas faire.
Le proxy règle ces trois problèmes. Il tourne gratuitement sur votre propre compte Cloudflare.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/xjapan007/XJ_Player/tree/main/proxy)

1. Touchez le bouton ci-dessus (ou **⚙ Réglages → Installer le proxy sur Cloudflare** dans l'app).
2. Créez un compte Cloudflare gratuit si besoin, et autorisez GitHub quand c'est demandé.
3. Laissez tout par défaut → **Create and deploy**.
4. Copiez l'adresse affichée à la fin (elle finit par **`.workers.dev`**).
5. Dans l'app : **⚙ Réglages → URL du proxy** → collez → **Enregistrer** (le test doit afficher ✅).

Si vous avez connecté le dépôt entier à Cloudflare (Workers & Pages → Import a repository), ça marche aussi :
le fichier [`wrangler.jsonc`](./wrangler.jsonc) à la racine indique à Cloudflare de ne déployer que le proxy.

Sécurité : le proxy n'accepte que les requêtes venant de `https://xjapan007.github.io` (variable `ALLOWED_ORIGINS`
dans [`proxy/wrangler.jsonc`](./proxy/wrangler.jsonc)). Option : ajoutez une variable secrète `KEY` dans Cloudflare et
mettez `?key=VOTRE_CLE` à la fin de l'URL du proxy dans l'app.

L'app utilise par défaut le proxy `https://xj-player.brunomiguel050678.workers.dev` (modifiable dans ⚙ Réglages).

Sans proxy, l'app fonctionne quand même avec les playlists importées en fichier et les serveurs en `https://` qui autorisent les navigateurs.

### Tester en local
```bash
npx serve docs
```
puis ouvrir http://localhost:3000 (en `http://` local, les flux `http://` passent sans proxy, sauf Stalker).

---

## 🤖 App native (React Native / Expo)

L'app utilise une librairie native VLC (`react-native-vlc-media-player`) : elle **ne fonctionne pas avec Expo Go**,
il faut un *development build*.

```bash
git clone https://github.com/xjapan007/XJ_Player.git
cd XJ_Player
npm install
npx expo login
eas build --profile development --platform android   # installer l'APK obtenu
npx expo start --dev-client                           # puis scanner le QR code avec l'app installée
```

Dans l'app native, Stalker fonctionne **sans proxy** (l'app peut envoyer le cookie MAC elle-même).

---

## ✅ Avancement

### Corrigé / fait
* `[x]` **Plantage au chargement d'un profil M3U** : parser réécrit (fins de ligne Windows, BOM, virgules dans les noms
  et les catégories, URL non `http`). Non re-vérifié sur un appareil Android.
* `[x]` **Require cycle** : les écrans importent maintenant `RootStackParamList` en `import type`
* `[x]` Type `ProfileType` manquant ajouté
* `[x]` **Xtream Codes** : connexion, chaînes, films, séries, **noms des catégories** (ils n'apparaissaient pas)
* `[x]` **Stalker / MAG** : app native (chaînes en direct) et PWA (chaînes, films, séries)
* `[x]` Onglets Chaînes / Films / Séries, édition des profils
* `[x]` **Version PWA** + proxy Cloudflare

### Reste à faire
* `[ ]` App native : films et séries Stalker, saisons/épisodes Xtream dans `SeasonScreen`
* `[ ]` **EPG** (guide des programmes, XMLTV)
* `[ ]` En-têtes HTTP personnalisés (`User-Agent`, `Referer`) par profil
* `[ ]` PWA : reprise de lecture, historique

---

## 🗂️ Structure

```
docs/                PWA (HTML/CSS/JS sans build) — publiée par GitHub Pages
  index.html, app.js, m3u.js, styles.css, sw.js, manifest.webmanifest, icons/
proxy/               Proxy Cloudflare Worker (bouton "Deploy to Cloudflare")
App.tsx, screens/, components/, context/, services/, types/   App React Native
```

## 🤝 Contribuer
1. **Fork** du dépôt
2. Une branche (`git checkout -b feature/ma-fonction`)
3. Vos modifications
4. Une **Pull Request** qui explique ce qui a changé

## 📄 Licence
MIT
