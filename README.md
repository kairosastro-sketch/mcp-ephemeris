# @cosmosos/mcp-ephemeris

**Le vrai ciel, pour votre IA.** Un serveur [MCP](https://modelcontextprotocol.io)
qui donne à n'importe quel assistant (Claude, Cursor, agents) des **positions
planétaires calculées** — jamais devinées — grâce au moteur d'éphémérides
[Swiss Ephemeris](https://www.astro.com/swisseph/), et **validées contre
JPL Horizons (NASA)** à moins d'une seconde d'arc.

> **Principe cardinal : le LLM ne calcule jamais.** Ce serveur est une façade sur
> un moteur d'éphémérides. Le modèle interprète&nbsp;; le ciel, lui, est un fait.

## Démarrage rapide (Claude Desktop)

Ouvrez **Réglages → Développeur → Modifier la configuration**, puis ajoutez&nbsp;:

```json
{
  "mcpServers": {
    "llmastro": {
      "command": "npx",
      "args": ["-y", "@cosmosos/mcp-ephemeris"]
    }
  }
}
```

Quittez complètement Claude Desktop (barre des tâches) et relancez-le. Demandez
ensuite&nbsp;: *« Quelle est la phase de la Lune aujourd'hui ? »* — Claude appelle
le serveur et répond à partir de positions réellement calculées.

**Cursor / Windsurf / autres** : ajoutez la même entrée `llmastro`
(`command: npx`, `args: ["-y", "@cosmosos/mcp-ephemeris"]`) dans la configuration
MCP de votre client.

## Outils exposés

**19 outils**, tous adossés au même moteur calculé côté serveur.

### Positions & ciel
| Outil | Entrée | Sortie |
|---|---|---|
| `get_planet_positions` | `datetime` (ISO UTC) | positions écliptiques de tous les corps (signe, degré, rétro) |
| `get_moon_phase` | `datetime` (ISO UTC) | phase lunaire, illumination %, description |
| `get_current_sky` | `latitude`, `longitude` | le ciel maintenant (transits du moment) pour un lieu |
| `get_aspects` | `datetime` (ISO UTC) | grille d'aspects majeurs+mineurs entre les corps |

### Thème natal & relations
| Outil | Entrée | Sortie |
|---|---|---|
| `get_natal_chart` | naissance + `zodiac` (tropical/sidéral), `houseSystem` (7 systèmes) | thème complet : maisons, aspects, ASC/MC, phase lunaire, Lots hermétiques |
| `get_transits` | naissance + `datetime` optionnel | aspects transit→natal, triés par orbe |
| `get_synastry` | deux naissances | aspects inter-thèmes + résumé harmonie/tension |
| `get_composite_chart` | deux naissances | thème composite par mi-points |
| `get_secondary_progressions` | naissance + `targetDate` | positions progressées (« un jour = un an ») |
| `get_solar_return` | naissance + `year` (+ lieu optionnel) | instant + thème du retour solaire |
| `get_lunar_return` | naissance + `after` optionnel | instant + thème du prochain retour lunaire |

### Événements célestes
| Outil | Entrée | Sortie |
|---|---|---|
| `get_ingresses` | `body`, `start`, `end` | dates de changement de signe (robuste au rétrograde) |
| `get_retrograde_windows` | `body`, `start`, `end` | stations rétrograde/directe sur la période |
| `get_eclipse_details` | `datetime`, `kind` | magnitude, obscuration, Saros d'une éclipse connue *(swisseph)* |
| `get_next_eclipse` | `from`, `kind`, `backward` optionnel | prochaine/précédente éclipse : maximum, type, contacts *(swisseph)* |

### Astrocartographie, numérologie, autorité
| Outil | Entrée | Sortie |
|---|---|---|
| `get_astrocartography` | `datetime` (ISO UTC) | lignes planétaires MC/IC + parans (croisements) |
| `get_life_path` | `date` (YYYY-MM-DD) | nombre du chemin de vie (numérologie) |
| `get_engine_diagnostic` | — | moteur actif, chargement de l'addon natif, précision réelle |
| `validate_against_horizons` | `datetime`, `bodies` optionnel | écart de nos positions vs JPL Horizons (NASA) en secondes d'arc — réseau requis |

*(swisseph)* = nécessite l'addon natif Swiss Ephemeris ; renvoie `null` en repli AstraCore.

## Précision

Sous [Swiss Ephemeris](https://www.astro.com/swisseph/), les positions
correspondent à la référence mondiale **JPL Horizons (NASA)** à moins d'une
seconde d'arc (mesuré au 2026-07-19) :

| Corps | Écart vs NASA |
|---|---|
| Soleil | 0,2″ |
| Lune | 1,5″ |
| Jupiter | 0,1″ |
| Pluton | 0,4″ |

Vérifiez-le vous-même avec l'outil `validate_against_horizons`.

## Deux moteurs

Le calcul est routé selon la variable `ASTRO_ENGINE` :

- **`swisseph`** (par défaut) — Swiss Ephemeris, addon natif, précision
  sub-arcseconde. Se compile automatiquement là où une chaîne de build C++ est
  présente (Linux, macOS, la plupart des serveurs).
- **`astracore`** — moteur maison pur TypeScript (VSOP/Meeus), **sans binaire
  natif**. Utilisé en repli automatique quand `swisseph` n'a pas pu être compilé
  (fréquent sous Windows). Soleil et Lune restent précis&nbsp;; les planètes
  externes dérivent de quelques minutes d'arc.

Pour forcer un moteur : `ASTRO_ENGINE=swisseph` ou `ASTRO_ENGINE=astracore`.

## Confidentialité

Le serveur tourne **sur votre machine** : vos données de naissance ne sont
envoyées nulle part. Seul `validate_against_horizons` effectue une requête
sortante (vers l'API publique de la NASA).

## Prérequis

- Node.js ≥ 20.
- Pour la précision maximale (`swisseph`) : une chaîne de build C++
  (`python3`, `make`, un compilateur) sur la machine. Sinon, repli automatique
  sur `astracore`, sans configuration.

## À propos

Propulsé par le moteur d'astrologie de [Llmastro](https://llmastro.com). En
savoir plus sur la précision et l'architecture :
<https://llmastro.com/notre-moteur>.

## Licence

**Gratuit pour un usage non commercial** (personnel, recherche, éducation,
organisations à but non lucratif) — sous licence
[PolyForm Noncommercial 1.0.0](./LICENSE).

**Usage commercial / professionnel : licence payante requise.** Pour l'obtenir,
contactez KAIROSAST LTD via <https://llmastro.com/contact>.

À noter : la dépendance optionnelle `swisseph` (Swiss Ephemeris, Astrodienst) a
sa propre licence (AGPL ou licence commerciale Swiss Ephemeris) et n'est pas
couverte par la présente. Les usages professionnels doivent s'y conformer
séparément.

## Développement

Ce dépôt est **autonome** : le moteur d'éphémérides est vendoré dans
`vendor/ephemeris/` (source), et le build l'inline dans `dist/` via
[`tsup`](https://tsup.egoist.dev/).

```bash
pnpm install          # ou npm install
pnpm build            # bundle dist/index.js (moteur inliné)
pnpm start            # lance le serveur MCP (stdio) en local
```

- Moteur par défaut : `swisseph` (précision sub-arcseconde) si l'addon natif
  compile, sinon repli automatique `astracore` (pur TypeScript, sans binaire).
  Forcer via `ASTRO_ENGINE=swisseph|astracore`.
- Le moteur vendoré est un instantané de `@astro-platform/ephemeris`
  (Llmastro) ; il est re-synchronisé manuellement.
