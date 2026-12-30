'use strict';
// Modes for a whole stage, and the randomizer. Both are kept in the level (`challenge`), apart from what was edited by
// hand, and are worked out when the level is played, exported or shown: turning them off gives the level back as it was.
//
// A game says which numbers a stage has with knobs(project): { at, column, kind, value, original, whole, min, max,
// inverse, signed, name, what }. `at` is { edit: id }, { added: uid } or { physics: field, index, who }.
// Objects are taken from load(): their category, place and size are the same in every game.
const { matrix } = require('./formats');

const VERSION = 1;  // part of a code: a later editor that rolls differently must have another
// amount: how many times faster, bigger or longer. on: a switch.
const MODES = [
  { id: 'platforms', group: 'Platforms', label: 'Moving platforms: speed', kinds: ['platform'], start: 3 },
  { id: 'waits', group: 'Platforms', label: 'Moving platforms: stops on the way', kinds: ['wait'], start: 0.5 },
  { id: 'spins', group: 'Platforms', label: 'Turning things: speed', kinds: ['spin'], start: 3 },
  { id: 'platformSize', group: 'Platforms', label: 'Moving platforms: size', size: 'platform', start: 0.7 },
  { id: 'reverse', group: 'Platforms', label: 'Moving platforms go the other way', flips: ['direction'], on: true },
  { id: 'reverseSpins', group: 'Platforms', label: 'Turning things turn the other way', flips: ['spin'], on: true },
  { id: 'enemies', group: 'Enemies', label: 'Enemies: speed', kinds: ['enemy'], start: 2 },
  { id: 'shots', group: 'Enemies', label: 'Shots: speed and how often', kinds: ['shot'], start: 2 },
  { id: 'enemySize', group: 'Enemies', label: 'Enemies: size', size: 'enemy', start: 2 },
  { id: 'moreEnemies', group: 'Enemies', label: 'Every enemy comes with another', on: true },
  { id: 'noEnemies', group: 'Enemies', label: 'No enemies', on: true },
  { id: 'gravity', group: 'Player', label: 'Gravity in the air', kinds: ['gravity'], start: 0.5 },
  { id: 'jump', group: 'Player', label: 'Jump strength', kinds: ['jump'], start: 1.5 },
  { id: 'run', group: 'Player', label: 'Running speed', kinds: ['run'], start: 1.5 },
  { id: 'time', group: 'Rules', label: 'Time limits', kinds: ['time'], start: 0.5 },
  { id: 'noCoins', group: 'Rules', label: 'No yellow coins', on: true },
  { id: 'noHelp', group: 'Rules', label: 'No mushrooms or hearts', on: true },
];
// What the randomizer may change.
const PARTS = [
  { id: 'platforms', label: 'Platform speed', kinds: ['platform'] }, { id: 'direction', label: 'Platform direction', kinds: ['direction'] }, { id: 'waits', label: 'Platform stops', kinds: ['wait'] },
  { id: 'spins', label: 'Turning speed and way', kinds: ['spin'] }, { id: 'enemies', label: 'Enemy speed and shots', kinds: ['enemy', 'shot'] }, { id: 'time', label: 'Time limits', kinds: ['time'] },
  { id: 'player', label: 'Gravity, jump and running', kinds: ['gravity', 'jump', 'run'] }, { id: 'size', label: 'Sizes of enemies and platforms' }, { id: 'place', label: 'Places of enemies and items' },
  { id: 'swap', label: 'Which enemy stands where' }, { id: 'items', label: 'Which item lies where' },
];
const LEVELS = { light: { label: 'Light', range: [0.75, 1.5], move: 100 }, hard: { label: 'Hard', range: [0.5, 2.5], move: 250 }, chaos: { label: 'Chaos', range: [0.25, 5], move: 600 } };
const LIMIT = { min: 0.1, max: 100 };

// The same number, 0 to 1, for the same words on every computer.
function roll(...words) {
  let h = 0x811c9dc5;
  for (const c of Buffer.from(words.join('\u0001'), 'utf8')) h = Math.imul(h ^ c, 0x01000193);
  h = Math.imul(h ^ h >>> 16, 0x85ebca6b); h = Math.imul(h ^ h >>> 13, 0xc2b2ae35);
  return ((h ^ h >>> 16) >>> 0) / 4294967296;
}
const between = ([low, high], r) => Math.exp(Math.log(low) + (Math.log(high) - Math.log(low)) * r);  // half as often as twice

function clean(input) {
  if (!input || typeof input !== 'object') return null;
  const out = { modes: {}, locked: [], rules: {} }, amount = v => Number.isFinite(v) && v >= LIMIT.min && v <= LIMIT.max;
  for (const mode of MODES) { const v = input.modes?.[mode.id]; if (mode.on ? v === true : amount(v) && v !== 1) out.modes[mode.id] = v; }
  if (input.random && String(input.random.seed ?? '').trim()) {
    const { seed, level, range, what } = input.random;
    out.random = { seed: String(seed).trim().slice(0, 40), level: LEVELS[level] ? level : 'light', what: PARTS.map(p => p.id).filter(id => Array.isArray(what) ? what.includes(id) : ['platforms', 'spins', 'direction'].includes(id)),
      ...Array.isArray(range) && range.length === 2 && range.every(amount) && range[0] <= range[1] ? { range: [...range] } : {} };
  }
  if (Array.isArray(input.locked)) out.locked = [...new Set(input.locked.filter(id => typeof id === 'string' && id.length <= 200))].slice(0, 5000);
  for (const [id, columns] of Object.entries(input.rules || {}).slice(0, 5000)) for (const [column, range] of Object.entries(columns || {}))
    if (id.length <= 200 && !/^__/.test(id + column) && Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) && range[0] <= range[1]) (out.rules[id] ||= {})[column] = [...range];
  return Object.keys(out.modes).length || out.random || out.locked.length || Object.keys(out.rules).length ? out : null;
}

// A short text with the stage, its modes and the randomizer: nothing of the game, and nothing edited by hand.
function toCode(game, base, challenge) {
  const c = clean(challenge);
  if (!c) throw new Error('Turn on a mode or the randomizer first.');
  return `MLC${VERSION}-${Buffer.from(JSON.stringify([game, base, c.modes, c.random || 0, c.locked, c.rules])).toString('base64url')}`;
}
function fromCode(text) {
  const match = /^MLC(\d+)-([\w-]+)$/.exec(String(text).trim());
  if (!match) throw new Error('This is not a challenge code.');
  if (Number(match[1]) !== VERSION) throw new Error('This code was made by another version of the editor, whose randomizer rolls differently.');
  let parts;
  try { parts = JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8')); } catch (_) { throw new Error('This challenge code is not whole.'); }
  const [game, base, modes, random, locked, rules] = Array.isArray(parts) ? parts : [], challenge = clean({ modes, random: random || null, locked, rules });
  if (typeof game !== 'string' || typeof base !== 'string' || !challenge) throw new Error('This challenge code is not whole.');
  return { game, base, challenge };
}

const YELLOW = /coin/i, SPECIAL = /red|purple|blue|silver|100|key|star|shine/i, HELP = /1-?up|one-?up|kinoko|mushroom|heart|life/i;
const sort = o => o.category === 'enemies' ? 'enemy' : o.category !== 'items' ? null : HELP.test(o.type + o.label) ? 'help' : YELLOW.test(o.type + o.label) && !SPECIAL.test(o.type + o.label) ? 'coin' : null;

// The level with its modes and randomizer worked in, and a list of what they changed.
function apply(input, lib) {
  const challenge = clean(input.challenge), project = structuredClone(input), changes = [];
  delete project.challenge;
  if (!challenge) return { project, changes };
  const { modes, random, rules } = challenge, locked = new Set(challenge.locked), level = LEVELS[random?.level] || LEVELS.light, range = random?.range || level.range;
  const seed = random?.seed ?? '0', picks = new Set(random?.what || []), partOf = kind => PARTS.find(p => p.kinds?.includes(kind))?.id;
  project.edits ||= {}; project.added ||= [];
  const added = new Map(project.added.map(a => [a.uid, a])), nameOf = at => at.edit ?? at.added ?? `physics|${at.who || 0}|${at.physics}|${at.index}`;
  const holder = at => at.added ? added.get(at.added) : project.edits[at.edit] ||= {};
  const tell = (id, name, what, from, to) => changes.push({ id, name, what, from, to });

  // --- Numbers ---
  for (const knob of lib.knobs?.(project) || []) {
    const id = nameOf(knob.at), rule = rules[id]?.[knob.column];
    if ((knob.owners || [id]).some(owner => locked.has(owner))) continue;
    let value = knob.value, factor = 1, flip = false;
    if (rule) value = rule[0] + (rule[1] - rule[0]) * roll(seed, knob.like || id, knob.column);
    else {
      for (const mode of MODES) {
        if (mode.kinds?.includes(knob.kind) && modes[mode.id]) factor *= modes[mode.id];
        if (mode.flips?.includes(knob.kind) && modes[mode.id]) flip = !flip;
      }
      if (picks.has(partOf(knob.kind))) {
        if (knob.kind !== 'direction') factor *= between(knob.kind === 'gravity' || knob.kind === 'jump' ? range.map(v => Math.sqrt(v)) : range, roll(seed, knob.like || id, knob.column));
        if (knob.kind === 'direction' || knob.kind === 'spin') flip = roll(seed, id, knob.column, 'way') < 0.5 ? !flip : flip;
      }
      if (knob.kind !== 'direction') value = knob.inverse ? value / factor : value * factor;
      if (flip && (knob.signed || knob.kind === 'direction')) value = -value;
    }
    if (knob.whole) { const whole = Math.round(value); value = whole || (knob.value && value ? Math.sign(value) : 0); }
    else value = Math.round(value * 1e4) / 1e4;
    value = Math.min(knob.max ?? Infinity, Math.max(knob.min ?? -Infinity, value));
    if (value === -1 && knob.unset) value = -2;  // the game reads -1 as "not set"
    if (value === knob.value) continue;
    if (knob.at.physics) { const field = knob.at.who ? 'physics2' : 'physics'; ((project[field] ||= {})[knob.at.physics] ||= {})[knob.at.index] = value; }
    else { const into = holder(knob.at); into.values = { ...into.values, [knob.column]: value }; }
    tell(id, knob.name, knob.what, knob.value, value);
  }

  // --- Objects ---
  const wanted = Object.keys(modes).some(id => /Size$|^no|^more/.test(id)) || ['size', 'place', 'swap', 'items'].some(id => picks.has(id));
  if (wanted) {
    const things = lib.load(project.base).objects.filter(o => o.transform && (lib.single?.(o.id) ?? true) && !locked.has(o.id) && !project.edits[o.id]?.removed)
      .map(o => ({ id: o.id, label: o.label || o.type, sort: lib.platform?.(o) ? 'platform' : sort(o), object: o, transform: structuredClone(project.edits[o.id]?.transform || o.transform), values: project.edits[o.id]?.values }))
      .concat(project.added.filter(a => !locked.has(a.uid)).map(a => ({ id: a.uid, label: a.label || a.type, sort: sort(a), object: a, transform: a.transform, own: a }))).filter(t => t.sort);
    const put = thing => { if (thing.own) thing.own.transform = thing.transform; else project.edits[thing.id] = { ...project.edits[thing.id], transform: thing.transform }; };
    const remove = thing => { if (thing.own) project.added = project.added.filter(a => a !== thing.own); else project.edits[thing.id] = { removed: true }; thing.gone = true; };
    const copy = (thing, transform, mark) => {
      const o = thing.object, values = thing.own ? thing.own.values : thing.values;
      project.added.push({ uid: `${mark}|${thing.id}`, key: o.key, source: thing.own ? { ...thing.own.source } : { scene: lib.sceneOf?.(o.id) || project.base, id: o.id }, type: o.type, variant: o.variant, label: thing.label, category: o.category, model: o.model, note: '',
        ...o.layer && { layer: o.layer }, ...o.zoneName && o.zoneName !== project.base ? { zone: o.zoneName } : o.zone && thing.own ? { zone: o.zone } : {}, ...values && { values: { ...values } }, transform: structuredClone(transform) });
    };
    const beside = (transform, id, far, why) => {
      const turn = roll(seed, id, why) * Math.PI * 2, away = far * Math.sqrt(roll(seed, id, why, 'far')), m = matrix(transform.rotation), [x, z] = [Math.cos(turn) * away, Math.sin(turn) * away];
      return { ...structuredClone(transform), position: transform.position.map((v, k) => Math.round((v + m[k][0] * x + m[k][2] * z) * 100) / 100) };  // along its own ground
    };
    const able = thing => lib.free ? lib.free(thing.object) : true;

    for (const thing of things) {
      if (modes.noEnemies && thing.sort === 'enemy' || modes.noCoins && thing.sort === 'coin' || modes.noHelp && thing.sort === 'help') { if (!able(thing)) continue; remove(thing); tell(thing.id, thing.label, 'taken out', 'there', 'gone'); }
    }
    const left = things.filter(t => !t.gone);
    // the kinds that are there change places: nothing comes that the stage does not load
    for (const [part, kinds] of [['swap', ['enemy']], ['items', ['coin', 'help']]]) if (picks.has(part)) {
      const group = left.filter(t => kinds.includes(t.sort) && able(t) && !t.own), order = group.map((t, i) => [roll(seed, t.id, part), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
      const moved = group.map((t, i) => ({ to: t, from: group[order[i]] })).filter(({ to, from }) => to.object.key !== from.object.key && (!lib.alike || lib.alike(to.object, from.object)));
      for (const { to, from } of moved) { copy({ ...from, object: { ...from.object, layer: to.object.layer, zoneName: to.object.zoneName } }, { ...to.transform, scale: from.transform.scale }, `random-${part}`); tell(to.id, to.label, 'became', to.label, from.label); }
      for (const { to } of moved) remove(to);
    }
    const now = things.filter(t => !t.gone).concat(project.added.filter(a => /^random-(swap|items)\|/.test(a.uid)).map(a => ({ id: a.uid, label: a.label, sort: sort(a), object: a, transform: a.transform, own: a })));
    for (const thing of now) {
      const size = MODES.find(m => m.size === thing.sort), factor = (size && lib.sizes !== false && modes[size.id] || 1) * (picks.has('size') && lib.sizes !== false && thing.sort !== 'coin' && thing.sort !== 'help' ? between(range.map(v => Math.sqrt(v)), roll(seed, thing.id, 'size')) : 1);
      let next = thing.transform;
      if (picks.has('place') && thing.sort !== 'platform' && able(thing)) next = beside(next, thing.id, level.move, 'place');
      if (factor !== 1) next = { ...next, scale: next.scale.map(v => Math.round(v * factor * 1000) / 1000) };
      if (next !== thing.transform) {
        if (factor !== 1) tell(thing.id, thing.label, 'size', thing.transform.scale[0], next.scale[0]);
        if (next.position.some((v, k) => v !== thing.transform.position[k])) tell(thing.id, thing.label, 'moved by', 0, Math.round(Math.hypot(...next.position.map((v, k) => v - thing.transform.position[k]))));
        thing.transform = next; put(thing);
      }
      if (modes.moreEnemies && thing.sort === 'enemy' && able(thing)) {
        const other = beside(thing.transform, thing.id, 0, 'more'), m = matrix(other.rotation), turn = roll(seed, thing.id, 'more') * Math.PI * 2, away = 200;
        other.position = other.position.map((v, k) => Math.round((v + m[k][0] * Math.cos(turn) * away + m[k][2] * Math.sin(turn) * away) * 100) / 100);
        copy(thing, other, 'twin');
        tell(thing.id, thing.label, 'comes with', 'one', 'two');
      }
    }
  }
  for (const [id, edit] of Object.entries(project.edits)) if (!Object.keys(edit).length) delete project.edits[id];
  return { project, changes };
}

// Which modes and parts have something to work on in this level, and how many things.
function offers(project, lib) {
  const kinds = {}, sorts = {};
  for (const knob of lib.knobs?.(project) || []) kinds[knob.kind] = (kinds[knob.kind] || 0) + 1;
  for (const o of lib.load(project.base).objects) { const s = lib.platform?.(o) ? 'platform' : sort(o); if (s) sorts[s] = (sorts[s] || 0) + 1; }
  const count = list => (list || []).reduce((n, kind) => n + (kinds[kind] || 0), 0), sizes = lib.sizes !== false;
  const things = { platformSize: sizes ? sorts.platform : 0, enemySize: sizes ? sorts.enemy : 0, moreEnemies: sorts.enemy, noEnemies: sorts.enemy, noCoins: sorts.coin, noHelp: sorts.help, size: sizes ? (sorts.enemy || 0) + (sorts.platform || 0) : 0,
    place: (sorts.enemy || 0) + (sorts.coin || 0) + (sorts.help || 0), swap: sorts.enemy, items: (sorts.coin || 0) + (sorts.help || 0) };
  const with_ = (m) => ({ id: m.id, group: m.group, label: m.label, on: Boolean(m.on), start: m.start, count: things[m.id] ?? count(m.kinds || m.flips) });
  return { modes: MODES.map(with_), parts: PARTS.map(with_), levels: Object.entries(LEVELS).map(([id, l]) => ({ id, label: l.label, range: l.range })), limit: LIMIT };
}

module.exports = { MODES, PARTS, LEVELS, roll, clean, toCode, fromCode, apply, offers };
