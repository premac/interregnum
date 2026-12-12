# Plane AR

Prohlížečová AR aplikace: kovové Meccano letadélko létá v reálném prostoru (interiér i venku) na iPhonu v Safari.

## Spuštění na iPhonu (Safari)

1. Otevři nasazenou URL aplikace (nebo lokální HTTPS / `localhost` na stejné Wi‑Fi).
2. Klepni **Spustit let** a povol **kameru**.
3. Na iOS 13+ povol i **pohyb / orientaci** zařízení (systémový dialog).
4. Táhni prstem po obrazovce — nos letadla míří do středu viewportu.
5. Klepni **Přidat povrch**, když míříš na zem nebo zeď — rozšíříš mapu pro kolize.

Bez kamery lze zvolit **Demo bez kamery** (virtuální místnost).

## Vývoj lokálně

```bash
npm install
npm run dev
```

Otevři `http://127.0.0.1:5173`. Kameru prohlížeč povolí na `localhost`; na telefonu přes LAN IP je potřeba HTTPS.

```bash
npm run build
npm run preview
```

## Co funguje na iOS

| Režim | Kdy | Poznámka |
| --- | --- | --- |
| **Kamera + orientace** | iPhone Safari (výchozí praktická cesta) | Zadní kamera jako pozadí, `DeviceOrientation` otáčí pohled, letadlo létá ve světových souřadnicích vázaných na zařízení |
| **WebXR `immersive-ar`** | Pokud prohlížeč session podpoří (častěji Android Chrome) | Hit-testy plní mapu okolí |
| **Demo** | Vždy | Bez kamery, pro ladění a náhled modelu |

### Limity iOS Safari

- Safari na iPhonu **obvykle neposkytuje plné WebXR world tracking / mesh** jako nativní ARKit aplikace.
- Aplikace proto na iOS používá **fallback: `getUserMedia` + DeviceOrientation** a **aproximovanou occupancy mapu** (výchozí podlaha, sken při pohledu dolů, ruční kotvy „Přidat povrch“).
- Kolize tedy nejsou LiDAR mesh — při nárazu do zmapovaného povrchu letadlo **odskočí / sklouzne**.
- Orientace vyžaduje gesto uživatele (permission) a funguje spolehlivěji na skutečném zařízení než v desktopovém emulátoru.

## Model a řízení

- Letadlo je **procedurální Three.js** model: perforované stříbrné pásy, červená křídla, velká přední kola, šrouby (Meccano vzhled dle referenčních fotek).
- **Drag steering:** táhnutí posune letadlo v rovině obrazovky; nos se plynule otáčí ke **středu viewportu**.

## Kolizní mapa

`WorldMap` drží:

1. výchozí podlahovou rovinu pod „výškou očí“,
2. roviny z WebXR hit-testů (kde jsou k dispozici),
3. uživatelské kotvy a měkké occupancy buňky ze skenu.

Sféra kolem letadla se testuje proti rovinám / voxelům → bounce nebo skim.

## Stack

Vite · Three.js · WebXR (volitelně) · vanilkové ES moduly
