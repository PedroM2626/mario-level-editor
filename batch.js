'use strict';
// Batch generator for RL experiments and progressive curricula.
// API: generateBatch({ input, outDir, kind, count, seedPrefix, level, what, curriculumMode, from, to, exportStageFiles, lib, config })
// CLI: node batch.js LEVEL.json OUT_DIR [--kind=random|curriculum] [--count=20] [--prefix=seed] [--level=light] [--what=platforms,spins,direction] [--mode=platforms] [--from=1.0] [--to=2.5] [--projects-only]
const fs = require('fs'), path = require('path');
const challenge = require('./challenge');

function lerp(a, b, t) {
  return Math.round((a + (b - a) * t) * 1000) / 1000;
}

function generateBatch({
  input,
  outDir,
  kind = 'random',
  count = 10,
  seedPrefix = 'rl',
  level = 'light',
  what = ['platforms', 'spins', 'direction'],
  curriculumMode = 'platforms',
  from = 1.0,
  to = 2.5,
  exportStageFiles = false,
  lib = null,
  config = null,
} = {}) {
  if (!input || input.format !== 'sms-world') throw new Error('Input must be a valid level editor project JSON.');
  const game = input.game || 'sunshine';
  const n = Math.max(1, Math.min(200, Math.round(Number(count) || 10)));
  const prefix = String(seedPrefix || 'rl').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'rl';
  const modeList = String(curriculumMode || 'platforms').split(',').map(s => s.trim()).filter(Boolean);
  const whatList = Array.isArray(what) ? what : String(what || '').split(',').map(s => s.trim()).filter(Boolean);
  const vFrom = Number.isFinite(Number(from)) ? Number(from) : 1.0;
  const vTo = Number.isFinite(Number(to)) ? Number(to) : 2.5;

  fs.mkdirSync(outDir, { recursive: true });
  const variants = [];

  let stageDataWriter = null;
  if (exportStageFiles) stageDataWriter = require('./stage-data').write;

  for (let i = 0; i < n; i++) {
    const idx = String(i + 1).padStart(3, '0');
    const id = kind === 'curriculum' ? `step-${idx}` : `${prefix}-${idx}`;
    const vDir = path.join(outDir, id);
    fs.mkdirSync(vDir, { recursive: true });

    let nextChallenge;
    let params;
    if (kind === 'curriculum') {
      const t = n === 1 ? 0 : i / (n - 1);
      const val = lerp(vFrom, vTo, t);
      const modes = { ...(input.challenge?.modes || {}) };
      for (const m of modeList) modes[m] = val;
      nextChallenge = challenge.clean({ ...(input.challenge || {}), modes });
      params = { step: i, total: n, t: Math.round(t * 1000) / 1000, modes: Object.fromEntries(modeList.map(m => [m, val])) };
    } else {
      const seed = `${prefix}-${idx}`;
      nextChallenge = challenge.clean({
        ...(input.challenge || {}),
        random: { seed, level: ['light', 'hard', 'chaos'].includes(level) ? level : 'light', what: whatList.length ? whatList : ['platforms', 'spins', 'direction'] },
      });
      params = { seed, level: nextChallenge.random.level, what: nextChallenge.random.what };
    }

    const baseProject = { ...input, name: `${input.name || input.base} [${id}]`, challenge: nextChallenge };
    let appliedChanges = 0;
    let finalProject = baseProject;
    if (lib) {
      const res = challenge.apply(baseProject, lib);
      finalProject = res.project;
      appliedChanges = res.changes?.length || 0;
    }

    const projectFile = path.join(vDir, 'project.json');
    fs.writeFileSync(projectFile, JSON.stringify(finalProject, null, 2));

    let stageFiles = [];
    if (exportStageFiles && stageDataWriter && config) {
      const out = stageDataWriter(baseProject, vDir, config);
      stageFiles = out.files || [];
    }

    variants.push({
      id,
      folder: id,
      projectFile: `${id}/project.json`,
      params,
      changes: appliedChanges,
      stageFiles,
    });
  }

  const manifest = {
    format: 'mle-rl-batch',
    version: 1,
    createdAt: new Date().toISOString(),
    game,
    base: input.base,
    name: input.name || input.base,
    kind,
    count: variants.length,
    variants,
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { outDir, manifestFile: path.join(outDir, 'manifest.json'), ...manifest };
}

function parseArgs(argv) {
  const pos = [], opts = {};
  for (const a of argv) {
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) opts[a.slice(2, eq)] = a.slice(eq + 1);
      else opts[a.slice(2)] = true;
    } else pos.push(a);
  }
  return { pos, opts };
}

if (require.main === module) {
  const { pos, opts } = parseArgs(process.argv.slice(2));
  const [levelFile, outDir] = pos;
  if (!levelFile || !outDir) {
    console.error('Usage: node batch.js LEVEL.json OUT_DIR [--kind=random|curriculum] [--count=20] [--prefix=rl] [--level=light] [--what=platforms,spins,direction] [--mode=platforms] [--from=1.0] [--to=2.5] [--projects-only]');
    process.exit(2);
  }
  try {
    const input = JSON.parse(fs.readFileSync(levelFile, 'utf8'));
    const server = require('./server');
    const config = server.settings();
    let lib = null;
    try { lib = server.createLibrary(config)(input.game || 'sunshine'); } catch (_) {}
    const res = generateBatch({
      input,
      outDir: path.resolve(outDir),
      kind: opts.kind === 'curriculum' ? 'curriculum' : 'random',
      count: opts.count ? Number(opts.count) : 20,
      seedPrefix: opts.prefix || 'rl',
      level: opts.level || 'light',
      what: opts.what || 'platforms,spins,direction',
      curriculumMode: opts.mode || 'platforms',
      from: opts.from !== undefined ? Number(opts.from) : 1.0,
      to: opts.to !== undefined ? Number(opts.to) : 2.5,
      exportStageFiles: !opts['projects-only'] && Boolean(lib),
      lib,
      config,
    });
    console.log(`Generated ${res.count} variants in ${res.outDir} (${res.manifestFile})`);
  } catch (err) {
    console.error(err.message || String(err));
    process.exit(1);
  }
}

module.exports = { generateBatch };
