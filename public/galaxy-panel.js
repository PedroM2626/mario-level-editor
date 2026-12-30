// What Galaxy adds to the World editor: an object's properties, the star and Show filters, every game table,
// and Mario's physics. All of it is kept in the level (edits[id].values, tables, physics), so undo covers it.
(() => {
  const $ = id => document.getElementById(id), galaxy = /^galaxy/.test(window.sms.game), plain = window.sms.game !== 'sunshine';  // plain: a game whose levels are places and values of its own objects
  const make = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
  const editor = () => window.smsEditor;
  let star = 0, shownFor = null, starsOf = null, linesToken = 0, cachedNextFree = null;
  const show = { rails: false, areas: false, sounds: false, sky: true, links: false };
  const SHOW = [['rails', 'Rail points'], ['links', 'Switch & rail lines'], ['areas', 'Areas, cameras and gravity'], ['sounds', 'Sounds and events'], ['sky', 'Sky and background']];

  async function refreshLines() {
    const ed = editor();
    if (!ed?.project?.base) return;
    if (galaxy && !show.links && !show.rails) { ed.setLines?.([]); return; }
    if (!galaxy && !show.links && window.sms.game !== 'sm64' && window.sms.game !== 'sm64ds') { ed.setLines?.([]); return; }
    const my = ++linesToken;
    try {
      const res = await window.sms.ask('links', ed.project);
      if (my !== linesToken) return;
      cachedNextFree = res?.nextFreeSwitch || null;
      ed.setLines?.(res?.lines || []);
    } catch (_) {}
  }

  const kindOf = o => o.table === 'rail' ? 'rails' : /^(areaobjinfo|cameracubeinfo)$/.test(o.table) || o.table === 'planetobjinfo' && (!o.model || o.model.startsWith('vol|')) || o.category === 'nature' ? 'areas' : /^(soundinfo|demoobjinfo|debugmoveinfo)$/.test(o.table) ? 'sounds' : o.category === 'decorations' && o.fixed ? 'sky' : null;
  function hides(object) {
    if (plain && !galaxy) return Boolean(star && object.stars !== undefined && !(object.stars >> star - 1 & 1));
    if (!galaxy || object.added || !object.table) return false;
    if (kindOf(object) && !show[kindOf(object)]) return true;
    const scenario = star && editor()?.level?.scenarios.find(s => s.number === star);
    if (!scenario || object.layer === 'common') return false;
    const mask = scenario.layers[object.zoneName] ?? 1;
    return !(mask >> (object.layer.charCodeAt(5) - 96) & 1);  // layera is bit 1
  }

  // The turn that stands something on a surface (its up along the normal) with a yaw, as the game's angles.
  function standing(normal, yaw) {
    const up = [normal.x, normal.y, normal.z], size = Math.hypot(...up) || 1, u = up.map(v => v / size), a = yaw * Math.PI / 180;
    const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]], unit = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
    let ahead = [Math.sin(a), 0, Math.cos(a)];
    if (Math.abs(ahead[0] * u[0] + ahead[2] * u[2]) > 0.999) ahead = [0, 1, 0];
    const x = unit(cross(u, ahead)), z = cross(x, u), deg = v => Math.round(v * 180 / Math.PI * 100) / 100 || 0;
    return [deg(Math.atan2(u[2], z[2])), deg(Math.asin(Math.max(-1, Math.min(1, -x[2])))), deg(Math.atan2(x[1], x[0]))];
  }
  const carried = (object, project) => {
    if (!plain) return {};
    const values = object.added ? object.values : project.edits[object.id]?.values, layer = object.layer;
    return { ...values && { values: { ...values } }, ...galaxy && { ...layer && object.zone === 0 | object.added && { layer }, table: object.table } };
  };

  // One value's input: checks what is typed against the column's type, then hands it over.
  function input(value, { type, min = -Infinity, max = Infinity, options, long }, changed, save) {
    if (options) {
      const node = make('select', { className: changed ? 'gx-changed' : '' }, ...options.map(([v, text]) => new Option(text, String(v))));
      if (!options.some(([v]) => v === value)) node.append(new Option(`Number ${value}`, String(value)));
      node.value = String(value);
      node.addEventListener('change', () => save(Number(node.value)));
      return node;
    }
    if (long) {
      const node = make('textarea', { value: String(value), spellcheck: false, className: `gx-text${changed ? ' gx-changed' : ''}`, rows: Math.min(8, String(value).split('\n').length) });
      node.addEventListener('change', () => save(node.value));
      node.addEventListener('keydown', event => event.stopPropagation());
      return node;
    }
    const node = make('input', { value: type === 'float' ? String(Math.round(value * 1e4) / 1e4) : String(value), spellcheck: false, className: changed ? 'gx-changed' : '' });
    if (type !== 'text') node.inputMode = 'decimal';
    const before = node.value;
    node.addEventListener('change', () => {
      const next = type === 'text' ? node.value : Number(node.value.replace(',', '.'));
      if (type !== 'text' && (!node.value.trim() || !Number.isFinite(next) || type === 'int' && (!Number.isInteger(next) || next < min || next > max))) { editor().flash(type === 'int' ? `This takes a whole number${Number.isFinite(max) ? ` from ${min} to ${max}` : ''}.` : 'This takes a number.', true); node.value = before; return; }
      save(next);
    });
    node.addEventListener('keydown', event => event.stopPropagation());
    return node;
  }

  // --- Properties of the selected object ---
  const cache = new Map();
  const properties = id => { if (!cache.has(id)) cache.set(id, window.sms.ask('properties', id).catch(error => { cache.delete(id); throw error; })); return cache.get(id); };
  const isAdded = id => editor().project.added.some(a => a.uid === id);
  // Writes values of rows, the page's objects or not (a rail has no object of its own): [[id, column, value, original]].
  function setMany(what, list) {
    editor().change(what, () => {
      const project = editor().project;
      for (const [id, name, value, original] of list) {
        const add = project.added.find(a => a.uid === id), own = add || (project.edits[id] ||= {});
        own.values = { ...own.values, [name]: value };
        if (value === original) delete own.values[name];
        if (!Object.keys(own.values).length) delete own.values;
        if (!add && !Object.keys(own).length) delete project.edits[id];
      }
    });
  }
  const valuesOf = id => (isAdded(id) ? editor().project.added.find(a => a.uid === id) : editor().project.edits[id])?.values || {};
  // A new value: a number, or what is done to the one that is there (x2, /2, +10, -=10).
  function worked(text, now, { type, min = -Infinity, max = Infinity }) {
    const match = /^\s*(x|\*|\/|\+=?|-=)?\s*(-?\d+(?:[.,]\d+)?)\s*$/i.exec(text);
    if (!match) return null;
    const by = Number(match[2].replace(',', '.')), how = (match[1] || '').toLowerCase();
    const next = !how ? by : how === 'x' || how === '*' ? now * by : how === '/' ? now / by : how[0] === '+' ? now + by : now - by, value = type === 'int' ? Math.round(next) : Math.round(next * 1e4) / 1e4;
    return Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  // --- Movement: where a platform goes, how fast, and how it turns ---
  const moves = new Map();
  const movementOf = id => { if (!moves.has(id)) moves.set(id, window.sms.ask('movement', id).catch(error => { moves.delete(id); throw error; })); return moves.get(id); };
  function movementRow(field, object) {
    const own = id => object.added && id === object.source.id ? object.id : id;  // a copy turns by itself, and shares its rail
    const cells = field.ids.map((id, i) => ({ id: own(id), original: field.values[i], now: valuesOf(own(id))[field.column] ?? field.values[i] })), changed = cells.some(c => c.now !== c.original);
    const seen = v => field.view === 'way' ? v < -1 ? -1 : 1 : field.view === 'size' ? v === -1 ? 0 : Math.abs(v) : v, all = [...new Set(cells.map(c => seen(c.now)))];
    const kept = (cell, v) => { let next = v; if (field.view === 'size') next = v * (cell.now < -1 ? -1 : 1); if (field.view === 'way') next = v * (cell.now === -1 ? 0 : Math.abs(cell.now)); return next === -1 && field.view ? -2 : next; };
    const label = make('label', { className: 'gx-row', title: field.column.replace('@', '') }, make('span', { textContent: field.label }));
    if (field.type === 'choice') {
      const node = make('select', { className: changed && field.view !== 'size' ? 'gx-changed' : '' }, ...field.options.map(([v, text]) => new Option(text, String(v))));
      if (!field.options.some(([v]) => v === all[0])) node.append(new Option(String(all[0]), String(all[0])));
      node.value = String(all[0]);
      node.addEventListener('change', () => setMany('Movement', cells.map(c => [c.id, field.column, kept(c, Number(node.value)), c.original])));
      label.append(node);
    } else {
      const node = make('input', { value: all.length > 1 ? '' : String(all[0] === -1 ? '' : all[0]), placeholder: all.length > 1 ? `${Math.min(...all)} to ${Math.max(...all)}` : 'usual', spellcheck: false, className: changed ? 'gx-changed' : '', title: 'A number, or x2, /2, +10, -=10' });
      node.addEventListener('keydown', event => event.stopPropagation());
      node.addEventListener('change', () => {
        const list = cells.map(c => [c.id, field.column, worked(node.value, seen(c.now) === -1 ? 0 : seen(c.now), field), c.original, c]);
        if (list.some(l => l[2] === null)) { editor().flash('This takes a number, or a change such as x2 or +10.', true); renderProperties(); return; }
        setMany('Movement', list.map(([id, column, value, original, c]) => [id, column, kept(c, value), original]));
      });
      label.append(node);
    }
    return label;
  }

  // --- Several objects together ---
  async function renderGroup(ids) {
    const box = $('gx-properties'), token = shownFor = {}, every = new Map(editor().objects().map(o => [o.id, o])), list = ids.map(id => every.get(id)).filter(o => o && !o.flyIn && !o.piece);
    if (box.dataset.id !== ids.join() ) box.replaceChildren(make('p', { className: 'helper', textContent: `Reading ${list.length} objects…` }));
    const shown = list.slice(0, 400), about = plain ? await Promise.all(shown.map(o => properties(o.added ? o.source.id : o.id).catch(() => ({ columns: [] })))) : [], moving = plain ? await Promise.all(shown.map(o => movementOf(o.added ? o.source.id : o.id).catch(() => ({ fields: [] })))) : [];
    if (shownFor !== token) return;
    box.dataset.id = ids.join();
    const columns = new Map();
    shown.forEach((o, i) => about[i].columns.forEach(c => { if (c.fixed || c.type === 'text') return; const key = `${c.name}|${c.label}`; if (!columns.has(key)) columns.set(key, { ...c, on: [] }); columns.get(key).on.push([o, c]); }));
    const field = (text, small, values, column, save) => {
      const all = [...new Set(values)], node = make('input', { value: all.length > 1 ? '' : String(all[0]), placeholder: all.length > 1 ? `${Math.round(Math.min(...all) * 100) / 100} to ${Math.round(Math.max(...all) * 100) / 100}` : '', spellcheck: false, title: 'A number, or x2, /2, +10, -=10' }), label = make('label', { className: 'gx-row' }, make('span', { textContent: text }), node);
      if (small) label.firstChild.append(make('small', { textContent: ` ${small}` }));
      node.addEventListener('keydown', event => event.stopPropagation());
      node.addEventListener('change', () => { const next = values.map(v => worked(node.value, v, column)); if (next.some(v => v === null)) { editor().flash('This takes a number, or a change such as x2 or +10, that fits every one of them.', true); return; } save(next); });
      return label;
    };
    const same = [...columns.values()].filter(c => c.on.length > 1).sort((a, b) => b.on.length - a.on.length), row = c => field(c.label || c.name.replace(/^Obj_arg/, 'Argument '), c.on.length < shown.length ? `${c.on.length} of ${shown.length}` : '', c.on.map(([o, own]) => valuesOf(o.id)[own.name] ?? own.value), c, next => setMany('Properties', c.on.map(([o, own], i) => [o.id, own.name, next[i], own.value])));
    const rails = new Map();
    shown.forEach((o, i) => moving[i]?.fields.forEach(f => { const e = rails.get(f.label) || { ...f, ids: [], values: [] }; f.ids.forEach((id, k) => { const real = o.added && id === o.source.id ? o.id : id; if (!e.ids.includes(real)) { e.ids.push(real); e.values.push(f.values[k]); } }); rails.set(f.label, e); }));
    const turned = (what, change) => editor().change(what, () => { for (const o of list) { const t = structuredClone(o.transform); change(t, o); editor().place(o.id, t); } });
    const place = make('details', { open: true }, make('summary', { textContent: 'Size and turn' }));
    if (galaxy || window.sms.game === 'sunshine') place.append(field('Size', 'all three ways', list.map(o => o.transform.scale[0]), { type: 'float', min: 0.01, max: 1000 }, next => turned('Size', (t, o) => { const by = next[list.indexOf(o)] / (o.transform.scale[0] || 1); t.scale = t.scale.map(v => Math.round(v * by * 1000) / 1000); })));
    ['x', 'y', 'z'].forEach((axis, k) => { if (k === 1 || galaxy || window.sms.game !== 'sm64ds') place.append(field(`Turn ${axis}`, '', list.map(o => o.transform.rotation[k]), { type: 'float', min: -3600, max: 3600 }, next => turned('Turn', (t, o) => { t.rotation[k] = next[list.indexOf(o)]; }))); });
    const opened = [...box.querySelectorAll('details')].map(d => d.open), extra = same.filter(c => c.label || /Rotate|Speed/.test(c.name)), rest = same.filter(c => !extra.includes(c));
    box.replaceChildren(make('h3', { textContent: `${list.length} objects together` }), make('p', { className: 'helper', textContent: `Type a number for all of them, or a change: x2, /2, +10, -=10.${list.length > shown.length ? ' Properties are of the first 400.' : ''}` }), place,
      ...rails.size ? [make('details', { open: true }, make('summary', { textContent: 'Movement' }), ...[...rails.values()].map(f => movementRow(f, {})))] : [],
      ...extra.length ? [make('details', { open: true }, make('summary', { textContent: `Properties (${extra.length})` }), ...extra.map(row))] : [], ...rest.length ? [make('details', {}, make('summary', { textContent: `The rest (${rest.length})` }), ...rest.map(row))] : []);
    if (opened.length) box.querySelectorAll('details').forEach((d, i) => { if (opened[i] !== undefined) d.open = opened[i]; });
  }

  // What the randomizer may do with one object: leave it alone, or roll one property between two numbers.
  const challengeOf = () => editor().project.challenge || {};
  function setChallenge(what, change) { editor().change(what, () => { const next = structuredClone(challengeOf()); change(next); editor().project.challenge = next; }); }
  function lockRow(ids) {
    const box = make('input', { type: 'checkbox', checked: ids.every(id => challengeOf().locked?.includes(id)) });
    box.addEventListener('change', () => setChallenge('Lock', c => { c.locked = (c.locked || []).filter(id => !ids.includes(id)); if (box.checked) c.locked.push(...ids); }));
    return make('label', { className: 'world-check', title: 'Modes and the randomizer pass it by' }, box, make('span', { textContent: 'Leave out of modes and randomizer' }));
  }
  function dice(id, column, now) {
    const rule = challengeOf().rules?.[id]?.[column.name], button = make('button', { type: 'button', className: `gx-dice${rule ? ' gx-changed' : ''}`, textContent: rule ? `${rule[0]}…${rule[1]}` : '⚄', title: 'Roll this property with the randomizer\'s seed, between two numbers' });
    button.addEventListener('click', event => {
      event.preventDefault();
      const answer = window.prompt(`Roll ${column.label || column.name} between which numbers? (such as ${Math.min(now, now * 2) || 0} to ${Math.max(now, now * 2) || 10}; empty: not at all)`, rule ? `${rule[0]} to ${rule[1]}` : '');
      if (answer === null) return;
      const found = answer.trim() ? /^\s*(-?\d+(?:\.\d+)?)\s*(?:to|…|\.\.|a|,|;)\s*(-?\d+(?:\.\d+)?)\s*$/i.exec(answer) : null, range = found && [Number(found[1]), Number(found[2])].sort((a, b) => a - b);
      if (answer.trim() && (!range || range[0] < (column.min ?? -Infinity) || range[1] > (column.max ?? Infinity) || column.type === 'int' && !range.every(Number.isInteger))) { editor().flash('Write two numbers this property can hold, such as 2 to 9.', true); return; }
      setChallenge('Roll', c => { c.rules ||= {}; const own = c.rules[id] ||= {}; if (range) own[column.name] = range; else delete own[column.name]; if (!Object.keys(own).length) delete c.rules[id]; });
    });
    return button;
  }
  function setProperty(object, name, value, original) {
    editor().change('Property', () => {
      const project = editor().project;
      const own = object.added ? project.added.find(a => a.uid === object.id) : project.edits[object.id] ||= {};
      own.values = { ...own.values, [name]: value };
      if (value === original) delete own.values[name];
      if (!Object.keys(own.values).length) delete own.values;
      if (!object.added && !Object.keys(own).length) delete project.edits[object.id];
    });
  }
  // Galaxy 2's timed button: what it changes is the level's (project.tempo), one speed for every button that has it.
  function tempoRow(id) {
    const tempo = editor().project.tempo || {}, on = Boolean(tempo.buttons?.includes(id)), speed = tempo.speed ?? 0.2;
    const set = change => editor().change('Speed of the map', () => {
      const project = editor().project, next = { speed, buttons: [...tempo.buttons || []], ...change };
      if (next.buttons.length) project.tempo = next; else delete project.tempo;
    });
    const what = make('select', { className: on ? 'gx-changed' : '' }, new Option('Only what has its number', ''), new Option('The whole map', 'map'));
    what.value = on ? 'map' : '';
    what.addEventListener('change', () => set({ buttons: [...(tempo.buttons || []).filter(b => b !== id), ...what.value ? [id] : []] }));
    const box = make('div', { className: 'gx-tempo' }, make('label', { className: 'gx-row', title: 'What goes slower, or faster, while the button is down' }, make('span', { textContent: 'Changes the speed of' }), what));
    if (!on) return box;
    const number = make('input', { value: String(speed), inputMode: 'decimal', spellcheck: false, className: speed !== 0.2 ? 'gx-changed' : '' });
    number.addEventListener('keydown', event => event.stopPropagation());
    number.addEventListener('change', () => { const v = Number(number.value.replace(',', '.')); if (!Number.isFinite(v) || v < 0.05 || v > 5) { editor().flash('The speed of the map goes from 0.05 to 5.', true); number.value = String(speed); return; } set({ speed: v }); });
    box.append(make('label', { className: 'gx-row', title: '0.2 is a fifth of the usual speed, 1 the usual, 2 twice as fast. From 0.05 to 5' }, make('span', { textContent: 'Speed of the map (×)' }), number),
      make('p', { className: 'helper', textContent: 'Moving platforms and enemies take this speed while the button is down. The player, characters, coins and other things keep theirs. The button gets a switch of its own, and the stage\'s own slow-motion buttons do the same as this one. Above 1, enemies keep their speed where Dino Packun is: his tail would stop the game.' }));
    return box;
  }
  async function renderProperties() {
    const box = $('gx-properties'), object = editor()?.selected, many = object ? editor().selection : [];
    if (many.length > 1) return renderGroup(many);
    if (!object || object.flyIn || object.piece) { box.replaceChildren(); shownFor = null; return; }
    const id = object.added ? object.source.id : object.id, token = shownFor = {};
    let info, moving = { fields: [], notes: [] };
    try { [info, moving] = await Promise.all([properties(id), plain ? movementOf(id) : moving]); } catch (error) { if (shownFor === token) box.replaceChildren(make('p', { className: 'helper', textContent: error.message })); return; }
    if (shownFor !== token || box.contains(document.activeElement) && document.activeElement !== document.body && box.dataset.id === object.id && !box.querySelector('input:focus')) return;
    const values = (object.added ? object.values : editor().project.edits[object.id]?.values) || {};
    // What a new object had for a link in its own stage is taken away when the level is written, so it is not shown.
    const bare = galaxy && object.added && (object.source.fresh || object.source.scene !== (object.zone || editor().project.base));
    if (bare) info = { ...info, columns: info.columns.map(c => c.link && typeof c.value === 'number' ? { ...c, value: -1 } : c) };
    const row = column => {
      const now = values[column.name] ?? column.value, title = column.label ? `${column.label}` : column.name.replace(/^Obj_arg/, 'Argument ');
      const label = make('label', { className: 'gx-row', title: `${column.help ? `${column.help}. ` : ''}${column.name} (${column.type})${column.value !== now ? `, was ${column.value}` : ''}` }, make('span', { textContent: title }));
      if (column.label) label.firstChild.append(make('small', { textContent: ` ${column.name}` }));
      const field = input(now, column, now !== column.value, next => setProperty(object, column.name, next, column.value));
      field.disabled = column.fixed;
      label.append(field);
      if (galaxy && !column.fixed && /^SW_(APPEAR|DEAD|A|B|AWAKE|PARAM)$/i.test(column.name)) {
        const freeBtn = make('button', { type: 'button', className: 'gx-dice', textContent: '+Free', title: 'Assign the next unused switch ID in this zone' });
        freeBtn.addEventListener('click', async ev => {
          ev.preventDefault();
          try {
            const res = await window.sms.ask('links', editor().project);
            cachedNextFree = res?.nextFreeSwitch || {};
            const zName = object.zoneName || editor().project.base;
            const nextId = cachedNextFree[zName] ?? 0;
            setProperty(object, column.name, nextId, column.value);
            editor().flash(`Assigned free switch ID ${nextId} in ${zName}.`);
            refreshLines();
          } catch (err) { editor().flash(err.message || String(err), true); }
        });
        label.append(freeBtn);
      }
      if (!column.fixed && column.type !== 'text') label.append(dice(object.id, column, now));
      return label;
    };
    const args = info.columns.filter(c => /^Obj_arg/.test(c.name)), main = info.columns.filter(c => c.main && !/^Obj_arg/.test(c.name)), others = info.columns.filter(c => !/^Obj_arg/.test(c.name) && !c.main);
    const named = args.filter(c => c.label || (values[c.name] ?? c.value) !== -1), spare = args.filter(c => !named.includes(c));
    const more = (label, list) => { const d = make('details', {}, make('summary', { textContent: `${label} (${list.length})` }), ...list.map(row)); d.open = list.some(c => c.name in values); return list.length ? [d] : []; };
    const wasOpen = [...box.querySelectorAll('details')].map(d => d.open), same = box.dataset.id === object.id;
    box.dataset.id = object.id;
    const alike = editor().level.objects.filter(o => o.key === object.key).length, all = make('button', { type: 'button', className: 'subtle', textContent: `Select all ${alike} like it` });
    all.addEventListener('click', () => editor().choose([object.id, ...editor().objects().filter(o => o.id !== object.id && o.key === object.key).map(o => o.id)]));
    const zones = galaxy && object.added ? [...new Set(editor().level.zones.map(z => z.name))] : [], into = zones.length > 1 ? make('select', {}, ...zones.map(name => new Option(name, name))) : null;
    if (into) { into.value = object.zone || editor().project.base; into.addEventListener('change', () => editor().change('Zone', () => { const own = editor().project.added.find(a => a.uid === object.id); if (into.value === editor().project.base) delete own.zone; else own.zone = into.value; })); }
    const railActions = [];
    if (galaxy && object.table === 'rail') {
      const insBtn = make('button', { type: 'button', className: 'subtle', textContent: 'Insert point after' });
      insBtn.addEventListener('click', () => {
        const parts = String(object.id).split('|'), zName = parts[0], rFile = parts[1], idx = Number(parts[2]);
        const p = object.transform?.position || [0, 0, 0];
        editor().change('Insert rail point', () => {
          const list = [...(editor().project.railInsertions || [])];
          list.push({ zone: zName, railFile: rFile, afterIndex: Number.isInteger(idx) ? idx : 0, position: [Math.round(p[0] + 200), Math.round(p[1]), Math.round(p[2])], speed: 10, wait: 0 });
          editor().project.railInsertions = list;
        });
        show.links = true;
        refreshLines();
        editor().flash('Inserted rail point (+200 X). Save/Play writes the updated rail BCSV.');
      });
      railActions.push(insBtn);
    }
    const pathCol = info.columns.find(c => c.name === 'CommonPath_ID');
    if (galaxy && pathCol && !pathCol.fixed && object.table !== 'rail') {
      const mkRail = make('button', { type: 'button', className: 'subtle', textContent: 'Create new rail here' });
      mkRail.addEventListener('click', () => {
        const p = object.transform?.position || [0, 0, 0], zName = object.zoneName || editor().project.base;
        const existingIds = (editor().project.newRails || []).map(r => r.l_id).filter(Number.isInteger);
        const nextId = Math.max(90, ...existingIds) + 1;
        editor().change('Create rail', () => {
          const list = [...(editor().project.newRails || [])];
          list.push({ uid: `rail-${Date.now().toString(36)}`, zone: zName, l_id: nextId, name: `EditorRail${nextId}`, closed: false, speed: 10, wait: 0, points: [[Math.round(p[0]), Math.round(p[1]), Math.round(p[2])], [Math.round(p[0] + 500), Math.round(p[1]), Math.round(p[2])]] });
          editor().project.newRails = list;
          const own = object.added ? editor().project.added.find(a => a.uid === object.id) : (editor().project.edits[object.id] ||= {});
          own.values = { ...own.values, CommonPath_ID: nextId };
        });
        show.links = true;
        refreshLines();
        editor().flash(`Created rail ${nextId} and linked CommonPath_ID=${nextId}.`);
      });
      railActions.push(mkRail);
    }
    box.replaceChildren(...moving.fields.length || railActions.length ? [make('h3', { textContent: 'Movement' }), ...moving.fields.map(f => movementRow(f, object)), ...railActions, ...moving.notes.map(text => make('p', { className: 'helper', textContent: text }))] : [],
      make('h3', { textContent: 'Properties' }), ...alike > 1 ? [all] : [], lockRow([object.id]), ...into ? [make('label', { className: 'gx-row' }, make('span', { textContent: 'Part of the zone' }), into)] : [], ...info.button ? [tempoRow(object.id)] : [], ...named.map(row), ...main.filter(c => !(info.button && editor().project.tempo?.buttons?.includes(object.id))).map(row), ...window.sms.game === 'galaxy' && object.model && !object.model.startsWith('vol|') && !object.fixed ? [make('details', { open: Boolean(editor().project.ownModels?.[object.name || object.type]) }, make('summary', { textContent: 'A model of your own' }), ...modelRows(object))] : [], ...more('Switches, links and the rest', others), ...more('Unused arguments', spare));
    if (same) box.querySelectorAll('details').forEach((d, i) => { d.open ||= wasOpen[i]; });
  }

  // --- Star and Show ---
  function renderStars() {
    const level = editor()?.level;
    if (!level || starsOf === level) return;
    starsOf = level;
    star = 0;
    $('gx-star').replaceChildren(new Option(galaxy ? 'Every layer' : 'Every star', '0'), ...level.scenarios.map(s => new Option(`Star ${s.number}${s.name ? ` · ${s.name}` : ''}`, String(s.number))));
    $('gx-star').disabled = !level.scenarios.length;
  }
  $('gx-star').addEventListener('change', event => { star = Number(event.target.value); editor().refresh(); });
  $('gx-show-menu').append(...SHOW.map(([key, label]) => {
    const check = make('input', { type: 'checkbox', checked: show[key] });
    check.addEventListener('change', () => { show[key] = check.checked; editor().refresh(); refreshLines(); });
    return make('label', { className: 'world-check' }, check, make('span', { textContent: label }));
  }));
  function inspect() { queueMicrotask(() => { renderStageOpts(); refreshLines(); if (plain) { renderStars(); renderProperties(); } else renderSunshineMovement(); }); }

  async function renderSunshineMovement() {
    const box = $('gx-properties'), object = editor()?.selected;
    if (!box) return;
    if (!object || object.flyIn || object.piece || editor().selection.length > 1) { box.replaceChildren(); shownFor = null; return; }
    const token = shownFor = {};
    let moving = { fields: [], notes: [] };
    try { moving = await window.sms.ask('movement', object.id, editor().project.base); } catch (_) { return; }
    if (shownFor !== token || !moving.fields.length) { if (shownFor === token) box.replaceChildren(); return; }
    const edits = editor().project.physics || {};
    const rows = moving.fields.map(f => {
      const now = edits[f.name]?.[0] ?? f.value;
      const field = input(now, { type: 'int', min: f.min, max: f.max }, now !== f.value, next => { store('physics', f.name, 0, next, f.value); field.classList.toggle('gx-changed', next !== f.value); });
      field.title = `was ${f.value}`;
      return make('label', { className: 'gx-row', title: f.name }, make('span', { textContent: f.label }), field);
    });
    box.replaceChildren(make('h3', { textContent: 'Movement' }), ...rows, ...moving.notes.map(text => make('p', { className: 'helper', textContent: text })));
  }

  // --- Tables and physics ---
  const dialog = $('gx-dialog'), list = $('gx-dialog-list'), main = $('gx-dialog-main'), search = $('gx-dialog-search');
  let onSearch = () => {};
  search.addEventListener('input', () => onSearch(search.value.trim().toLowerCase()));
  search.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('keydown', event => event.stopPropagation());  // the 3D view's keys
  $('gx-dialog-close').addEventListener('click', () => dialog.close());
  const openDialog = (title, placeholder) => { $('gx-dialog-title').textContent = title; search.value = ''; search.placeholder = placeholder; list.replaceChildren(); main.replaceChildren(make('p', { className: 'helper', textContent: 'Reading the game\'s tables…' })); if (!dialog.open) dialog.showModal(); };
  const store = (field, key, index, value, original) => {
    const all = { ...editor().project[field] }, rows = { ...all[key] };
    if (field === 'tables') { const [row, column] = index, cells = { ...rows[row], [column]: value }; if (value === original) delete cells[column]; if (Object.keys(cells).length) rows[row] = cells; else delete rows[row]; }
    else if (value === original) delete rows[index]; else rows[index] = value;
    if (Object.keys(rows).length) all[key] = rows; else delete all[key];
    editor().change('Table', () => { editor().project[field] = all; });
    if (galaxy && liveOn && (field === 'physics' || field === 'physics2')) {
      sendLiveCmd(`${field === 'physics2' ? 'luigi' : 'number'} ${key} ${index} ${Number(value).toFixed(6)}`);
    } else if (window.sms.game === 'sm64ds' && liveOn && field === 'physics') {
      sendLiveCmd(`dsphys ${key} ${Number(value)}`);
    } else if (window.sms.game === 'sm64' && liveOn && field === 'physics') {
      const p = editor().project.physics || {};
      const j = p.jump?.[0] ? p.jump[0] / 42 : 1, g = p.gravity?.[0] ? p.gravity[0] / 4 : 1, r = p.runSpeed?.[0] ? p.runSpeed[0] / 32 : 1;
      sendLiveCmd(`sm64phys ${j.toFixed(4)} ${g.toFixed(4)} ${r.toFixed(4)}`);
    }
  };

  async function showTable(entry) {
    main.replaceChildren(make('p', { className: 'helper', textContent: `Reading ${entry.label}…` }));
    const table = await window.sms.ask('table', entry.path), columns = table.columns.filter(c => !c.name.startsWith('#')), hidden = table.columns.length - columns.length;
    const paint = () => {
      const edits = editor().project.tables?.[entry.path] || {}, body = make('tbody');
      const reset = make('button', { className: 'subtle', textContent: 'Undo this table\'s changes', disabled: !Object.keys(edits).length });
      table.rows.slice(0, 1000).forEach((row, r) => body.append(make('tr', {}, make('th', { textContent: r }), ...columns.map(c => {
        const now = edits[r]?.[c.name] ?? row[c.name], cell = make('td');
        if (table.key.includes(c.name)) cell.textContent = now;
        else { const field = input(now, c, now !== row[c.name], next => { store('tables', entry.path, [r, c.name], next, row[c.name]); reset.disabled = !editor().project.tables[entry.path]; field.classList.toggle('gx-changed', next !== row[c.name]); }); field.disabled = Boolean(c.fixed); if (c.fixed) { cell.textContent = now; return cell; } field.title = `was ${row[c.name]}`; if (field.tagName === 'INPUT') field.size = Math.max(5, Math.min(26, String(now).length + 1)); cell.append(field); }
        return cell;
      }))));
      reset.addEventListener('click', () => { const all = { ...editor().project.tables }; delete all[entry.path]; editor().change('Table', () => { editor().project.tables = all; }); paint(); });
      main.replaceChildren(make('div', { className: 'gx-table-head' }, make('strong', { textContent: entry.path }), reset),
        make('p', { className: 'helper', textContent: `${table.rows.length} rows${table.rows.length > 1000 ? ', the first 1000 shown' : ''}. Rows are known by ${table.key[0] === '#' ? 'their place' : table.key.join(' and ')}.${columns.some(c => c.long) ? ' What stands in [ ] is an order of the game (a button, a colour, a pause): leave it as it is, or take it out.' : ''}${hidden ? ` ${hidden} columns with no known name are left as they are.` : ''} Objects themselves are easier to change in the 3D view.` }),
        make('div', { className: 'gx-grid' }, make('table', {}, make('thead', {}, make('tr', {}, make('th', { textContent: '#' }), ...columns.map(c => make('th', { textContent: c.name, title: c.type })))), body)));
    };
    paint();
  }
  $('gx-tables').addEventListener('click', async () => {
    openDialog('Game tables', galaxy ? 'Find a table: texts, music, camera, light, scenario, kuribo…' : 'Find a table: texts, music, doors…');
    let tables;
    try { tables = await window.sms.ask('tableList', editor().project.base); } catch (error) { main.replaceChildren(make('p', { textContent: error.message })); return; }
    main.replaceChildren(make('p', { className: 'helper', textContent: 'Pick a table. Its changes are saved in the level and exported with it.' }));
    onSearch = text => {
      const changed = editor().project.tables || {}, found = tables.filter(t => !text || `${t.group} ${t.label} ${t.path}`.toLowerCase().includes(text)), groups = new Map();
      for (const t of found.slice(0, 300)) (groups.get(t.group) || groups.set(t.group, []).get(t.group)).push(t);
      list.replaceChildren(...[...groups].flatMap(([group, items]) => [make('h3', { textContent: group }), ...items.map(t => {
        const button = make('button', { className: `gx-table${changed[t.path] ? ' gx-changed' : ''}`, textContent: t.label, title: t.path });
        button.addEventListener('click', () => { list.querySelector('.active')?.classList.remove('active'); button.classList.add('active'); showTable(t).catch(error => main.replaceChildren(make('p', { textContent: error.message }))); });
        return button;
      })]), ...found.length > 300 ? [make('p', { className: 'helper', textContent: `${found.length - 300} more: search to find them.` })] : []);
    };
    onSearch('');
  });

  const words = name => name.replace(/^m/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  $('gx-physics').addEventListener('click', async () => {
    openDialog('Physics and speeds', 'Find a number: jump, gravity, speed, spin…');
    let who = 0;
    let fields;
    try { fields = await window.sms.ask('physics', editor().project); } catch (error) { main.replaceChildren(make('p', { textContent: error.message })); return; }
    if (!galaxy) return showNumbers(fields);
    const player = make('select', {}, new Option('Mario', '0'), new Option('Luigi', '1'));
    player.addEventListener('change', () => { who = Number(player.value); onSearch(search.value.trim().toLowerCase()); });
    list.replaceChildren(make('label', { className: 'gx-row' }, make('span', { textContent: 'Whose' }), player), make('p', { className: 'helper', textContent: 'The numbers the game moves the player by, under the names its source gives them. A changed one is blue; its own value is in its tip. They hold in every stage while the mod is on. Luigi has his own, which stay as they are.' }));
    onSearch = text => {
      const kept = who ? 'physics2' : 'physics', edits = editor().project[kept] || {};
      main.replaceChildren(make('div', { className: 'gx-physics' }, ...fields.filter(f => !text || `${words(f.name)} ${f.name}`.toLowerCase().includes(text)).map(f => make('div', { className: 'gx-row', title: f.name }, make('span', { textContent: words(f.name) }),
        make('div', { className: 'gx-values' }, ...(who ? f.luigi : f.values).map((value, i) => { const now = edits[f.name]?.[i] ?? value; const field = input(now, { type: f.whole ? 'int' : 'float' }, now !== value, next => { store(kept, f.name, i, next, value); field.classList.toggle('gx-changed', next !== value); }); field.title = `was ${value}`; field.setAttribute('aria-label', `${words(f.name)} ${i + 1}`); return field; }))))));
    };
    onSearch('');
  });

  // The other games' numbers: in groups when there are many (the player, each enemy, each rail).
  function showNumbers(fields) {
    const groups = [...new Set(fields.map(f => f.group || 'The game'))], selected = String(editor().selected?.type || '').toLowerCase(), own = selected && groups.find(g => g.startsWith('Enemy: ') && selected.includes(g.slice(7).toLowerCase()));
    let chosen = own || groups.find(g => g === 'Mario: jump') || groups[0];
    const paint = text => {
      const edits = editor().project.physics || {}, found = fields.filter(f => text ? `${f.label} ${f.name} ${f.group || ''}`.toLowerCase().includes(text) : (f.group || 'The game') === chosen);
      list.replaceChildren(make('p', { className: 'helper', textContent: groups.length > 1 ? 'The numbers of the player, of this stage\'s enemies and of its platforms\' rails, under the names the game gives them. They hold in this stage only.' : 'Speeds are times the usual: 2 is twice as fast. They hold in every stage of the game that is exported.' }), ...groups.map(g => {
        const button = make('button', { className: `gx-table${g === chosen && !text ? ' active' : fields.some(f => (f.group || 'The game') === g && edits[f.name]) ? ' gx-changed' : ''}`, textContent: g });
        button.addEventListener('click', () => { chosen = g; search.value = ''; paint(''); });
        return button;
      }));
      main.replaceChildren(make('div', { className: 'gx-physics' }, ...found.slice(0, 400).map(f => make('div', { className: 'gx-row', title: f.name }, make('span', { textContent: text && f.group ? `${f.group}, ${f.label}` : f.label || words(f.name) }), make('div', { className: 'gx-values' }, ...f.values.map((value, i) => {
        const now = edits[f.name]?.[i] ?? value, field = input(now, { type: f.whole ? 'int' : 'float', min: f.min, max: f.max }, now !== value, next => {
          if (next < f.min || next > f.max) { editor().flash(`This takes a number from ${f.min} to ${f.max}.`, true); paint(search.value.trim().toLowerCase()); return; }
          store('physics', f.name, i, next, value); field.classList.toggle('gx-changed', next !== value);
        });
        field.title = `was ${value}`; field.setAttribute('aria-label', f.label || f.name);
        return field;
      }))))), ...found.length > 400 ? [make('p', { className: 'helper', textContent: `${found.length - 400} more: search to find them.` })] : []);
    };
    onSearch = paint;
    paint('');
  }

  // A model of the player's own in the place of one of the game's (Galaxy: Nebula reads .glb files).
  function modelRows(object) {
    const name = object.name || object.type, own = editor().project.ownModels?.[name] || {};
    const put = (part, file) => editor().change('Model', () => {
      const all = structuredClone(editor().project.ownModels || {}), these = { ...all[name] };
      if (file) these[part] = file; else delete these[part];
      if (Object.keys(these).length) all[name] = these; else delete all[name];
      if (Object.keys(all).length) editor().project.ownModels = all; else delete editor().project.ownModels;
    });
    return [['look', 'What is seen'], ['solid', 'What is solid']].map(([part, label]) => {
      const pick = make('input', { type: 'file', accept: '.glb', hidden: true }), button = make('button', { type: 'button', className: `subtle${own[part] ? ' gx-changed' : ''}`, textContent: own[part] ? own[part].name : 'Choose a .glb…' }), clear = make('button', { type: 'button', className: 'subtle', textContent: 'Undo', hidden: !own[part] });
      button.addEventListener('click', () => pick.click());
      clear.addEventListener('click', () => put(part, null));
      pick.addEventListener('change', async () => {
        const file = pick.files[0];
        if (!file) return;
        if (file.size > 48e6) { editor().flash('That model is too big: 48 MB at most.', true); return; }
        const data = new Uint8Array(await file.arrayBuffer());
        if (String.fromCharCode(...data.subarray(0, 4)) !== 'glTF') { editor().flash('This is not a .glb file.', true); return; }
        let text = '';
        for (let i = 0; i < data.length; i += 32768) text += String.fromCharCode(...data.subarray(i, i + 32768));
        put(part, { name: file.name, data: btoa(text) });
      });
      return make('div', { className: 'gx-row', title: `Every ${name} of the game while the mod is on` }, make('span', { textContent: label }), make('div', { className: 'gx-values' }, pick, button, clear));
    });
  }

  // --- Unified searchable stage selector (#gx-level-search + body-mounted #gx-level-menu -> hidden #world-level) ---
  let allStageGroups = null, menuItems = [], menuFocus = -1;
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const levelSelect = $('world-level'), levelSearch = $('gx-level-search');
  const levelMenu = make('div', { id: 'gx-level-menu', className: 'gx-level-menu', hidden: true });
  document.body.append(levelMenu);
  const currentStageLabel = () => levelSelect?.selectedOptions?.[0]?.textContent || '';
  function snapshotLevels() {
    if (!levelSelect || !levelSelect.options.length) return;
    allStageGroups = [...levelSelect.children].map(el => el.tagName === 'OPTGROUP'
      ? { label: el.label, options: [...el.children].map(o => ({ value: o.value, text: o.textContent })) }
      : { label: null, options: [{ value: el.value, text: el.textContent }] });
    if (levelSearch && document.activeElement !== levelSearch) levelSearch.value = currentStageLabel();
  }
  function positionMenu() {
    if (!levelSearch) return;
    const rect = levelSearch.getBoundingClientRect();
    levelMenu.style.left = `${Math.max(8, Math.min(window.innerWidth - 348, rect.left))}px`;
    levelMenu.style.top = `${rect.bottom + 4}px`;
  }
  function pickStage(value) {
    if (!value || !levelSelect) return;
    levelMenu.hidden = true;
    if (levelSelect.value !== value) {
      levelSelect.value = value;
      levelSelect.dispatchEvent(new Event('change'));
    }
    levelSearch.value = currentStageLabel();
    levelSearch.blur();
  }
  function renderLevelMenu(query) {
    snapshotLevels();
    if (!allStageGroups) return;
    const q = norm(query.trim()), cur = levelSelect.value;
    levelMenu.replaceChildren();
    menuItems = [];
    for (const g of allStageGroups) {
      const hits = g.options.filter(o => !q || norm(`${g.label || ''} ${o.text} ${o.value}`).includes(q));
      if (!hits.length) continue;
      if (g.label) levelMenu.append(make('h4', { textContent: g.label }));
      for (const o of hits) {
        const btn = make('button', { type: 'button', className: `gx-level-item${o.value === cur ? ' active' : ''}`, textContent: o.text });
        btn.addEventListener('mousedown', event => { event.preventDefault(); pickStage(o.value); });
        levelMenu.append(btn);
        menuItems.push({ btn, value: o.value });
      }
    }
    menuFocus = menuItems.length ? (q ? 0 : Math.max(0, menuItems.findIndex(x => x.value === cur))) : -1;
    if (!menuItems.length) levelMenu.append(make('p', { className: 'helper', textContent: 'No matching stage' }));
    else highlightMenu(false);
    positionMenu();
    levelMenu.hidden = false;
  }
  function highlightMenu(scroll = true) {
    menuItems.forEach((x, i) => x.btn.classList.toggle('focus', i === menuFocus));
    if (scroll && menuItems[menuFocus]) menuItems[menuFocus].btn.scrollIntoView({ block: 'nearest' });
  }
  if (levelSearch && levelSelect) {
    new MutationObserver(() => snapshotLevels()).observe(levelSelect, { childList: true, subtree: true });
    const openAll = () => { levelSearch.select(); renderLevelMenu(''); };
    levelSearch.addEventListener('focus', openAll);
    levelSearch.addEventListener('click', event => { event.stopPropagation(); if (levelMenu.hidden) openAll(); });
    levelSearch.addEventListener('input', () => renderLevelMenu(levelSearch.value));
    levelSearch.addEventListener('blur', () => { setTimeout(() => { if (!levelMenu.matches(':hover')) { levelMenu.hidden = true; levelSearch.value = currentStageLabel(); } }, 150); });
    document.addEventListener('mousedown', event => { if (!levelMenu.hidden && event.target !== levelSearch && !levelMenu.contains(event.target)) { levelMenu.hidden = true; levelSearch.value = currentStageLabel(); } });
    levelSearch.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'ArrowDown') { event.preventDefault(); if (levelMenu.hidden) renderLevelMenu(''); else if (menuItems.length) { menuFocus = (menuFocus + 1) % menuItems.length; highlightMenu(); } }
      else if (event.key === 'ArrowUp') { event.preventDefault(); if (menuItems.length) { menuFocus = (menuFocus - 1 + menuItems.length) % menuItems.length; highlightMenu(); } }
      else if (event.key === 'Enter') { event.preventDefault(); if (menuItems[menuFocus]) pickStage(menuItems[menuFocus].value); }
      else if (event.key === 'Escape') { levelMenu.hidden = true; levelSearch.value = currentStageLabel(); levelSearch.blur(); }
    });
    levelSelect.addEventListener('change', () => { if (document.activeElement !== levelSearch) levelSearch.value = currentStageLabel(); });
    window.addEventListener('resize', () => { if (!levelMenu.hidden) positionMenu(); });
  }

  // --- Stage options + Global & Per-game Settings (#gx-settings dialog + #gx-stage-opts) ---
  const DEFAULT_LIVES = { galaxy: 4, galaxy2: 4, sunshine: 4, sm64: 4, sm64ds: 4 }[window.sms.game] || 4;
  let skiesList = null, skiesLoading = false;
  function buildStageRows(project) {
    const rows = [];
    if (skiesList?.length) {
      const sel = make('select', { className: project.sky ? 'gx-changed' : '' }, new Option('As the stage has it', ''), ...skiesList.map(s => new Option(s.label, s.id)));
      sel.value = project.sky ?? '';
      sel.addEventListener('change', () => editor().change('Stage sky', () => { if (sel.value === '') delete editor().project.sky; else editor().project.sky = sel.value; }));
      rows.push(make('label', { className: 'gx-row', title: 'Swap the stage\'s skybox / background' }, make('span', { textContent: 'Sky / background' }), sel));
    } else if (window.sms.game === 'sunshine') {
      rows.push(make('p', { className: 'helper', textContent: 'In Sunshine, stage lighting/sky is changed via Sun (Morning / Noon / Afternoon / Evening) in the Stage panel.' }));
    }
    const livesInput = make('input', { type: 'text', inputMode: 'numeric', value: project.lives ? String(project.lives) : '', placeholder: `${DEFAULT_LIVES} (default)`, className: project.lives ? 'gx-changed' : '' });
    livesInput.addEventListener('keydown', event => event.stopPropagation());
    livesInput.addEventListener('change', () => {
      const raw = livesInput.value.trim();
      if (!raw) { editor().change('Starting lives', () => { delete editor().project.lives; }); return; }
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 99) { editor().flash('Lives must be a whole number from 1 to 99.', true); livesInput.value = project.lives ? String(project.lives) : ''; return; }
      editor().change('Starting lives', () => { if (n === DEFAULT_LIVES) delete editor().project.lives; else editor().project.lives = n; });
      if ((galaxy || window.sms.game === 'sm64') && liveOn) sendLiveCmd(`lives ${n}`);
    });
    rows.push(make('label', { className: 'gx-row', title: `Starting lives for this stage (default: ${DEFAULT_LIVES})` }, make('span', { textContent: 'Starting lives' }), livesInput));
    const retryCheck = make('input', { type: 'checkbox', checked: Boolean(project.retry) });
    retryCheck.addEventListener('change', () => editor().change('Retry on Game Over', () => { if (retryCheck.checked) editor().project.retry = true; else delete editor().project.retry; }));
    if (window.sms.game !== 'galaxy2') rows.push(make('label', { className: 'world-check', title: 'When you run out of lives, return straight to this stage with fresh lives' }, retryCheck, make('span', { textContent: 'Return to stage on Game Over' })));
    if (galaxy) {
      const introCheck = make('input', { type: 'checkbox', checked: Boolean(project.skipIntro) });
      introCheck.addEventListener('change', () => editor().change('Skip the introduction', () => { if (introCheck.checked) editor().project.skipIntro = true; else delete editor().project.skipIntro; }));
      rows.push(make('label', { className: 'world-check', title: 'The stage begins at once, as when you try again: no flight of the camera, no arrival of the player' }, introCheck, make('span', { textContent: 'Skip the introduction of the stage' })));
    }
    if (window.sms.game === 'sm64' || window.sms.game === 'sm64ds') {
      const capsCheck = make('input', { type: 'checkbox', checked: Boolean(project.unlockCaps) });
      capsCheck.addEventListener('change', () => editor().change('Unlock power-up boxes', () => { if (capsCheck.checked) editor().project.unlockCaps = true; else delete editor().project.unlockCaps; }));
      rows.push(make('label', { className: 'world-check', title: window.sms.game === 'sm64' ? 'Unlock Wing, Metal, and Vanish Cap boxes (all 3 cap switches pressed)' : 'Unlock Red ? power-up blocks (Red Switch pressed)' }, capsCheck, make('span', { textContent: window.sms.game === 'sm64' ? 'Unlock power-up boxes (Wing / Metal / Vanish Caps)' : 'Unlock red ? power-up boxes (Red Switch)' })));
    }
    return rows;
  }
  function renderStageOpts() {
    snapshotLevels();
    const box = $('gx-stage-opts'), project = editor()?.project;
    if (!box || !project) return;
    if (!skiesList && !skiesLoading) {
      skiesLoading = true;
      window.sms.ask('skies').then(list => { skiesList = list || []; renderStageOpts(); }).catch(() => { skiesList = []; });
    }
    box.replaceChildren(make('h3', { textContent: 'Stage rules & background' }), ...buildStageRows(project));
  }

  $('gx-settings')?.addEventListener('click', async () => {
    openDialog('Stage & Settings', 'Stage background, lives, FPS, volume…');
    search.hidden = true;
    const [skies, prefs] = await Promise.all([
      skiesList ? Promise.resolve(skiesList) : window.sms.ask('skies').catch(() => []),
      window.sms.ask('prefs').catch(() => ({ retryDefault: false, galaxy2: { volume: 100 }, lives: { galaxy: 4, galaxy2: 4, sunshine: 4, sm64: 4, sm64ds: 4 }, sunshine: { fps60: true, volume: 100 }, sm64: { volume: 100, resolution: '960x720' }, sm64ds: { volume: 100 } })),
    ]);
    skiesList = skies || [];
    let state = structuredClone(prefs), activeTab = 'stage';
    const save = async mutate => {
      mutate(state);
      try { state = { ...state, ...(await window.sms.ask('savePrefs', state)) }; editor().flash('Settings saved.'); }
      catch (err) { editor().flash(err.message || String(err), true); }
      draw();
    };
    const numRow = (label, value, min, max, onSet, tip = '') => {
      const inp = make('input', { type: 'number', min, max, value: String(value) });
      inp.addEventListener('keydown', e => e.stopPropagation());
      inp.addEventListener('change', () => { const v = Math.max(min, Math.min(max, Math.round(Number(inp.value) || min))); inp.value = String(v); onSet(v); });
      return make('label', { className: 'gx-row', title: tip }, make('span', { textContent: label }), inp);
    };
    const tabs = [
      ['stage', 'This stage'],
      ['global', 'Global defaults'],
      ['galaxy', 'Super Mario Galaxy'],
      ['galaxy2', 'Super Mario Galaxy 2'],
      ['sunshine', 'Super Mario Sunshine'],
      ['sm64', 'Super Mario 64'],
      ['sm64ds', 'Super Mario 64 DS'],
    ];
    const draw = () => {
      list.replaceChildren(...tabs.map(([id, label]) => {
        const b = make('button', { type: 'button', className: `gx-table${activeTab === id ? ' active' : ''}`, textContent: label });
        b.addEventListener('click', () => { activeTab = id; draw(); });
        return b;
      }));
      if (activeTab === 'stage') {
        const project = editor()?.project;
        main.replaceChildren(make('section', {}, make('h3', { textContent: 'This stage: background, lives & Game Over' }),
          ...(project ? buildStageRows(project) : [make('p', { className: 'helper', textContent: 'Open a stage first.' })])));
      } else if (activeTab === 'global') {
        const retry = make('input', { type: 'checkbox', checked: Boolean(state.retryDefault) });
        retry.addEventListener('change', () => save(s => { s.retryDefault = retry.checked; }));
        main.replaceChildren(make('section', {}, make('h3', { textContent: 'Global defaults (all games)' }),
          make('label', { className: 'world-check' }, retry, make('span', { textContent: 'Return to stage on Game Over by default' })),
          make('p', { className: 'helper', textContent: 'Saved in .local/settings.json. Applies to Play unless overridden in This stage.' })));
      } else if (activeTab === 'galaxy') {
        main.replaceChildren(make('section', {}, make('h3', { textContent: 'Super Mario Galaxy (Nebula)' }),
          numRow('Default starting lives', state.lives.galaxy, 1, 99, v => save(s => { s.lives.galaxy = v; })),
          make('p', { className: 'helper', textContent: 'Nebula runs natively at 60 FPS; audio volume and display options are configured in Nebula itself.' })));
      } else if (activeTab === 'galaxy2') {
        main.replaceChildren(make('section', {}, make('h3', { textContent: 'Super Mario Galaxy 2 (Dolphin)' }),
          numRow('Audio volume (%)', state.galaxy2?.volume ?? 100, 0, 100, v => save(s => { s.galaxy2 = { ...s.galaxy2, volume: v }; }), 'Dolphin.ini [DSP]'),
          numRow('Default starting lives', state.lives.galaxy2 ?? 4, 1, 99, v => save(s => { s.lives.galaxy2 = v; })),
          make('p', { className: 'helper', textContent: 'The game itself runs in Dolphin at 60 FPS, with your own disc (galaxy2Disc in .local/settings.json) and your Wii Remote settings.' })));
      } else if (activeTab === 'sunshine') {
        const eng = make('select', {}, new Option('Native PC port (sms.exe — 60/120 FPS, HD)', 'native'), new Option('Dolphin Emulator (Gecko 60 FPS)', 'dolphin'));
        eng.value = state.sunshine.engine || 'native';
        eng.addEventListener('change', () => save(s => { s.sunshine.engine = eng.value; }));
        const fr = make('select', {}, new Option('30 FPS', '30'), new Option('60 FPS', '60'), new Option('120 FPS', '120'));
        fr.value = String(state.sunshine.frameRate || 60);
        fr.addEventListener('change', () => save(s => { s.sunshine.frameRate = Number(fr.value); s.sunshine.fps60 = Number(fr.value) >= 60; }));
        main.replaceChildren(make('section', {}, make('h3', { textContent: 'Super Mario Sunshine (Native PC port / Dolphin)' }),
          make('label', { className: 'gx-row' }, make('span', { textContent: 'Play engine' }), eng),
          make('label', { className: 'gx-row' }, make('span', { textContent: 'Frame rate' }), fr),
          numRow('Audio volume (%)', state.sunshine.volume, 0, 100, v => save(s => { s.sunshine.volume = v; }), 'Passed to sms.exe / Dolphin.ini [DSP]'),
          numRow('Default starting lives', state.lives.sunshine, 1, 99, v => save(s => { s.lives.sunshine = v; }))));
      } else if (activeTab === 'sm64') {
        const eng = make('select', {}, new Option('sm64coopdx (60+ FPS native PC port)', 'coopdx'), new Option('Mupen64Plus (N64 ROM — full .glb/.obj & ROM edits)', 'mupen64plus'));
        eng.value = state.sm64.engine || 'coopdx';
        eng.addEventListener('change', () => save(s => { s.sm64.engine = eng.value; }));
        const res = make('select', {}, ...['640x480', '960x720', '1280x960', '1920x1440'].map(r => new Option(r, r)));
        res.value = state.sm64.resolution || '960x720';
        res.addEventListener('change', () => save(s => { s.sm64.resolution = res.value; }));
        main.replaceChildren(make('section', {}, make('h3', { textContent: 'Super Mario 64 (sm64coopdx / Mupen64Plus)' }),
          make('label', { className: 'gx-row' }, make('span', { textContent: 'Play engine' }), eng),
          make('label', { className: 'gx-row' }, make('span', { textContent: 'Window resolution' }), res),
          numRow('Audio volume (%)', state.sm64.volume, 0, 100, v => save(s => { s.sm64.volume = v; }), 'Passed to sm64coopdx / Mupen64Plus'),
          numRow('Default starting lives', state.lives.sm64, 1, 99, v => save(s => { s.lives.sm64 = v; })),
          make('p', { className: 'helper', textContent: 'sm64coopdx runs natively at 60+ FPS via Lua mod (warp, start, moved/removed/added objects, cap switches, jump/gravity/run physics, lives & retry). Switch to Mupen64Plus for ROM-level edits, custom .glb/.obj models, or skybox/music/text patches.' })));
      } else if (activeTab === 'sm64ds') {
        const eng = make('select', {},
          new Option('melonDS Emulator (60 FPS, full ROM edits — recommended)', 'melonds'),
          new Option('Native PC Port (Tango — experimental, 30 Hz)', 'native'));
        eng.value = state.sm64ds.engine || 'melonds';
        eng.addEventListener('change', () => save(s => { s.sm64ds.engine = eng.value; }));
        const rend = make('select', {},
          new Option('Software Threaded (1x, guaranteed 60 FPS)', '0'),
          new Option('OpenGL Compute (HD upscaling, recommended for HD)', '2'),
          new Option('OpenGL Classic (HD upscaling)', '1'));
        rend.value = String(state.sm64ds.renderer ?? 0);
        rend.addEventListener('change', () => save(s => { s.sm64ds.renderer = Number(rend.value); }));
        const sc = make('select', {}, ...[1, 2, 3, 4, 6, 8].map(n => new Option(`${n}x (${256 * n}×${192 * n})`, String(n))));
        sc.value = String(state.sm64ds.scale ?? 3);
        sc.disabled = Number(state.sm64ds.renderer ?? 0) === 0;
        sc.addEventListener('change', () => save(s => { s.sm64ds.scale = Number(sc.value); }));
        const bp = make('input', { type: 'checkbox', checked: Boolean(state.sm64ds.betterPolygons), disabled: Number(state.sm64ds.renderer ?? 0) === 0 });
        bp.addEventListener('change', () => save(s => { s.sm64ds.betterPolygons = bp.checked; }));
        const sf = make('input', { type: 'checkbox', checked: Boolean(state.sm64ds.screenFilter) });
        sf.addEventListener('change', () => save(s => { s.sm64ds.screenFilter = sf.checked; }));
        const l60 = make('input', { type: 'checkbox', checked: Boolean(state.sm64ds.logic60) });
        l60.addEventListener('change', () => save(s => { s.sm64ds.logic60 = l60.checked; }));
        main.replaceChildren(make('section', {}, make('h3', { textContent: 'Super Mario 64 DS (Native PC Port / melonDS)' }),
          make('label', { className: 'gx-row', title: 'Native PC Port runs at 60+ FPS in HD widescreen with analog stick; switch to melonDS for added objects, custom physics, or ROM patches' }, make('span', { textContent: 'Play engine' }), eng),
          make('label', { className: 'world-check', title: 'Native PC Port v1.3.9 only: the game itself runs 60 times a second instead of 30, changed in memory at Play. Mario, the camera, coins and stars move at 60; enemies, bosses and platforms keep their right speed at 30 positions a second' }, l60, make('span', { textContent: 'Real 60 Hz logic (PC port, prototype)' })),
          make('label', { className: 'gx-row', title: 'melonDS only: Software is 1x with guaranteed 60 FPS' }, make('span', { textContent: 'melonDS 3D Renderer' }), rend),
          make('label', { className: 'gx-row', title: 'melonDS only: internal 3D resolution multiplier' }, make('span', { textContent: 'melonDS Resolution scale' }), sc),
          make('label', { className: 'world-check', title: 'melonDS only: improves polygon splitting in OpenGL modes' }, bp, make('span', { textContent: 'Better polygons (melonDS OpenGL)' })),
          make('label', { className: 'world-check', title: 'melonDS only: bilinear smoothing on the DS screen' }, sf, make('span', { textContent: 'Screen filter (melonDS)' })),
          numRow('melonDS ARM9 Overclock (%)', state.sm64ds.overclock ?? 300, 100, 1000, v => save(s => { s.sm64ds.overclock = Math.round(v / 10) * 10; }), 'melonDS-mp CPUOverclock'),
          numRow('Audio volume (%)', state.sm64ds.volume, 0, 100, v => save(s => { s.sm64ds.volume = v; }), 'Passed to walk_window.exe / melonDS.toml'),
          numRow('Default starting lives', state.lives.sm64ds, 1, 99, v => save(s => { s.lives.sm64ds = v; })),
          make('p', { className: 'helper', textContent: 'Native PC Port (Tango) applies moved/removed objects, start position, and Red Switch unlock directly to an isolated romdata.bin copy at 60+ FPS HD. Switch to melonDS for added objects or custom physics patches.' })));
      }
    };
    draw();
    dialog.addEventListener('close', () => { search.hidden = false; }, { once: true });
  });

  // --- Live Sync (Unity-style real-time tracking & live editing for all 4 games) ---
  let liveOn = false, liveSource = null, liveLastAt = 0, liveTimer = null;
  const liveBtn = $('gx-live'), liveDot = $('gx-live-dot'), liveCoords = $('gx-live-coords'), liveFollowWrap = $('gx-live-follow-wrap'), liveFollow = $('gx-live-follow'), liveTp = $('gx-live-tp');
  async function sendLiveCmd(cmd) {
    try {
      const res = await fetch('/api/live/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-level-editor': '1' }, body: JSON.stringify({ game: window.sms.game, cmd }) });
      return res.ok ? await res.json() : null;
    } catch (_) { return null; }
  }
  function setLive(on) {
    liveOn = Boolean(on);
    liveBtn?.classList.toggle('gx-live-on', liveOn);
    if (liveFollowWrap) liveFollowWrap.hidden = !liveOn;
    if (liveCoords) { liveCoords.hidden = !liveOn; liveCoords.textContent = liveOn ? 'waiting for game…' : ''; }
    if (liveTp) liveTp.hidden = !liveOn;
    if (!liveOn) {
      liveSource?.close(); liveSource = null;
      if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
      liveDot?.classList.remove('connected');
      editor()?.livePose(null, false);
      return;
    }
    liveSource = new EventSource(`/api/live/stream?game=${encodeURIComponent(window.sms.game)}`);
    liveSource.onmessage = ev => {
      try {
        const pose = JSON.parse(ev.data);
        liveLastAt = Date.now();
        liveDot?.classList.add('connected');
        if (liveCoords && pose.position) liveCoords.textContent = pose.position.map(v => Math.round(v)).join(', ');
        editor()?.livePose(pose, Boolean(liveFollow?.checked));
      } catch (_) {}
    };
    liveTimer = setInterval(() => {
      if (Date.now() - liveLastAt > 3000) {
        liveDot?.classList.remove('connected');
        if (liveCoords) liveCoords.textContent = 'waiting for game…';
      }
    }, 1000);
    editor()?.flash('Live Sync enabled: play the stage to track Mario in real time.');
  }
  liveBtn?.addEventListener('click', () => setLive(!liveOn));
  liveTp?.addEventListener('click', async () => {
    const target = editor()?.selected?.transform?.position || editor()?.level?.start?.position;
    if (!target) { editor()?.flash('Select an object first to teleport Mario there.', true); return; }
    const out = await sendLiveCmd(`tp ${target[0].toFixed(2)} ${target[1].toFixed(2)} ${target[2].toFixed(2)}`);
    editor()?.flash(out?.ok ? `Teleported Mario to (${target.map(Math.round).join(', ')}).` : (out?.note || 'Game not connected for teleport.'), !out?.ok);
  });

  // SM64: import a .glb or .obj model and place it as an object with solid ground.
  $('gx-own-model')?.addEventListener('click', async () => {
    if (!editor()?.level) return;
    editor().flash('Reading the model…');
    let imported;
    try { imported = await window.sms.pickOwnModel(); } catch (error) { editor().flash(error.message || String(error), true); return; }
    if (!imported) return;
    const { id, model } = imported, base = editor().selected?.transform?.position || editor().level.start?.position || [0, 0, 0];
    const uid = `own-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    editor().change('Add a model', () => {
      editor().project.added.push({
        uid, key: `own:${id}`, source: { scene: editor().project.base, id: `own|${id}`, fresh: true },
        type: 'OwnModel', variant: 'Model of your own', label: model.label, category: 'interactive',
        model: `own|${id}`, note: 'Display list and solid ground added to the course.',
        transform: { position: base.map(Math.round), rotation: [0, 0, 0], scale: [1, 1, 1] },
      });
    });
    editor().choose([uid]);
    editor().flash(`Added ${model.label}. Move or rotate it, and adjust Solid / Size / Ground in Properties.`);
  });

  let liveDragTimer = null, liveDragPos = null;
  function liveDrag(pos) {
    if (!liveOn || !pos) return;
    liveDragPos = pos;
    if (liveCoords) liveCoords.textContent = pos.map(v => Math.round(v)).join(', ');
    if (liveDragTimer) return;
    liveDragTimer = setTimeout(() => {
      liveDragTimer = null;
      if (liveDragPos) sendLiveCmd(`tp ${liveDragPos[0].toFixed(2)} ${liveDragPos[1].toFixed(2)} ${liveDragPos[2].toFixed(2)}`);
    }, 35);
  }

  // Live SM64 object dragging: tracks last synced position per object ID so continuous drags stay locked onto it.
  const lastLiveObjPos = new Map();
  let liveObjTimer = null, pendingObjMove = null;
  function liveMoveObject(object, transform) {
    if (!liveOn || window.sms.game !== 'sm64' || !object || object.id === '__live_mario__' || !transform?.position) return;
    const orig = lastLiveObjPos.get(object.id) || object.transform?.position;
    if (!orig) return;
    pendingObjMove = { id: object.id, orig: [...orig], next: [...transform.position] };
    if (liveObjTimer) return;
    liveObjTimer = setTimeout(async () => {
      liveObjTimer = null;
      const mv = pendingObjMove; pendingObjMove = null;
      if (!mv) return;
      const res = await sendLiveCmd(`moveobj ${mv.orig.map(v => v.toFixed(1)).join(' ')} ${mv.next.map(v => v.toFixed(1)).join(' ')}`);
      if (res?.ok) lastLiveObjPos.set(mv.id, mv.next);
    }, 40);
  }

  // --- Prefabs / Obstacle Templates dialog ---
  $('gx-prefabs')?.addEventListener('click', async () => {
    openDialog('Prefabs', 'Saved obstacle groups…');
    search.hidden = true;
    const draw = async () => {
      let items = [];
      try { items = await window.sms.ask('prefabs'); } catch (err) { main.replaceChildren(make('p', { className: 'gx-error', textContent: err.message })); return; }
      const selIds = editor()?.selection || [];
      const saveBtn = make('button', { type: 'button', className: 'gx-table', textContent: `Save selection (${selIds.length}) as prefab…`, disabled: !selIds.length });
      saveBtn.addEventListener('click', async () => {
        const name = window.prompt('Prefab name:');
        if (!name?.trim()) return;
        const all = new Map(editor().objects().map(o => [o.id, o]));
        const selectedItems = selIds.map(id => all.get(id)).filter(o => o && !o.flyIn && !o.piece && o.id !== '__live_mario__').map(o => ({
          id: o.added ? o.source?.id : o.id,
          source: o.added ? o.source : { id: o.id, fresh: true },
          type: o.type, label: o.label, category: o.category, key: o.key, model: o.model, note: o.note,
          layer: o.layer, table: o.table, values: o.added ? o.values : editor().project.edits?.[o.id]?.values,
          transform: o.transform,
        }));
        try {
          await window.sms.ask('savePrefab', name.trim(), selectedItems);
          editor().flash(`Saved prefab "${name.trim()}" (${selectedItems.length} objects).`);
          draw();
        } catch (err) { editor().flash(err.message || String(err), true); }
      });
      list.replaceChildren(saveBtn, make('p', { className: 'helper', textContent: 'Select objects in 3D, save them as a prefab, and place them in any stage of this game.' }));
      if (!items.length) {
        main.replaceChildren(make('p', { className: 'helper', textContent: 'No saved prefabs yet for this game.' }));
        return;
      }
      main.replaceChildren(...items.map(pf => {
        const placeBtn = make('button', { type: 'button', className: 'subtle', textContent: 'Place here' });
        placeBtn.addEventListener('click', () => {
          const anchor = editor().selected?.transform?.position || editor().level?.start?.position || [0, 0, 0];
          const stamp = Date.now().toString(36);
          const newObjs = (pf.items || []).map((it, i) => ({
            uid: `prefab-${stamp}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            key: it.key || it.type, source: { ...it.source, fresh: true },
            type: it.type, variant: `Prefab: ${pf.name}`, label: it.label || it.type, category: it.category || 'interactive',
            model: it.model || null, note: it.note || '',
            ...(it.values && { values: { ...it.values } }), ...(it.layer && { layer: it.layer }), ...(it.table && { table: it.table }),
            transform: { position: [0, 1, 2].map(k => Math.round((anchor[k] + (it.offset?.[k] || 0)) * 100) / 100), rotation: [...(it.rotation || [0, 0, 0])], scale: [...(it.scale || [1, 1, 1])] },
          }));
          editor().change('Place prefab', () => { editor().project.added.push(...newObjs); });
          editor().choose(newObjs.map(o => o.uid));
          editor().flash(`Placed prefab "${pf.name}" (${newObjs.length} objects).`);
          dialog.close();
        });
        const delBtn = make('button', { type: 'button', className: 'subtle', textContent: 'Delete' });
        delBtn.addEventListener('click', async () => {
          if (!window.confirm(`Delete prefab "${pf.name}"?`)) return;
          await window.sms.ask('deletePrefab', pf.file);
          draw();
        });
        return make('div', { className: 'gx-row' }, make('span', {}, make('strong', { textContent: pf.name }), make('small', { textContent: ` · ${pf.count} object${pf.count === 1 ? '' : 's'}` })), make('div', { className: 'gx-values' }, placeBtn, delBtn));
      }));
    };
    await draw();
    dialog.addEventListener('close', () => { search.hidden = false; }, { once: true });
  });

  // --- Send to orbit-rl-lab ---
  $('gx-orbit')?.addEventListener('click', async () => {
    const btn = $('gx-orbit');
    if (!editor()?.project?.base) return;
    btn.disabled = true;
    editor().flash('Saving and sending stage to orbit-rl-lab…');
    try {
      const res = await window.sms.ask('sendToOrbit', editor().project);
      if (res.file) editor().project.file = res.file;
      const extra = res.notes?.length ? ` (${res.notes.join(' · ')})` : '';
      editor().flash(`Sent to Orbit: ${res.orbitLevel}${extra}`);
    } catch (err) {
      editor().flash(err.message || String(err), true);
    } finally { btn.disabled = false; }
  });

  // --- Pre-Play Validator dialog ---
  $('gx-validate')?.addEventListener('click', async () => {
    openDialog('Stage validator', 'Checking stage…');
    search.hidden = true;
    list.replaceChildren(make('p', { className: 'helper', textContent: 'Checks orphan switches, missing rail references, gravity volume coverage, coordinate limits, and model/overlay banks.' }));
    try {
      const report = await window.sms.ask('validate', editor().project);
      const all = [...report.errors, ...report.warnings, ...report.info];
      const badge = make('h3', { textContent: report.ok ? `OK — 0 errors, ${report.warnings.length} warning(s), ${report.info.length} info` : `${report.errors.length} error(s), ${report.warnings.length} warning(s), ${report.info.length} info` });
      if (!all.length) main.replaceChildren(badge, make('p', { className: 'helper', textContent: 'No issues detected.' }));
      else main.replaceChildren(badge, ...all.map(item => {
        const row = make('div', { className: `gx-change${item.severity === 'error' ? ' gx-error' : ''}` }, make('strong', { textContent: item.severity.toUpperCase() }), make('span', { textContent: ` ${item.message}` }));
        if (item.objectId) {
          row.style.cursor = 'pointer';
          row.title = 'Click to select this object';
          row.addEventListener('click', () => { editor().choose([item.objectId]); dialog.close(); });
        }
        return row;
      }));
    } catch (err) { main.replaceChildren(make('p', { className: 'gx-error', textContent: err.message || String(err) })); }
    dialog.addEventListener('close', () => { search.hidden = false; }, { once: true });
  });

  // --- Multi-stage Pack Export dialog ---
  $('gx-export-pack')?.addEventListener('click', async () => {
    openDialog('Export pack (multi-stage)', 'Select saved stages…');
    search.hidden = true;
    let saved = [];
    try { saved = await window.sms.ask('projects'); } catch (err) { main.replaceChildren(make('p', { className: 'gx-error', textContent: err.message })); return; }
    if (!saved.length) {
      list.replaceChildren();
      main.replaceChildren(make('p', { className: 'helper', textContent: 'Save at least one stage first (Ctrl+S), then export multiple saved stages as one pack.' }));
      dialog.addEventListener('close', () => { search.hidden = false; }, { once: true });
      return;
    }
    const chosen = new Set(saved.map(s => s.file));
    const nameInp = make('input', { value: `${window.sms.game}-pack`, placeholder: 'Pack name' });
    nameInp.addEventListener('keydown', e => e.stopPropagation());
    const expBtn = make('button', { type: 'button', className: 'gx-table', textContent: 'Export pack' });
    expBtn.addEventListener('click', async () => {
      if (!chosen.size) { editor().flash('Check at least one stage.', true); return; }
      expBtn.disabled = true;
      try {
        const res = await window.sms.ask('exportPack', [...chosen], nameInp.value.trim() || `${window.sms.game}-pack`, 'default');
        editor().flash(res.message || `Exported pack to ${res.folder}`);
        dialog.close();
      } catch (err) { editor().flash(err.message || String(err), true); expBtn.disabled = false; }
    });
    list.replaceChildren(make('label', { className: 'gx-row' }, make('span', { textContent: 'Pack name' }), nameInp), expBtn);
    main.replaceChildren(make('h3', { textContent: `Saved ${window.sms.game} stages (${saved.length})` }), ...saved.map(s => {
      const cb = make('input', { type: 'checkbox', checked: true });
      cb.addEventListener('change', () => { if (cb.checked) chosen.add(s.file); else chosen.delete(s.file); });
      return make('label', { className: 'world-check' }, cb, make('span', { textContent: `${s.name} (${s.base})` }));
    }));
    dialog.addEventListener('close', () => { search.hidden = false; }, { once: true });
  });

  function syncLiveMode(modes) {
    if (!liveOn) return;
    const plat = Number(modes?.platform ?? 1), enemy = Number(modes?.enemy ?? 1), grav = Number(modes?.gravity ?? 1), jump = Number(modes?.jump ?? 1), run = Number(modes?.run ?? 1);
    if (galaxy) {
      sendLiveCmd(`pace ${plat.toFixed(3)}`);
      if (grav !== 1) sendLiveCmd(`number mGravityJumping 0 ${(0.72 * grav).toFixed(6)}`);
      if (jump !== 1) sendLiveCmd(`number mJumpHeight 0 ${(21.0 * jump).toFixed(6)}`);
      if (run !== 1) sendLiveCmd(`number mWalkSpeed 0 ${(13.0 * run).toFixed(6)}`);
    } else if (window.sms.game === 'sm64') {
      sendLiveCmd(`sm64phys ${jump.toFixed(4)} ${grav.toFixed(4)} ${run.toFixed(4)}`);
      sendLiveCmd(`pace ${plat.toFixed(3)} ${enemy.toFixed(3)} -1`);
    } else if (window.sms.game === 'sm64ds') {
      sendLiveCmd(`dsphys groundPace ${plat}`);
      sendLiveCmd(`dsphys enemyPace ${enemy}`);
      sendLiveCmd(`dsphys jump ${(42 * jump).toFixed(2)}`);
      sendLiveCmd(`dsphys runMario ${(36 * run).toFixed(2)}`);
    }
  }

  window.smsGalaxy = { plain, hides, standing, carried, inspect, liveDrag, liveMoveObject, syncLiveMode, refreshLines, star: () => star };
})();
