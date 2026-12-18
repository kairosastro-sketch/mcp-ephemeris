# @cosmosos/mcp-ephemeris

**The real sky, for your AI.** An [MCP](https://modelcontextprotocol.io) server
that gives any assistant (Claude, Cursor, agents) **computed planetary
positions** — never guessed — computed from **NASA JPL's DE440 planetary
ephemeris** in pure TypeScript (no native addon, nothing to compile), and
**validated against JPL Horizons**: 0.19″ RMS on the benchmark.

> **Cardinal rule: the LLM never computes.** This server is a facade over an
> ephemeris engine. The model interprets; the sky is a fact.

*(Version française : <https://ludivin.com/notre-moteur>)*

Nothing to install? Use the hosted server: `https://ludivin.com/api/mcp`. [Setup, examples and troubleshooting](https://ludivin.com/en/notre-moteur) · [Privacy policy](https://ludivin.com/en/confidentialite#mcp)

## Quick start (Claude Desktop)

Open **Settings → Developer → Edit Config**, then add:

```json
{
  "mcpServers": {
    "ludivin": {
      "command": "npx",
      "args": ["-y", "@cosmosos/mcp-ephemeris"]
    }
  }
}
```

Fully quit Claude Desktop (system tray) and relaunch it. Then ask:
*"What's the moon phase today?"* — Claude calls the server and answers from
genuinely computed positions.

**Cursor / Windsurf / others**: add the same `ludivin` entry
(`command: npx`, `args: ["-y", "@cosmosos/mcp-ephemeris"]`) to your client's MCP
configuration.

## Tools exposed

**21 tools**, all backed by the same server-side computed engine.

### Positions & sky
| Tool | Input | Output |
|---|---|---|
| `get_planet_positions` | `datetime` (ISO UTC) | ecliptic positions of all bodies (sign, degree, retro) |
| `get_moon_phase` | `datetime` (ISO UTC) | moon phase, illumination %, description, Earth-Moon distance (km), next perigee and apogee |
| `get_current_sky` | `latitude`, `longitude` | the sky right now for a place: positions, angles, house cusps, aspects |
| `get_aspects` | `datetime` (ISO UTC) | grid of major + minor aspects between bodies |

### Natal chart & relationships
| Tool | Input | Output |
|---|---|---|
| `get_natal_chart` | birth + `zodiac` (tropical/sidereal), `houseSystem` (7 systems) | full chart: houses and cusps, aspects, ASC/MC, moon phase, Hermetic Lots, Egyptian terms |
| `get_transits` | birth + optional `datetime`, `maxOrb` | transit→natal aspects (planets, ASC, MC), sorted by orb |
| `get_transit_dates` | birth + `start`, `end`, optional `bodies`, `natalPoints` | dated transits over a period: window within 1°, exact instants (retrograde passes included) or closest approach |
| `get_synastry` | two births | positions and signs of both, inter-chart aspects, aspects to the other's ASC and MC, harmony/tension summary |
| `get_composite_chart` | two births | midpoint composite chart: positions, Ascendant, Midheaven, aspects |
| `get_secondary_progressions` | birth + `targetDate` | progressed positions ("a day for a year") |
| `get_solar_arc` | birth + `targetDate` | solar arc, directed points + contacts within 1° |
| `get_solar_return` | birth + `year` (+ optional place) | instant + chart of the solar return |
| `get_lunar_return` | birth + optional `after` | instant + chart of the next lunar return |

### Celestial events
| Tool | Input | Output |
|---|---|---|
| `get_ingresses` | `body`, `start`, `end` | sign-change dates (retrograde-robust), 30 years max per call (3 for the Moon) |
| `get_retrograde_windows` | `body`, `start`, `end` | retrograde/direct stations over the range, 30 years max per call |
| `get_eclipse_details` | `datetime`, `kind` | magnitude, obscuration, Saros of a known eclipse *(swisseph)* |
| `get_next_eclipse` | `from`, `kind`, optional `backward` | next/previous eclipse: maximum, type, zodiac position, contacts *(swisseph)* |

### Astrocartography, numerology, authority
| Tool | Input | Output |
|---|---|---|
| `get_astrocartography` | `datetime` (ISO UTC), optional `bodies` | planetary MC/IC lines + parans (crossings); rising and setting lines as points for the `bodies` asked |
| `get_life_path` | `date` (YYYY-MM-DD) | life-path number (numerology), intermediate total, master number |
| `get_engine_diagnostic` | — | active engine, native addon load status, real precision |
| `validate_against_horizons` | `datetime`, optional `bodies` | delta of our positions vs JPL Horizons (NASA) in arcseconds, with a `statut` field (complete, partial or failed) — network required |

*(swisseph)* = computed by `de440` for 1850-2150; outside that range, requires the Swiss Ephemeris addon, installed separately (returns `null` without it).

## Precision

The default `de440` engine reads a compact re-fit of **JPL DE440** (the
planetary ephemeris NASA uses for spacecraft navigation) and applies the same
reduction as JPL Horizons: light time, solar light deflection, aberration,
IAU 2006 precession and IAU 2000B nutation. Measured against Horizons
(apparent geocentric ecliptic longitude, one position every 30 days,
1850-2149, 2026-12-16):

| Body | rms | max |
|---|---|---|
| Moon | 0.19″ | 0.37″ |
| Mars | 0.19″ | 1.7″ |
| Neptune | 0.14″ | 0.27″ |
| All bodies, incl. Chiron, Ceres, Pallas, Juno, Vesta | 0.19″ | 4″ |

The few peaks above 1″ all occur within 0.25° of the Sun (small difference in
the light-deflection model). Points that are
not bodies were checked separately: true Lilith (osculating lunar apogee)
matches Horizons' osculating elements to < 0.05″; mean node and mean Lilith
match Swiss Ephemeris to < 1″; house cusps (Placidus, Koch, Regiomontanus,
Campanus, Porphyry) match Swiss Ephemeris to < 0.2″. Beyond the polar circles,
Placidus and Koch (and Regiomontanus/Campanus when their houses would run
backwards) fall back to Porphyry, as reported by the `systemeMaisons` field. Eclipses: over
1850-2149, every lunar eclipse and 681 of 682 solar eclipses of NASA's Five
Millennium Canon are found (the missing one grazes the South Pole at
magnitude 0.0013), none invented, with the same type, Saros series and member;
greatest eclipse within 0.6 s (solar) and 3 s (lunar).

Check it yourself with the `validate_against_horizons` tool.

## Engines

Computation is routed by the `ASTRO_ENGINE` variable:

- **`de440`** (default) — JPL DE440 in pure TypeScript, data file shipped in
  the package (1.9 MB), covers **1850-2150**. Works everywhere Node runs.
- **`swisseph`** — Swiss Ephemeris (Moshier mode), native addon **not
  installed by the package** (AGPL, see License): add it yourself with
  `npm install swisseph` in the directory you start the server from.
  Arcsecond-level precision; used for dates outside 1850-2150.
- **`astracore`** — in-house pure-TypeScript engine (VSOP/Meeus), last-resort
  fallback. **Not precise**: planets can be off by around a degree (several
  degrees for Mars), which can flip a sign near a cusp.

Outside 1850-2150, `de440` hands over to `swisseph` if installed, otherwise to
`astracore`; the `moteur` field of each answer names the engine that actually
computed it. To force an engine: `ASTRO_ENGINE=de440|swisseph|astracore`.

## Privacy

The server runs **on your machine**: your birth data is sent nowhere. Only
`validate_against_horizons` makes an outbound request (to NASA's public API).

## Requirements

- Node.js ≥ 20.
- Nothing else for 1850-2150. For other dates, `swisseph` (installed
  separately) needs a C++ build chain (`python3`, `make`, a compiler).

## About

Powered by the astrology engine of [Ludivin](https://ludivin.com). Learn more
about the precision and architecture: <https://ludivin.com/notre-moteur>.

## License

[MIT](./LICENSE) — free for any use, including commercial.

Note: the `swisseph` addon (Swiss Ephemeris, Astrodienst) is
not covered by this license and is not installed with the package. If you add
it, it comes under its own terms: AGPL-3.0, or a commercial Swiss Ephemeris license.
Without it, the package uses only MIT code, BSD-licensed ERFA routines and
public JPL data.

Third-party notices (JPL DE440 / Horizons data, ERFA BSD license) are in
[`NOTICE`](./NOTICE).

## Development

This repository is **self-contained**: the ephemeris engine is vendored in
`vendor/ephemeris/` (source), and the build inlines it into `dist/` via
[`tsup`](https://tsup.egoist.dev/).

```bash
pnpm install          # or npm install
pnpm build            # bundles dist/index.js (engine inlined)
pnpm start            # runs the MCP server (stdio) locally
```

- Default engine: `de440` (data file in `data/`, located next to `dist/`).
  Force via `ASTRO_ENGINE=de440|swisseph|astracore`.
- The vendored engine is a snapshot of `@astro-platform/ephemeris` (Llmastro),
  re-synced manually.
