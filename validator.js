'use strict';
// Pre-Play validator: automatic diagnostics across Galaxy, SM64, SM64 DS, and Sunshine.
// Returns { ok, errors, warnings, info } where each entry is { severity, code, objectId?, message }.

const SWITCH_WRITERS = ['SW_DEAD', 'SW_A', 'SW_B'];
const SWITCH_READERS = ['SW_APPEAR', 'SW_AWAKE', 'SW_PARAM'];

function makeReport(items) {
  const errors = items.filter(i => i.severity === 'error');
  const warnings = items.filter(i => i.severity === 'warning');
  const info = items.filter(i => i.severity === 'info');
  return { ok: errors.length === 0, errors, warnings, info };
}

function validateGalaxy(lib, project) {
  const items = [];
  const base = project.base;
  const loaded = lib.load(base);
  const edits = project.edits || {};
  const added = project.added || [];
  const newRails = Array.isArray(project.newRails) ? project.newRails : [];

  // Map rail IDs available per zone (existing + newRails).
  const railsByZone = new Map();
  for (const z of loaded.zones || [{ name: base }]) {
    const ids = new Set();
    try {
      const rails = lib.rails(z.name);
      for (const id of rails.keys()) ids.add(id);
    } catch (_) {}
    railsByZone.set(z.name, ids);
  }
  for (const nr of newRails) {
    const zName = nr.zone || base;
    if (!railsByZone.has(zName)) railsByZone.set(zName, new Set());
    if (Number.isInteger(nr.l_id) && nr.l_id >= 0) railsByZone.get(zName).add(nr.l_id);
  }

  // Gather active objects with effective switch values & rail IDs per zone.
  const writersByZone = new Map();
  const readersByZone = new Map();
  const gravVols = [];
  const activeObjs = [];

  for (const o of loaded.objects || []) {
    if (edits[o.id]?.removed) continue;
    const zName = o.zoneName || base;
    const t = edits[o.id]?.transform || o.transform;
    const row = o.row || (() => { try { return lib.row(o.id)?.row || {}; } catch (_) { return {}; } })();
    const vals = { ...row, ...(edits[o.id]?.values || {}) };

    activeObjs.push({ id: o.id, label: o.label || o.type, table: o.table, zoneName: zName, transform: t, vals, name: row.name || o.name || '', model: o.model });

    if (o.table === 'planetobjinfo' && (String(o.model || '').startsWith('vol|gravity') || /gravity/i.test(o.name || o.type || ''))) {
      gravVols.push({ id: o.id, pos: t.position, scale: t.scale, label: o.label || o.type });
    }

    if (o.table && o.table !== 'rail') {
      for (const col of SWITCH_WRITERS) {
        const v = vals[col];
        if (typeof v === 'number' && v >= 0) {
          if (!writersByZone.has(zName)) writersByZone.set(zName, new Set());
          writersByZone.get(zName).add(v);
        }
      }
      for (const col of SWITCH_READERS) {
        const v = vals[col];
        if (typeof v === 'number' && v >= 0) {
          if (!readersByZone.has(zName)) readersByZone.set(zName, []);
          readersByZone.get(zName).push({ id: o.id, label: o.label || o.type, col, val: v });
        }
      }
    }
  }

  for (const add of added) {
    const zName = add.zone || base;
    let srcRow = {};
    try { srcRow = lib.row(add.source.id)?.row || {}; } catch (_) {}
    const vals = { ...srcRow, ...(add.values || {}) };
    activeObjs.push({ id: add.uid, label: add.label || add.type, table: add.table || 'objinfo', zoneName: zName, transform: add.transform, vals, name: srcRow.name || add.name || '', model: add.model });
    for (const col of SWITCH_WRITERS) {
      const v = vals[col];
      if (typeof v === 'number' && v >= 0) {
        if (!writersByZone.has(zName)) writersByZone.set(zName, new Set());
        writersByZone.get(zName).add(v);
      }
    }
    for (const col of SWITCH_READERS) {
      const v = vals[col];
      if (typeof v === 'number' && v >= 0) {
        if (!readersByZone.has(zName)) readersByZone.set(zName, []);
        readersByZone.get(zName).push({ id: add.uid, label: add.label || add.type, col, val: v });
      }
    }
  }

  // 1. Orphan switch readers
  for (const [zName, list] of readersByZone) {
    const writers = writersByZone.get(zName) || new Set();
    for (const r of list) {
      if (!writers.has(r.val)) {
        items.push({ severity: 'warning', code: 'orphan-switch', objectId: r.id, message: `${r.label} reads ${r.col}=${r.val} in ${zName}, but no object in that zone activates switch ${r.val}.` });
      }
    }
  }

  // 2. Missing rail references
  for (const o of activeObjs) {
    const rid = o.vals.CommonPath_ID;
    if (typeof rid === 'number' && rid >= 0 && o.table !== 'rail') {
      const zoneRails = railsByZone.get(o.zoneName);
      if (zoneRails && !zoneRails.has(rid)) {
        items.push({ severity: 'error', code: 'missing-rail', objectId: o.id, message: `${o.label} references CommonPath_ID=${rid}, which does not exist in ${o.zoneName}.` });
      }
    }
  }

  // 3. Objects far outside all gravity volumes (only when stage has explicit gravity volumes)
  if (gravVols.length > 0) {
    let outsideCount = 0;
    for (const o of activeObjs) {
      if (!/^(objinfo|mappartsinfo)$/.test(o.table || '')) continue;
      if (/sky|^VR|Camera|Area/i.test(o.name || '')) continue;
      const p = o.transform?.position;
      if (!p) continue;
      const insideAny = gravVols.some(g => {
        const dx = p[0] - g.pos[0], dy = p[1] - g.pos[1], dz = p[2] - g.pos[2];
        const maxR = Math.max(Math.abs(g.scale?.[0] || 1), Math.abs(g.scale?.[1] || 1), Math.abs(g.scale?.[2] || 1)) * 1200 + 2500;
        return Math.hypot(dx, dy, dz) <= maxR;
      });
      if (!insideAny) {
        outsideCount++;
        if (outsideCount <= 15) {
          items.push({ severity: 'info', code: 'outside-gravity', objectId: o.id, message: `${o.label} may be outside all ${gravVols.length} gravity volumes (check manually — planets have implicit gravity too).` });
        }
      }
    }
    if (outsideCount > 15) {
      items.push({ severity: 'info', code: 'outside-gravity-more', message: `…and ${outsideCount - 15} more objects far from explicit gravity volumes.` });
    }
  }

  // 4. Galaxy 2 unsupported objects
  if (typeof lib.support === 'function') {
    for (const o of activeObjs) {
      if (!o.table || o.table === 'rail' || !o.name) continue;
      const sup = lib.support(o.table, o.name);
      if (sup?.how === 'none') {
        items.push({ severity: 'warning', code: 'g2-unsupported', objectId: o.id, message: `${o.label} (${o.name}) only exists in Galaxy 2; Galaxy 1's engine leaves it out.` });
      }
    }
  }

  return makeReport(items);
}

function validateSm64(lib, project) {
  const items = [];
  const edits = project.edits || {};
  const added = project.added || [];
  let targetLevel = null;
  try { targetLevel = lib.scene(project.base)?.level; } catch (_) {}

  const checkPos = (id, label, pos) => {
    if (!pos) return;
    if (pos.some(v => !Number.isFinite(v) || Math.abs(v) > 32000)) {
      items.push({ severity: 'error', code: 's16-overflow', objectId: id, message: `${label} is at (${pos.map(Math.round).join(', ')}), outside SM64's signed 16-bit range (±32000).` });
    }
  };

  for (const [id, edit] of Object.entries(edits)) {
    if (edit.removed || !edit.transform) continue;
    checkPos(id, id, edit.transform.position);
  }
  for (const add of added) {
    checkPos(add.uid, add.label || add.type, add.transform?.position);
    if (targetLevel && add.source?.id && !String(add.source.id).startsWith('own|') && typeof lib.fits === 'function' && typeof lib.needs === 'function') {
      try {
        const src = lib.item(add.source.id);
        const srcLevel = lib.scene(src.scene).level;
        const ok = lib.fits(lib.needs(srcLevel, src.model, src.behaviour), targetLevel);
        if (!ok) {
          items.push({ severity: 'warning', code: 'unloaded-model-bank', objectId: add.uid, message: `${add.label || add.type} uses a model bank not loaded in ${project.base}. In sm64coopdx a global model or Checkerboard fallback is used; on ROM it may require baking.` });
        }
      } catch (_) {}
    }
  }
  return makeReport(items);
}

function validateSm64ds(lib, project) {
  const items = [];
  const edits = project.edits || {};
  const added = project.added || [];
  let stageNum = null, loaded = null;
  try {
    const st = lib.stage(project.base);
    stageNum = st.number;
    loaded = lib.load(project.base);
  } catch (_) {}

  for (const [id, edit] of Object.entries(edits)) {
    if (edit.removed || !edit.transform) continue;
    const p = edit.transform.position;
    if (p && p.some(v => !Number.isFinite(v) || Math.abs(v) > 32767)) {
      items.push({ severity: 'error', code: 's16-overflow', objectId: id, message: `${id} exceeds SM64 DS s16 coordinate limits (±32767).` });
    }
  }

  let netAdded = 0;
  for (const edit of Object.values(edits)) if (edit.removed) netAdded--;
  for (const add of added) {
    netAdded++;
    const p = add.transform?.position;
    if (p && p.some(v => !Number.isFinite(v) || Math.abs(v) > 32767)) {
      items.push({ severity: 'error', code: 's16-overflow', objectId: add.uid, message: `${add.label || add.type} exceeds SM64 DS s16 coordinate limits (±32767).` });
    }
    if (stageNum !== null && add.source?.id && typeof lib.item === 'function' && typeof lib.fits === 'function') {
      try {
        const src = lib.item(add.source.id);
        if (!lib.fits(src.actor, stageNum)) {
          items.push({ severity: 'warning', code: 'unloaded-overlay', objectId: add.uid, message: `${add.label || add.type}'s overlay code is not loaded in ${project.base}.` });
        }
      } catch (_) {}
    }
  }

  // Approximate stage overlay room check if available.
  if (netAdded > 0 && typeof lib.roomLeft === 'function') {
    try {
      const left = lib.roomLeft(project.base);
      if (left !== null && netAdded * 16 > left) {
        items.push({ severity: 'error', code: 'overlay-full', message: `${project.base} does not have enough free overlay space for ${netAdded} net new objects (${left} bytes left). Delete objects of the same list to make room.` });
      }
    } catch (_) {}
  } else if (loaded && added.length > 0 && (project.base === 'stage_15' || project.base === 'stage_36')) {
    items.push({ severity: 'warning', code: 'tight-stage', message: `${project.base} has little/no room for extra objects; remove existing objects of the same list before adding.` });
  }

  return makeReport(items);
}

function validateSunshine(_lib, project) {
  const items = [];
  const check = (id, label, t) => {
    if (!t) return;
    if (t.position?.some(v => !Number.isFinite(v) || Math.abs(v) > 100000)) {
      items.push({ severity: 'error', code: 'oob-pos', objectId: id, message: `${label} position is out of normal Sunshine bounds (±100000).` });
    }
    if (t.scale?.some(v => !Number.isFinite(v) || v <= 0)) {
      items.push({ severity: 'warning', code: 'bad-scale', objectId: id, message: `${label} has a non-positive scale (${t.scale.join(', ')}).` });
    }
  };
  for (const [id, edit] of Object.entries(project.edits || {})) {
    if (edit.removed || !edit.transform) continue;
    check(id, id, edit.transform);
  }
  for (const add of project.added || []) {
    check(add.uid, add.label || add.type, add.transform);
  }
  return makeReport(items);
}

function validateStage(game, lib, project) {
  if (!project || !project.base) return makeReport([{ severity: 'error', code: 'no-stage', message: 'No stage is open.' }]);
  if (game === 'galaxy') return validateGalaxy(lib, project);
  if (game === 'sm64') return validateSm64(lib, project);
  if (game === 'sm64ds') return validateSm64ds(lib, project);
  if (game === 'sunshine') return validateSunshine(lib, project);
  return makeReport([{ severity: 'error', code: 'unknown-game', message: `Unknown game: ${game}.` }]);
}

module.exports = { validateStage };
