'use strict';
// Prefabs / obstacle templates: save groups of placed objects relative to their centroid
// and place them into other stages of the same game as project.added entries.
const fs = require('fs'), path = require('path');

const slug = name => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'prefab';
const safeDir = (rootDir, game) => {
  if (!/^(galaxy|galaxy2|sunshine|sm64|sm64ds)$/.test(String(game || ''))) throw new Error(`Unknown game: ${game}.`);
  return path.join(rootDir, game);
};
const safeFile = (rootDir, game, file) => {
  const dir = path.resolve(safeDir(rootDir, game));
  const at = path.resolve(String(file || ''));
  if (path.dirname(at) !== dir || !at.endsWith('.json')) throw new Error('That prefab is not in the editor\'s folder.');
  return at;
};
const freeFile = (dir, base) => {
  for (let n = 1; ; n++) {
    const at = path.join(dir, `${base}${n > 1 ? `-${n}` : ''}.json`);
    if (!fs.existsSync(at)) return at;
  }
};
const round3 = v => Math.round((Number(v) || 0) * 1000) / 1000;

function savePrefab(rootDir, game, name, items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Select at least one object to save as a prefab.');
  const cleanName = String(name || '').trim().slice(0, 60) || 'Prefab';
  const dir = safeDir(rootDir, game);
  const posList = items.map(it => {
    const p = it?.transform?.position || it?.position || [0, 0, 0];
    return [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0];
  });
  const centroid = [0, 1, 2].map(k => posList.reduce((sum, p) => sum + p[k], 0) / posList.length);
  const entries = items.map((it, i) => {
    const t = it.transform || { position: posList[i], rotation: [0, 0, 0], scale: [1, 1, 1] };
    const entry = {
      offset: [0, 1, 2].map(k => round3(posList[i][k] - centroid[k])),
      rotation: [0, 1, 2].map(k => round3(t.rotation?.[k] ?? 0)),
      scale: [0, 1, 2].map(k => round3(t.scale?.[k] ?? 1)),
      type: String(it.type || ''),
      label: String(it.label || it.type || 'Object'),
      category: String(it.category || 'interactive'),
      key: String(it.key || it.type || ''),
      model: it.model || null,
      note: String(it.note || ''),
      source: it.source ? { ...it.source } : (it.id ? { id: it.id, fresh: true } : null),
    };
    if (it.values && Object.keys(it.values).length) entry.values = { ...it.values };
    if (it.layer) entry.layer = it.layer;
    if (it.table) entry.table = it.table;
    return entry;
  }).filter(e => e.source && e.source.id);

  if (!entries.length) throw new Error('None of the selected objects can be saved into a prefab.');
  const prefab = {
    format: 'mle-prefab',
    version: 1,
    game,
    name: cleanName,
    createdAt: new Date().toISOString(),
    count: entries.length,
    items: entries,
  };
  fs.mkdirSync(dir, { recursive: true });
  const file = freeFile(dir, slug(cleanName));
  fs.writeFileSync(file, JSON.stringify(prefab, null, 2));
  return { file, ...prefab };
}

function listPrefabs(rootDir, game) {
  const dir = safeDir(rootDir, game);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f => {
    const file = path.join(dir, f);
    try {
      const p = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (p.format !== 'mle-prefab') return [];
      return [{ file, game: p.game, name: p.name, count: p.items?.length || 0, createdAt: p.createdAt, items: p.items || [] }];
    } catch (_) { return []; }
  }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

function deletePrefab(rootDir, game, file) {
  fs.rmSync(safeFile(rootDir, game, file), { force: true });
  return { ok: true };
}

function instantiatePrefab(prefab, anchorPos = [0, 0, 0], { zone = null } = {}) {
  const items = prefab?.items;
  if (!Array.isArray(items) || !items.length) throw new Error('Prefab has no items.');
  const anchor = [Number(anchorPos?.[0]) || 0, Number(anchorPos?.[1]) || 0, Number(anchorPos?.[2]) || 0];
  const stamp = Date.now().toString(36);
  return items.map((it, i) => {
    const uid = `prefab-${stamp}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    const out = {
      uid,
      key: it.key || it.type,
      source: { ...it.source, fresh: true },
      type: it.type,
      variant: `Prefab: ${prefab.name || 'unnamed'}`,
      label: it.label || it.type,
      category: it.category || 'interactive',
      model: it.model || null,
      note: it.note || '',
      transform: {
        position: [0, 1, 2].map(k => round3(anchor[k] + (Number(it.offset?.[k]) || 0))),
        rotation: [0, 1, 2].map(k => round3(it.rotation?.[k] ?? 0)),
        scale: [0, 1, 2].map(k => round3(it.scale?.[k] ?? 1)),
      },
    };
    if (it.values && Object.keys(it.values).length) out.values = { ...it.values };
    if (it.layer) out.layer = it.layer;
    if (it.table) out.table = it.table;
    if (zone) out.zone = zone;
    return out;
  });
}

module.exports = { savePrefab, listPrefabs, deletePrefab, instantiatePrefab };
