# FoxMaster-Data

Static game dictionaries and artwork assets for **FoxMaster (狐老师)** in-app hot-updates.
This repository contains **data and static assets only** (no application source code).

## Files

- `manifest.json` — Current dictionary version, SHA-256 checksums, and item counts.
- `species_catalog.json` — Species bounds, wild IDs, evolution chains, scenes, natures, bloodlines, and boss IDs.
- `inventory_metadata.json` — Egg configs/items/types, fruits & evolution chains, fashions, skills, specialities, medals, Gulu balls, and colorful palettes.
- `icons/` — Official static WebP/PNG icon assets for on-demand remote fallback when new eggs or fruits are added without reinstalling the APK.

## CDN Endpoints

- Primary (jsDelivr): `https://cdn.jsdelivr.net/gh/ViolenZhou/FoxMaster-Data@main/manifest.json`
- Mirror (Fastly jsDelivr): `https://fastly.jsdelivr.net/gh/ViolenZhou/FoxMaster-Data@main/manifest.json`
- Direct (GitHub Raw): `https://raw.githubusercontent.com/ViolenZhou/FoxMaster-Data/main/manifest.json`
