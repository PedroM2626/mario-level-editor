// Modes for the whole stage, and the randomizer: what is chosen is kept in the level (`challenge`), apart from its edits.
// The server works it out (challenge.js) when the level is played, exported or listed here.
(() => {
  const $ = id => document.getElementById(id), dialog = $('gx-dialog'), list = $('gx-dialog-list'), main = $('gx-dialog-main'), editor = () => window.smsEditor;
  const make = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
  const READY = [
    ['Rush', 'Platforms and turning things three times as fast', { platforms: 3, spins: 3 }], ['Slow motion', 'Platforms and turning things at half speed', { platforms: 0.5, spins: 0.5 }],
    ['Backwards', 'Platforms and turning things go the other way', { reverse: true, reverseSpins: true }], ['Moon', 'Little gravity', { gravity: 0.5 }],
    ['Tiny platforms', 'Platforms at 60% of their size', { platformSize: 0.6 }], ['Crowded', 'Twice the enemies, faster', { moreEnemies: true, enemies: 1.5 }], ['Bare', 'No coins, mushrooms or hearts', { noCoins: true, noHelp: true }],
  ];
  const SEEDS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', newSeed = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), v => SEEDS[v % SEEDS.length]).join('');
  const chosen = () => structuredClone(editor().project.challenge || {});
  let offers = null, showing = 0;
  const quiet = node => { node.addEventListener('keydown', event => event.stopPropagation()); return node; };

  function put(change) {
    const next = chosen();
    next.modes ||= {};
    change(next);
    editor().change('Modes', () => { editor().project.challenge = next; });
    window.smsGalaxy?.syncLiveMode?.(next.modes || {});
    render();
    tell();
  }
  function button(text, title, act, className = 'subtle') { const node = make('button', { type: 'button', textContent: text, title, className }); node.addEventListener('click', () => { Promise.resolve().then(act).catch(error => editor().flash(error.message, true)); }); return node; }

  function modeRow(mode, now) {
    const none = !mode.count, tip = none ? 'Nothing in this stage for it' : `${mode.count} in this stage`;
    const check = make('input', { type: 'checkbox', checked: now !== undefined, disabled: none && now === undefined });
    check.addEventListener('change', () => put(c => { if (check.checked) c.modes[mode.id] = mode.on || mode.start; else delete c.modes[mode.id]; }));
    const row = make('div', { className: `gx-mode${none ? ' gx-none' : ''}`, title: tip }, make('label', { className: 'world-check' }, check, make('span', { textContent: mode.label }), make('small', { textContent: ` ${mode.count || 'none here'}` })));
    if (!mode.on && now !== undefined) {
      const { min, max } = offers.limit, slide = make('input', { type: 'range', min: Math.log2(min), max: Math.log2(max), step: 0.01, value: Math.log2(now) }), type = quiet(make('input', { value: String(now), inputMode: 'decimal' }));
      slide.addEventListener('input', () => { type.value = String(Math.round(2 ** slide.value * 20) / 20); });
      const save = () => { const v = Number(type.value.replace(',', '.')); if (!Number.isFinite(v) || v < min || v > max) { editor().flash(`Between ${min} and ${max} times.`, true); type.value = String(now); return; } put(c => { if (v === 1) delete c.modes[mode.id]; else c.modes[mode.id] = v; }); };
      slide.addEventListener('change', save); type.addEventListener('change', save);
      row.append(make('span', { className: 'gx-times' }, slide, type, '×'));
    }
    return row;
  }

  function render() {
    const now = chosen(), modes = now.modes || {}, random = now.random, groups = new Map(), at = main.scrollTop;
    for (const mode of offers.modes) (groups.get(mode.group) || groups.set(mode.group, []).get(mode.group)).push(mode);
    const set = change => put(c => { c.random = { seed: newSeed(), level: 'light', what: ['platforms', 'spins', 'direction'], ...c.random }; change(c.random); });
    const seed = quiet(make('input', { value: random?.seed || '', placeholder: 'off', spellcheck: false, maxLength: 40, id: 'gx-seed' }));
    seed.addEventListener('change', () => put(c => { if (seed.value.trim()) c.random = { level: 'light', what: ['platforms', 'spins', 'direction'], ...c.random, seed: seed.value.trim() }; else delete c.random; }));
    const level = make('select', { disabled: !random }, ...offers.levels.map(l => new Option(`${l.label}: ${l.range[0]}× to ${l.range[1]}×`, l.id)), new Option('Own range', 'own')), range = random?.range || offers.levels.find(l => l.id === (random?.level || 'light')).range;
    level.value = random?.range ? 'own' : random?.level || 'light';
    level.addEventListener('change', () => set(r => { if (level.value === 'own') r.range = [...range]; else { delete r.range; r.level = level.value; } }));
    const ends = random?.range ? [0, 1].map(k => { const node = quiet(make('input', { value: String(range[k]), className: 'gx-short' })); node.addEventListener('change', () => { const next = [...range]; next[k] = Number(node.value.replace(',', '.')); if (!next.every(v => v >= offers.limit.min && v <= offers.limit.max) || next[0] > next[1]) { editor().flash(`Two numbers between ${offers.limit.min} and ${offers.limit.max}, the smaller first.`, true); node.value = String(range[k]); return; } set(r => { r.range = next; }); }); return node; }) : [];
    const parts = offers.parts.map(part => {
      const check = make('input', { type: 'checkbox', checked: Boolean(random?.what.includes(part.id)), disabled: !random || !part.count });
      check.addEventListener('change', () => set(r => { r.what = r.what.filter(id => id !== part.id); if (check.checked) r.what.push(part.id); }));
      return make('label', { className: `world-check${part.count ? '' : ' gx-none'}`, title: part.count ? `${part.count} in this stage` : 'Nothing in this stage for it' }, check, make('span', { textContent: part.label }));
    });
    const rules = Object.values(now.rules || {}).reduce((n, r) => n + Object.keys(r).length, 0), locked = now.locked?.length || 0;
    main.replaceChildren(
      make('section', { className: 'gx-random' }, make('h3', { textContent: 'Randomizer' }),
        make('div', { className: 'gx-line' }, make('label', {}, make('span', { textContent: 'Seed ' }), seed), button(random ? 'Roll again' : 'Roll', 'A new seed', () => set(r => { r.seed = newSeed(); }), ''), level, ...ends, ...random ? [button('Turn off', 'No randomizer', () => put(c => { delete c.random; }))] : []),
        make('div', { className: 'gx-parts' }, ...parts),
        make('p', { className: 'helper', textContent: 'The same seed and choices always give the same stage. The start, stars and keys are never rolled. A rolled stage may be impossible to finish: Light is the safest.' }),
        ...rules || locked ? [make('p', { className: 'helper', textContent: `${rules} properties roll between numbers of their own (⚄ beside a property); ${locked} objects are left out.` })] : []),
      ...[...groups].map(([group, items]) => make('section', {}, make('h3', { textContent: group }), ...items.map(m => modeRow(m, modes[m.id])))),
      make('section', { id: 'gx-changes' }));
    main.scrollTop = at;
  }

  // What all of it does to this stage, as the server will work it in.
  async function tell() {
    const mine = ++showing, box = () => $('gx-changes');
    if (!editor().project.challenge) return;
    try {
      const { changes } = await window.sms.ask('challenge', editor().project);
      if (mine !== showing || !box()) return;
      const round = v => typeof v === 'number' ? Math.round(v * 100) / 100 : v;
      box().replaceChildren(make('h3', { textContent: `What it changes (${changes.length})` }), ...changes.slice(0, 300).map(c => make('div', { className: 'gx-change' }, make('span', { textContent: c.name }), make('span', { textContent: c.what === 'direction' ? 'goes the other way' : `${c.what}: ${round(c.from)} → ${round(c.to)}` }))),
        ...changes.length > 300 ? [make('p', { className: 'helper', textContent: `and ${changes.length - 300} more` })] : []);
    } catch (error) { if (mine === showing) box()?.replaceChildren(make('p', { className: 'gx-error', textContent: error.message })); }
  }

  async function keep() {
    const { project, changes } = await window.sms.ask('challenge', editor().project);
    if (!changes.length) throw new Error('There is nothing to keep: no mode or roll changes this stage.');
    editor().change('Keep modes', () => { const own = editor().project; for (const key of ['edits', 'added', 'physics', 'physics2']) if (project[key]) own[key] = project[key]; delete own.challenge; });
    editor().flash(`${changes.length} changes are now edits of this level: move and change them as you like.`);
    render(); tell();
  }
  async function useCode() {
    const text = window.prompt('Paste a challenge code:');
    if (!text) return;
    const { game, base, challenge } = await window.sms.ask('fromCode', text), project = editor().project;
    if (game !== window.sms.game) throw new Error('That code is for another game: choose the game on top first.');
    if (base !== project.base) throw new Error(`That code is for ${editor().levels.scenes[base]?.label || base}: open that stage first.`);
    editor().change('Challenge code', () => { editor().project.challenge = challenge; });
    render(); tell();
  }

  $('gx-challenge').addEventListener('click', async () => {
    $('gx-dialog-title').textContent = 'Modes and randomizer'; $('gx-dialog-search').hidden = true;
    main.replaceChildren(make('p', { className: 'helper', textContent: 'Looking at the stage…' })); list.replaceChildren(); dialog.showModal();
    list.append(make('p', { className: 'helper', textContent: 'A new challenge from a stage that is already there. It is worked in when you play or export, on top of your own edits, and turning it off brings the stage back.' }),
      make('h3', { textContent: 'Ready-made' }), ...READY.map(([name, title, modes]) => button(name, title, () => put(c => { c.modes = { ...c.modes, ...Object.fromEntries(Object.entries(modes).filter(([id]) => offers.modes.find(m => m.id === id).count)) }; }), 'gx-table')),
      make('h3', { textContent: 'Share' }), button('Copy the challenge code', 'The stage, its modes and seed: your own edits are not in it', async () => { const code = await window.sms.ask('code', editor().project); await navigator.clipboard.writeText(code).catch(() => window.prompt('The code:', code)); editor().flash('Challenge code copied. It has the modes and the randomizer, not your own edits.'); }, 'gx-table'),
      button('Use a code…', 'Of this same stage', useCode, 'gx-table'), make('h3', { textContent: 'More' }), button('Keep as edits of the level', 'Shows them in the 3D view, to change one by one', keep, 'gx-table'),
      button('Batch / RL Curriculum…', 'Export N seeded randomizer variants or a progressive curriculum with manifest.json', openBatch, 'gx-table'),
      button('Turn everything off', 'The level as you edited it', () => { editor().change('Modes off', () => { delete editor().project.challenge; }); window.smsGalaxy?.syncLiveMode?.({}); render(); }, 'gx-table'));
    try { offers = await window.sms.ask('offers', editor().project); render(); tell(); } catch (error) { main.replaceChildren(make('p', { className: 'gx-error', textContent: error.message })); }
  });

  function openBatch() {
    const kindSel = make('select', {}, new Option('Randomizer variants (seeded)', 'random'), new Option('Progressive RL curriculum', 'curriculum'));
    const countInp = quiet(make('input', { type: 'number', min: 1, max: 200, value: '10' }));
    const prefixInp = quiet(make('input', { value: 'rl' }));
    const levelSel = make('select', {}, new Option('Light', 'light'), new Option('Hard', 'hard'), new Option('Chaos', 'chaos'));
    const modeInp = quiet(make('input', { value: 'platforms', title: 'Comma-separated mode IDs (e.g. platforms,spins)' }));
    const fromInp = quiet(make('input', { value: '1.0', className: 'gx-short' }));
    const toInp = quiet(make('input', { value: '2.5', className: 'gx-short' }));
    const filesCheck = make('input', { type: 'checkbox', checked: false });
    const status = make('p', { className: 'helper', textContent: 'Exports project.json variants + manifest.json under .local/exports/batch-…/' });
    const runBtn = button('Generate batch', 'Create all variants now', async () => {
      runBtn.disabled = true;
      status.textContent = 'Generating…';
      try {
        const res = await window.sms.ask('batchExport', editor().project, {
          kind: kindSel.value,
          count: Number(countInp.value) || 10,
          seedPrefix: prefixInp.value.trim() || 'rl',
          level: levelSel.value,
          curriculumMode: modeInp.value.trim() || 'platforms',
          from: Number(fromInp.value) || 1.0,
          to: Number(toInp.value) || 2.5,
          exportStageFiles: filesCheck.checked,
        });
        status.textContent = `Generated ${res.count} variants in ${res.outDir}`;
        editor().flash(`Generated ${res.count} RL batch variants.`);
      } catch (err) {
        status.textContent = err.message || String(err);
        editor().flash(err.message || String(err), true);
      } finally { runBtn.disabled = false; }
    }, '');
    const drawForm = () => {
      const isCur = kindSel.value === 'curriculum';
      main.replaceChildren(
        make('section', {},
          make('h3', { textContent: 'Batch / RL Curriculum Generator' }),
          make('label', { className: 'gx-row' }, make('span', { textContent: 'Kind' }), kindSel),
          make('label', { className: 'gx-row' }, make('span', { textContent: 'Count (1–200)' }), countInp),
          ...(!isCur ? [
            make('label', { className: 'gx-row' }, make('span', { textContent: 'Seed prefix' }), prefixInp),
            make('label', { className: 'gx-row' }, make('span', { textContent: 'Intensity' }), levelSel),
          ] : [
            make('label', { className: 'gx-row' }, make('span', { textContent: 'Mode(s)' }), modeInp),
            make('label', { className: 'gx-row' }, make('span', { textContent: 'Range (from → to)' }), make('div', { className: 'gx-values' }, fromInp, '→', toInp)),
          ]),
          make('label', { className: 'world-check' }, filesCheck, make('span', { textContent: 'Also write native stage files (slower)' })),
          runBtn,
          status,
        ),
      );
    };
    kindSel.addEventListener('change', drawForm);
    drawForm();
  }
  dialog.addEventListener('close', () => { $('gx-dialog-search').hidden = false; });
})();
