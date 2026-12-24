# Místní skupina galaxií

Interaktivní model Mléčné dráhy, galaxií M31 a M33, Magellanových mračen a desítek
trpasličích galaxií a kulových hvězdokup. Zoom je plynulý od milionů světelných let
až k jednotlivým hvězdám.

```sh
npm install
npm run dev      # vývojový server
npm run build    # jediný soubor dist/index.html
npm test         # kontroly fyzikálního modelu
```

Vyžaduje prohlížeč s WebGPU. Stránka musí běžet přes HTTPS nebo na localhostu.

## Jak to funguje

Čisté WebGPU a TypeScript, bez vykreslovací knihovny a bez závislostí za běhu.

1. **Hustotní mapy** (`shaders/bake.wgsl`): při startu GPU spočítá pro každou diskovou
   galaxii mapu 2048 × 2048 s mladými a starými hvězdami, prachem a mlhovinami.
2. **Difuzní světlo** (`shaders/diffuse.wgsl`): průchod paprsku trojrozměrnou hustotou
   s pohlcováním a červenáním v prachu.
3. **Jednotlivé hvězdy** (`octree.ts`, `shaders/stars.wgsl`): oktantový strom vybere
   buňky, v nichž může být vidět hvězda dané svítivosti, a compute shader v nich hvězdy
   vygeneruje. Stejné místo má vždy stejné hvězdy.
4. **Zachování světla** (`lf.ts`): o světlo hvězd vykreslených jednotlivě se zmenší
   difuzní složka, takže se celkový jas při zoomu nemění.

Mezní hvězdná velikost se průběžně upravuje, aby počet hvězd odpovídal nastavení.

## Co je skutečné a co generované

| Skutečné (zaokrouhlené hodnoty z literatury) | Generované |
|---|---|
| polohy, vzdálenosti, svítivosti a rozměry galaxií | poloha každé jednotlivé hvězdy |
| natočení disků M31, M33 a Magellanových mračen | drobná struktura ramen, prachu a mlhovin |
| průběh ramen Mléčné dráhy ve změřené oblasti (Reid et al. 2019) | pokračování ramen za Galaktickým středem |
| tvar funkce svítivosti a hustota hvězd u Slunce | ramena ostatních galaxií |

Hodnoty v `catalog.ts`, `lf.ts` a `bake.wgsl` byly zapsány ručně a nejsou strojově
porovnané s katalogy. Hvězdy na obloze proto netvoří skutečná souhvězdí. Jas je
převeden asinh křivkou jako u astronomických snímků, okem by galaxie byly mnohem slabší.
