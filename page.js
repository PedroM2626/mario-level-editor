'use strict';
// The launcher's World editor page, made to stand on its own: its markup, style and script are taken from the
// launcher's source as it is, with the few changes Galaxy needs made to the script as it is served.
const fs = require('fs'), path = require('path');

// [what the launcher has, what the editor runs]. Each must be there exactly once, so a launcher update that
// changes one of these lines stops with its name instead of misbehaving.
const CHANGES = [
  // an object keeps its changed properties when it is moved
  ['else project.edits[id] = { transform };', 'else project.edits[id] = { ...project.edits[id], transform };'],
  // copies keep them too
  ['model: object.model, note: object.note, name: object.name, transform: cloneTransform(object.transform) } };', 'model: object.model, note: object.note, name: object.name, ...window.smsGalaxy.carried(object, project), transform: cloneTransform(object.transform) } };'],
  ['model: object.model, note: object.note, transform: t };', 'model: object.model, note: object.note, ...window.smsGalaxy.carried(object, project), transform: t };'],
  // Galaxy's projects have table and physics changes
  ["retextures: {}, wires: [], sun: '' };", "retextures: {}, wires: [], sun: '', ...(/^galaxy/.test(levels.game) ? { game: levels.game, tables: {}, physics: {} } : window.smsGalaxy.plain ? { game: levels.game } : {}) };"],
  ["project.wires = []; project.sun = '';", "project.wires = []; project.sun = ''; delete project.challenge; delete project.sky; delete project.lives; delete project.retry; delete project.skipIntro; delete project.tempo; if (/^galaxy/.test(levels.game)) { project.tables = {}; project.physics = {}; } else { delete project.tables; delete project.physics; } delete project.physics2; delete project.ownModels;"],
  // what the Show menu and the star filter leave out
  ['if (hiddenIds().has(object.id)) return false;', 'if (hiddenIds().has(object.id) || window.smsGalaxy.hides(object)) return false;'],
  ['const every = objects().filter(object => object.transform), all', 'const every = objects().filter(object => object.transform && !window.smsGalaxy.hides(object)), all'],
  // things stand on the surface they are put on, whichever way it faces
  ['rotation: [0, ghostYaw, 0], scale: [...(item.scale || [1, 1, 1])] } };', "rotation: /^galaxy/.test(levels.game) ? window.smsGalaxy.standing(hit.normal, ghostYaw) : [0, ghostYaw, 0], scale: [...(item.scale || [1, 1, 1])] } };"],
  ['ghost.rotation.set(0, ghostYaw * DEG, 0); ghost.scale', "ghost.rotation.set(...(/^galaxy/.test(levels.game) ? window.smsGalaxy.standing(hit.normal, ghostYaw) : [0, ghostYaw, 0]).map(v => v * DEG), 'ZYX'); ghost.scale"],
  // planets, ground and sky are moved by their arrows only, not by dragging them
  ['    if (picked) {\n      const object = objectById(picked.id);', '    if (picked && !objectById(picked.id)?.fixed) {\n      const object = objectById(picked.id);'],
  // Sunshine's own: plain levels, stages with only their ground, the fly-in points
  ['  select.append(fresh);', "  if (!window.smsGalaxy.plain) select.append(fresh);"],
  ['for (const scene of world.scenes) group.append(new Option(levels.scenes[scene].label, scene), new Option(', "for (const scene of world.scenes) if (window.smsGalaxy.plain) group.append(new Option(levels.scenes[scene].label, scene)); else group.append(new Option(levels.scenes[scene].label, scene), new Option("],
  ['catalogBase = withFlyInPoints(withStagePieces(await window.sms.worldCatalog()));', "catalogBase = window.smsGalaxy.plain ? await window.sms.worldCatalog() : withFlyInPoints(withStagePieces(await window.sms.worldCatalog()));"],
  // undo changes the level, not its name: after Save as copy it would give the copy the name of the first
  ["  const file = project.file;\n  to.push(JSON.stringify(project));", "  const { file, name } = project;\n  to.push(JSON.stringify(project));"],
  ["  project.file = file;  // undo changes the level, not where it's saved", "  project.file = file; project.name = name;  // undo changes the level, not where it's saved"],
  ['function renderInspector() {', 'function renderInspector() {\n  window.smsGalaxy.inspect();'],
  // O(1) live marker transform update + draggable live Mario in 3D view
  ['function objectById(id) { return objects().find(object => object.id === id) || null; }',
    "function objectById(id) { if (id === '__live_mario__' && liveMarioObj) return liveMarioObj; return objects().find(object => object.id === id) || null; }"],
  ['function setTransform(id, transform) {\n  const object = objectById(id);',
    "function setTransform(id, transform) {\n  if (id === '__live_mario__' && liveMarioObj) { liveMarioObj.transform = cloneTransform(transform); liveDragUntil = Date.now() + 250; view?.moveNode('__live_mario__', transform.position, transform.rotation); window.smsGalaxy.liveDrag?.(transform.position); return; }\n  const object = objectById(id); if (object) window.smsGalaxy.liveMoveObject?.(object, transform);"],
  ['scene.add(wireGroup);',
    "scene.add(wireGroup);\n  const gxLineGroup = new THREE.Group(); scene.add(gxLineGroup);\n  function setLines(groups) { while (gxLineGroup.children.length) { const ch = gxLineGroup.children.pop(); ch.geometry?.dispose(); ch.material?.dispose(); } for (const g of groups || []) { if (!g.points || g.points.length < 2) continue; const geo = new THREE.BufferGeometry().setFromPoints(g.points.map(p => new THREE.Vector3(p[0], p[1], p[2]))); const mat = new THREE.LineBasicMaterial({ color: g.color ?? 0x38bdf8, transparent: true, opacity: g.opacity ?? 0.9, depthTest: g.depthTest !== false }); gxLineGroup.add(g.mode === 'segments' ? new THREE.LineSegments(geo, mat) : new THREE.Line(geo, mat)); } }"],
  ['getCamera: () => ({ position: camera.position.toArray(), yaw: look.yaw, pitch: look.pitch }),',
    "moveNode(id, pos, rot) { const e = nodes.get(id); if (!e) return false; e.root.position.set(pos[0], pos[1], pos[2]); if (rot) e.root.rotation.set(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG, 'ZYX'); return true; },\n    setLines,\n    getCamera: () => ({ position: camera.position.toArray(), yaw: look.yaw, pitch: look.pitch }),"],
];
const EXPORTS = `
// The level as it is now goes to a file of its own, and editing goes on in it; the one it came from stays as it was last saved.
$('world-save-copy').addEventListener('click', async event => {
  const button = event.currentTarget;
  if (!project || button.disabled) return;
  button.disabled = true;
  try {
    const whole = wholeProject(), taken = new Set((await window.sms.worldProjects()).map(p => p.name)), stem = whole.name.replace(/ copy( \\d+)?$/, '');
    let name; for (let n = 1; !name || taken.has(name) || name === whole.name; n++) { const end = n > 1 ? ' copy ' + n : ' copy'; name = stem.slice(0, 60 - end.length) + end; }
    const { file } = await window.sms.worldSave({ ...whole, name, file: undefined });
    if (parentLevel) { parentLevel.file = file; parentLevel.project.name = name; } else { project.file = file; project.name = name; $('world-name').value = name; }
    dirty = false;
    syncButtons();
    flash('Saved a copy: “' + name + '”. You are editing the copy now.');
  } catch (error) { flash(error.message || String(error), true); } finally { button.disabled = false; }
});
let liveMarioObj = null, liveDragUntil = 0;
window.smsEditor = {
  get level() { return level; }, get levels() { return levels; }, get project() { return project; }, get dirty() { return dirty; }, get selected() { return selected && level ? objectById(selected) : null; },
  get selection() { return selectedIds(); }, objects: () => objects(),
  choose(ids) { const all = ids.filter(id => objectById(id)); selected = all[0] || null; group = all.slice(1); syncHelp(); syncScene(); renderOutline(); renderInspector(); },
  place(id, transform) { setTransform(id, transform); },
  livePose(pose, follow) {
    if (!view || !level) return;
    if (!pose) { liveMarioObj = null; view.syncObjects(objects().filter(shownInEditor).map(withModMarker), selected, group); return; }
    if (Date.now() < liveDragUntil || (view.gesturing() && selected === '__live_mario__')) return;
    const rot = pose.rotation || [0, 0, 0];
    if (!liveMarioObj) {
      liveMarioObj = { id: '__live_mario__', type: 'Mario', variant: 'Live in game (drag to teleport)', name: '', label: 'Mario (Live)', category: 'markers', key: 'live',
        transform: { position: [...pose.position], rotation: [...rot], scale: [1, 1, 1] }, model: level.mario, fixed: false };
    } else {
      liveMarioObj.transform = { position: [...pose.position], rotation: [...rot], scale: [1, 1, 1] };
    }
    if (!view.moveNode('__live_mario__', pose.position, rot)) {
      const base = objects().filter(shownInEditor).map(withModMarker);
      base.push(liveMarioObj);
      view.syncObjects(base, selected, group);
    }
    if (follow && !view.gesturing()) {
      const cam = view.getCamera(), [x, y, z] = pose.position, dist = 1200, yaw = cam.yaw;
      view.setCamera({ position: [x + Math.sin(yaw) * dist, y + 550, z + Math.cos(yaw) * dist], yaw, pitch: -0.38 });
    }
  },
  change, flash, refresh() { syncScene(); renderOutline(); }, setLines(groups) { view?.setLines(groups || []); },
};
`;

function editorScript(source) {
  let out = source.replace(/\r\n/g, '\n');
  for (const [from, to] of CHANGES) {
    if (out.split(from).length !== 2) throw new Error(`The launcher's world-editor.js has changed: this line is not there exactly once: ${from.slice(0, 90)}`);
    out = out.replace(from, () => to);
  }
  return out + EXPORTS;
}

const GALAXY_TOOLS = `<button id="gx-settings" class="subtle" title="Stage skybox, starting lives, Game Over retry, FPS and volume settings">Stage &amp; Settings</button>
<button id="gx-live" class="subtle" title="Toggle Unity-style real-time sync with the running game (live Mario tracking, follow camera, teleport / live physics)"><span id="gx-live-dot" class="gx-live-dot"></span>Live</button>
<span id="gx-live-coords" class="gx-live-coords" hidden></span>
<label id="gx-live-follow-wrap" class="world-check" hidden title="Follow Mario with the 3D editor camera while playing"><input id="gx-live-follow" type="checkbox"><span>Follow</span></label>
<button id="gx-live-tp" class="subtle" hidden title="Teleport Mario in the running game to the selected object">TP Mario</button>
<button id="gx-prefabs" class="subtle" title="Save and reuse groups of objects across stages">Prefabs</button>
<button id="gx-validate" class="subtle" title="Check this stage for broken switches, missing rails, gravity, or ROM limits">Validate</button>
<button id="gx-orbit" class="subtle" title="Save this stage and import it directly into orbit-rl-lab (levels/edited/)">Send to Orbit</button>
<button id="gx-challenge" class="subtle" title="Modes for the whole stage, and a randomizer with a seed">Modes and randomizer</button>
<button id="gx-own-model" class="subtle gx-sm64" title="Import a .glb or .obj model with solid ground into this course">Add .glb/.obj</button>
<label class="world-level-picker gx-who"><span>Play as</span><select id="gx-character" aria-label="Who plays"><option>Mario</option><option>Luigi</option><option>Wario</option><option>Yoshi</option></select></label>
<label class="world-check gx-nebula" title="Play in game lets a program on this computer move the player (/api/eval, mle_eval.py)"><input id="gx-eval" type="checkbox"><span>Eval</span></label>
<div class="gx-tools">
  <label class="world-level-picker gx-only"><span>Star</span><select id="gx-star" aria-label="Show the layers of one star"></select></label>
  <button id="gx-show" class="subtle gx-galaxy" popovertarget="gx-show-menu">Show</button>
  <button id="gx-tables" class="subtle" title="Texts, music, doors and every other table of this stage and of the whole game">Tables</button>
  <button id="gx-physics" class="subtle" title="The player's own numbers (jumps, speeds, gravity), and how fast the game's things go">Physics and speeds</button>
  <div id="gx-show-menu" class="world-menu" popover></div>
</div>`;
const PROPERTIES = '<div id="gx-properties"></div>';
const DIALOG = `<dialog id="gx-dialog"><div class="gx-dialog-head"><h2 id="gx-dialog-title"></h2><input id="gx-dialog-search" class="world-search" type="search" spellcheck="false"><button id="gx-dialog-close" class="subtle">Close</button></div>
<div class="gx-dialog-body"><div id="gx-dialog-list"></div><div id="gx-dialog-main"></div></div></dialog>`;

function page(launcher) {
  const html = fs.readFileSync(path.join(launcher, 'src/index.html'), 'utf8').replace(/\r\n/g, '\n');
  const from = html.indexOf('<section id="world-editor"'), to = html.indexOf('</section>', from);
  if (from < 0 || to < 0) throw new Error('The launcher\'s page has no World editor.');
  const put = (text, mark, added) => { if (text.split(mark).length !== 2) throw new Error(`The launcher's World editor page has changed: ${mark}`); return text.replace(mark, () => added); };
  let section = html.slice(from, to + 10);
  section = put(section, '<select id="world-level"', '<span class="gx-stage-combo"><input id="gx-level-search" class="gx-level-search" type="search" placeholder="Choose or search stage…" autocomplete="off" spellcheck="false" aria-label="Choose or search stage"></span><select id="world-level" hidden');
  section = put(section, '<span class="world-toolbar-spacer"></span>', `${GALAXY_TOOLS}<span class="world-toolbar-spacer"></span>`);
  section = put(section, '<button id="world-export" ', '<button id="world-save-copy" class="subtle" title="Save as a new level and go on in it. The level you opened stays as it was last saved.">Save as copy</button><button id="world-export" ');
  section = put(section, '<button id="world-revert"', '<div id="gx-stage-opts"></div><button id="world-revert"');
  section = put(section, '<div id="world-piece-fields"', `${PROPERTIES}<div id="world-piece-fields"`);
  section = put(section, '<div id="world-export-menu" class="world-menu world-export-menu" popover>', `<div id="world-export-menu" class="world-menu world-export-menu" popover>
    <button class="world-menu-item gx-nebula" data-world-export="mod"><strong>Nebula mod (folder)</strong><small>Table patches Nebula loads over your own game. Nothing of the game is in it.</small></button>
    <button class="world-menu-item gx-dolphin" data-world-export="riivolution"><strong>Riivolution patch (folder)</strong><small>The changed files, for Dolphin or a Wii with your own disc. It holds files of the game: keep it to yourself.</small></button>
    <button class="world-menu-item gx-rom" data-world-export="rom"><strong>Whole ROM</strong><small>Your own cartridge with the level in it, for any emulator. It holds the whole game: keep it to yourself.</small></button>
    <button id="gx-export-pack" type="button" class="world-menu-item"><strong>Export pack (multi-stage)</strong><small>Merge multiple saved stages of this game into one mod, Lua pack, ROM, or archive folder.</small></button>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mario level editor</title>
<link rel="stylesheet" href="/src/style.css"><link rel="stylesheet" href="/public/editor.css"></head><body>
<header class="gx-header"><strong>Mario level editor</strong><div class="gx-games" role="group" aria-label="Game"><button data-game="galaxy">Super Mario Galaxy</button><button data-game="galaxy2">Super Mario Galaxy 2</button><button data-game="sunshine">Super Mario Sunshine</button><button data-game="sm64">Super Mario 64</button><button data-game="sm64ds">Super Mario 64 DS</button></div><span id="gx-notice"></span></header>
<main>${section.replace(' hidden>', '>')}</main>${DIALOG}
<script src="/public/wire.js"></script><script src="/public/shim.js"></script><script src="/src/world-build.js"></script><script src="/public/galaxy-panel.js"></script><script src="/public/challenge-panel.js"></script><script type="module" src="/src/world-editor.js"></script></body></html>`;
}
module.exports = { page, editorScript };
