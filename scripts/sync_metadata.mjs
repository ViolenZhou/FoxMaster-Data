#!/usr/bin/env node
/**
 * FoxMaster Metadata & Asset Synchronization Tool
 *
 * Syncs static game dictionaries and egg artwork from upstream `zxsos/rocom-go`
 * (or a local user-unpacked rocom-go directory via `--rocom-dir`) into FoxMaster's
 * bundled resources, and optionally exports a ready-to-publish static data bundle
 * (including `manifest.json` with SHA-256 checksums) for `ViolenZhou/FoxMaster-Data`.
 *
 * Also supports `--in-place <FoxMaster-Data-dir>` for running directly inside
 * the `FoxMaster-Data` GitHub Actions auto-sync workflow.
 *
 * Usage:
 *   node tools/sync_metadata.mjs                                        # sync FoxMaster repo from upstream rocom-go
 *   node tools/sync_metadata.mjs --rocom-dir <dir> --export-data-dir <out>
 *   node tools/sync_metadata.mjs --skip-fetch --export-data-dir <out>   # export current FoxMaster JSONs + icons
 *   node tools/sync_metadata.mjs --in-place <FoxMaster-Data-dir>        # update a FoxMaster-Data checkout directly
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const EGG_GROUP_MAP = {
  2: '巨灵组',
  3: '两栖组',
  4: '昆虫组',
  5: '天空组',
  6: '动物组',
  7: '妖精组',
  8: '植物组',
  9: '拟人组',
  10: '软体组',
  11: '岩石组',
  12: '魔力组',
  13: '海洋组',
  14: '巨龙组',
  15: '机械组',
};

const DIRTY_SPECIALITY_RE = /测试|叠层|复合特长|旧巧手|亲和变抵触|抵触变亲和|摸头值和亲密经验|热心教叠加/;

function parseArgs(argv) {
  const opts = {
    skipFetch: false,
    exportDataDir: '',
    inPlaceDir: '',
    version: '',
    rocomDir: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip-fetch') opts.skipFetch = true;
    else if (arg === '--export-data-dir' && argv[i + 1]) opts.exportDataDir = path.resolve(argv[++i]);
    else if (arg === '--in-place' && argv[i + 1]) opts.inPlaceDir = path.resolve(argv[++i]);
    else if (arg === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (arg === '--rocom-dir' && argv[i + 1]) opts.rocomDir = path.resolve(argv[++i]);
  }
  return opts;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function mapEggGroups(egIds) {
  if (!Array.isArray(egIds)) return [];
  const out = [];
  for (const id of egIds) {
    const name = EGG_GROUP_MAP[Number(id)];
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

function ensureRocomData(rocomDir, workRoot) {
  if (rocomDir && fs.existsSync(path.join(rocomDir, 'internal/gamedata/data/names.json'))) {
    return { dir: rocomDir, temp: false };
  }
  const tmpDir = path.join(workRoot, '.tmp_rocom_sync');
  if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('[sync] Cloning sparse upstream zxsos/rocom-go internal/gamedata/data ...');
  execFileSync('git', [
    'clone', '--depth', '1', '--filter=blob:none', '--sparse',
    'https://github.com/zxsos/rocom-go.git', tmpDir,
  ], { stdio: 'inherit' });
  execFileSync('git', ['-C', tmpDir, 'sparse-checkout', 'set', 'internal/gamedata/data'], { stdio: 'inherit' });
  return { dir: tmpDir, temp: true };
}

function syncFromRocomGo(rocomRoot, paths, dataVersion) {
  const dataDir = path.join(rocomRoot, 'internal/gamedata/data');
  const names = JSON.parse(fs.readFileSync(path.join(dataDir, 'names.json'), 'utf8'));
  const skills = fs.existsSync(path.join(dataDir, 'skills.json'))
    ? JSON.parse(fs.readFileSync(path.join(dataDir, 'skills.json'), 'utf8'))
    : {};

  const speciesBundle = JSON.parse(fs.readFileSync(paths.speciesPath, 'utf8'));
  const invBundle = JSON.parse(fs.readFileSync(paths.invMetaPath, 'utf8'));

  // 1. Copy new egg artwork WebPs from rocom-go/internal/gamedata/data/img/egg/
  const upstreamEggsDir = path.join(dataDir, 'img/egg');
  const dstEggsDir = path.join(paths.iconsDir, 'eggs');
  fs.mkdirSync(dstEggsDir, { recursive: true });
  let copiedEggs = 0;
  if (fs.existsSync(upstreamEggsDir)) {
    for (const file of fs.readdirSync(upstreamEggsDir)) {
      if (!file.endsWith('.webp')) continue;
      if (file.startsWith('img_Icon')) continue; // corner badges live in icons/egg_badges/
      const dst = path.join(dstEggsDir, file);
      if (!fs.existsSync(dst)) {
        fs.copyFileSync(path.join(upstreamEggsDir, file), dst);
        copiedEggs++;
      }
    }
  }
  const existingEggFiles = new Set(fs.readdirSync(dstEggsDir));

  // 2. Sync ALL canonical petbase species (bounds, eggGroups, non-wild/hatch-only pets, evolution families)
  const existingByCfg = new Map();
  const entriesByBase = new Map();
  for (const s of speciesBundle.species) {
    if (s.cfgId > 0) existingByCfg.set(s.cfgId, s);
    if (s.baseConfId > 0) {
      if (!entriesByBase.has(s.baseConfId)) entriesByBase.set(s.baseConfId, []);
      entriesByBase.get(s.baseConfId).push(s);
    }
  }

  let addedBase = 0;
  let upgradedBounds = 0;
  let upgradedEggGroups = 0;
  const chainGroups = new Map(); // root pb.e -> Set<baseConfId>

  for (const [bidStr, pb] of Object.entries(names.petbase || {})) {
    const baseConfId = Number(bidStr);
    const n = String(pb?.n || '').trim();
    if (!(baseConfId >= 3000 && baseConfId < 9000) || !n) continue;
    if (n.includes('测试') || n.includes('木桩') || n.includes('变形') || n.startsWith('首领-')) continue;

    const hl = Number(pb.hl || 0);
    const hh = Number(pb.hh || 0);
    const wl = Number(pb.wl || 0);
    const wh = Number(pb.wh || 0);
    const egs = mapEggGroups(pb.eg);
    const chainRoot = Number(pb.e || 0);
    if (chainRoot >= 3000 && chainRoot < 9000) {
      if (!chainGroups.has(chainRoot)) chainGroups.set(chainRoot, new Set());
      chainGroups.get(chainRoot).add(baseConfId);
    }

    const existingList = entriesByBase.get(baseConfId);
    if (!existingList || existingList.length === 0) {
      const entry = {
        cfgId: 0,
        playerCfgId: 0,
        baseConfId,
        name: n,
        heightMinCm: hl,
        heightMaxCm: hh,
        weightMinG: wl,
        weightMaxG: wh,
        eggGroups: egs,
      };
      speciesBundle.species.push(entry);
      entriesByBase.set(baseConfId, [entry]);
      addedBase++;
    } else {
      for (const cur of existingList) {
        if (!(cur.heightMaxCm > cur.heightMinCm) && hh > hl) {
          cur.heightMinCm = hl;
          cur.heightMaxCm = hh;
          upgradedBounds++;
        }
        if (!(cur.weightMaxG > cur.weightMinG) && wh > wl) {
          cur.weightMinG = wl;
          cur.weightMaxG = wh;
        }
        if ((!cur.eggGroups || cur.eggGroups.length === 0) && egs.length > 0) {
          cur.eggGroups = egs;
          upgradedEggGroups++;
        }
      }
    }
  }

  // Merge new evolution families discovered from petbase.e
  const existingFamIndex = new Map();
  (speciesBundle.evolutionFamilies || []).forEach((fam, idx) => {
    for (const id of fam) existingFamIndex.set(id, idx);
  });
  let addedFamilies = 0;
  for (const membersSet of chainGroups.values()) {
    const members = [...membersSet].sort((a, b) => a - b);
    if (members.length < 2) continue;
    const hitIdx = members.map(id => existingFamIndex.get(id)).find(i => i !== undefined);
    if (hitIdx !== undefined) {
      const fam = speciesBundle.evolutionFamilies[hitIdx];
      for (const id of members) {
        if (!fam.includes(id)) {
          fam.push(id);
          existingFamIndex.set(id, hitIdx);
        }
      }
    } else {
      const idx = speciesBundle.evolutionFamilies.length;
      speciesBundle.evolutionFamilies.push(members);
      members.forEach(id => existingFamIndex.set(id, idx));
      addedFamilies++;
    }
  }

  // 3. Merge wild species (10000..19999) + scenes + bossNpcIds
  let addedWild = 0;
  for (const [npcIdStr, baseId] of Object.entries(names.npc_pets || {})) {
    const cfgId = Number(npcIdStr);
    const baseConfId = Number(baseId);
    if (!(cfgId >= 10000 && cfgId <= 19999) || existingByCfg.has(cfgId)) continue;
    const pb = names.petbase?.[String(baseConfId)];
    const ref = entriesByBase.get(baseConfId)?.[0];
    const name = pb?.n || ref?.name;
    if (!name) continue;
    const pbEg = mapEggGroups(pb?.eg);
    const entry = {
      cfgId,
      playerCfgId: 0,
      baseConfId,
      name,
      heightMinCm: pb?.hl || ref?.heightMinCm || 0,
      heightMaxCm: pb?.hh || ref?.heightMaxCm || 0,
      weightMinG: pb?.wl || ref?.weightMinG || 0,
      weightMaxG: pb?.wh || ref?.weightMaxG || 0,
      eggGroups: pbEg.length ? pbEg : (ref?.eggGroups || []),
    };
    speciesBundle.species.push(entry);
    existingByCfg.set(cfgId, entry);
    if (!entriesByBase.has(baseConfId)) entriesByBase.set(baseConfId, []);
    entriesByBase.get(baseConfId).push(entry);
    addedWild++;
  }

  if (Array.isArray(names.npc_bosses) && names.npc_bosses.length > 0) {
    const bossSet = new Set([...(speciesBundle.bossNpcIds || []), ...names.npc_bosses.map(Number)]);
    speciesBundle.bossNpcIds = [...bossSet].sort((a, b) => a - b);
  }
  for (const [idStr, sceneName] of Object.entries(names.scenes || {})) {
    if (!speciesBundle.scenes[idStr] && sceneName) {
      speciesBundle.scenes[idStr] = {
        id: Number(idStr),
        name: String(sceneName),
        originX: 0,
        originY: 0,
        side: 0,
        isWorld: false,
      };
    }
  }
  speciesBundle.dataVersion = dataVersion;
  speciesBundle.updatedAt = new Date().toISOString();

  // 4. Merge skills, medals, clean specialities, eggStaticConfigs, eggItems
  let addedSkills = 0;
  for (const [sid, sVal] of Object.entries(skills)) {
    const sName = typeof sVal === 'string' ? sVal : sVal?.n || sVal?.name || '';
    if (sName && !invBundle.skills[sid]) {
      invBundle.skills[sid] = sName;
      addedSkills++;
    }
  }
  for (const [mid, mName] of Object.entries(names.medal || {})) {
    if (mName) invBundle.medals[mid] = String(mName);
  }
  for (const [spId, spName] of Object.entries(names.speciality || {})) {
    const clean = String(spName || '').trim();
    if (clean && !DIRTY_SPECIALITY_RE.test(clean)) {
      invBundle.specialities[spId] = clean;
    }
  }
  let addedEggConf = 0;
  for (const [ecId, ec] of Object.entries(names.egg_conf || {})) {
    if (!invBundle.eggStaticConfigs[ecId]) {
      const petId = Number(ecId) >= 10000000 ? Math.floor(Number(ecId) / 10000) : Math.floor(Number(ecId) / 1000);
      invBundle.eggStaticConfigs[ecId] = {
        name: ec.n || '',
        petId,
        preciousEggType: ec.p || 0,
        hatchSeconds: ec.t || 0,
        heightLowCm: ec.hl || 0,
        heightHighCm: ec.hh || 0,
        weightLowG: ec.wl || 0,
        weightHighG: ec.wh || 0,
      };
      addedEggConf++;
    }
  }
  let addedEggItems = 0;
  for (const [eiId, ei] of Object.entries(names.egg_items || {})) {
    const imgFile = ei.img ? (ei.img.endsWith('.webp') ? ei.img : `${ei.img}.webp`) : '';
    const validIcon = imgFile && existingEggFiles.has(imgFile) ? imgFile : (invBundle.eggItems[eiId]?.icon || '');
    if (!invBundle.eggItems[eiId]) addedEggItems++;
    invBundle.eggItems[eiId] = {
      name: ei.n || invBundle.eggItems[eiId]?.name || '',
      confId: ei.c || 0,
      icon: validIcon,
      quality: ei.q || 0,
      sortId: ei.s || 0,
    };
  }

  // 5. Re-expand fruit petNames across evolutionFamilies & backfill fruit baseConfId
  const nameToBase = new Map();
  const baseToName = new Map();
  for (const s of speciesBundle.species) {
    if (s.baseConfId > 0 && s.name) {
      const clean = s.name.replace(/（首领形态）$/, '');
      if (!nameToBase.has(s.name)) nameToBase.set(s.name, s.baseConfId);
      if (!nameToBase.has(clean)) nameToBase.set(clean, s.baseConfId);
      if (!baseToName.has(s.baseConfId)) baseToName.set(s.baseConfId, clean);
    }
  }
  const famByBase = new Map();
  for (const fam of speciesBundle.evolutionFamilies || []) {
    for (const id of fam) famByBase.set(id, fam);
  }
  for (const fruit of Object.values(invBundle.fruits || {})) {
    if (!fruit.baseConfId) {
      for (const pn of fruit.petNames || []) {
        const hit = nameToBase.get(pn);
        if (hit) { fruit.baseConfId = hit; break; }
      }
    }
    if (fruit.baseConfId && famByBase.has(fruit.baseConfId)) {
      const expanded = new Set(fruit.petNames || []);
      for (const id of famByBase.get(fruit.baseConfId)) {
        const n = baseToName.get(id);
        if (n) expanded.add(n);
      }
      fruit.petNames = [...expanded];
    }
  }

  fs.writeFileSync(paths.speciesPath, JSON.stringify(speciesBundle));
  fs.writeFileSync(paths.invMetaPath, JSON.stringify(invBundle));

  const changed = addedBase + addedWild + upgradedBounds + upgradedEggGroups + addedFamilies + addedSkills + addedEggConf + addedEggItems + copiedEggs;
  console.log(`[sync] Summary: +${addedBase} base, +${addedWild} wild, +${upgradedBounds} bounds, +${upgradedEggGroups} eggGroups, +${addedFamilies} families, +${addedSkills} skills, +${addedEggConf} eggConfs, +${addedEggItems} eggItems, +${copiedEggs} eggIcons.`);
  return changed > 0;
}

function writeManifest(dataDir, explicitVersion) {
  const speciesDst = path.join(dataDir, 'species_catalog.json');
  const invDst = path.join(dataDir, 'inventory_metadata.json');
  const species = JSON.parse(fs.readFileSync(speciesDst, 'utf8'));
  const inv = JSON.parse(fs.readFileSync(invDst, 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  const version = explicitVersion || species.dataVersion || `fox-${today}`;

  const manifest = {
    schemaVersion: 1,
    version,
    updatedAt: new Date().toISOString(),
    speciesUrl: 'species_catalog.json',
    speciesSha256: sha256File(speciesDst),
    speciesBytes: fs.statSync(speciesDst).size,
    inventoryUrl: 'inventory_metadata.json',
    inventorySha256: sha256File(invDst),
    inventoryBytes: fs.statSync(invDst).size,
    assetBaseUrl: 'icons',
    counts: {
      species: (species.species || []).length,
      evolutionFamilies: (species.evolutionFamilies || []).length,
      scenes: Object.keys(species.scenes || {}).length,
      eggStaticConfigs: Object.keys(inv.eggStaticConfigs || {}).length,
      eggItems: Object.keys(inv.eggItems || {}).length,
      fruits: Object.keys(inv.fruits || {}).length,
      fashions: Object.keys(inv.fashions || {}).length,
      skills: Object.keys(inv.skills || {}).length,
    },
  };
  fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`[manifest] Wrote manifest.json v${version} -> ${dataDir}`);
  console.log(JSON.stringify(manifest, null, 2));
}

function exportStaticDataDir(paths, outDir, explicitVersion) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.copyFileSync(paths.speciesPath, path.join(outDir, 'species_catalog.json'));
  fs.copyFileSync(paths.invMetaPath, path.join(outDir, 'inventory_metadata.json'));
  copyDirRecursive(paths.iconsDir, path.join(outDir, 'icons'));
  writeManifest(outDir, explicitVersion);
}

const opts = parseArgs(process.argv);
const defaultVersion = opts.version || `fox-${new Date().toISOString().slice(0, 10)}`;

if (opts.inPlaceDir) {
  const paths = {
    speciesPath: path.join(opts.inPlaceDir, 'species_catalog.json'),
    invMetaPath: path.join(opts.inPlaceDir, 'inventory_metadata.json'),
    iconsDir: path.join(opts.inPlaceDir, 'icons'),
  };
  let changed = true;
  if (!opts.skipFetch) {
    const rocom = ensureRocomData(opts.rocomDir, opts.inPlaceDir);
    try {
      changed = syncFromRocomGo(rocom.dir, paths, defaultVersion);
    } finally {
      if (rocom.temp) fs.rmSync(rocom.dir, { recursive: true, force: true });
    }
  }
  if (changed || opts.skipFetch) {
    writeManifest(opts.inPlaceDir, opts.version || (changed ? defaultVersion : undefined));
  } else {
    console.log('[sync] No upstream delta detected; keeping existing manifest.json untouched.');
  }
} else {
  const paths = {
    speciesPath: path.join(REPO_ROOT, 'core-metadata/src/main/resources/foxmaster/species_catalog.json'),
    invMetaPath: path.join(REPO_ROOT, 'core-metadata/src/main/resources/foxmaster/inventory_metadata.json'),
    iconsDir: path.join(REPO_ROOT, 'app/src/main/assets/icons'),
  };
  if (!opts.skipFetch) {
    const rocom = ensureRocomData(opts.rocomDir, REPO_ROOT);
    try {
      syncFromRocomGo(rocom.dir, paths, defaultVersion);
    } finally {
      if (rocom.temp) fs.rmSync(rocom.dir, { recursive: true, force: true });
    }
  }
  if (opts.exportDataDir) {
    exportStaticDataDir(paths, opts.exportDataDir, opts.version);
  }
}
