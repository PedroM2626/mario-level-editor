'use strict';
// Models of the player's own (.glb or .obj). Their files are kept once in .local/own, under the hash of what is in
// them; a level names them by that hash, and a saved level has them inside so that it can go to another computer.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { matrix } = require('./formats');

const ID = /^[0-9a-f]{20}$/;
class Own {
  constructor({ folder, launcher }) { this.folder = folder; this.launcher = launcher; this.read_ = new Map(); }
  get models() { return require(path.join(this.launcher, 'src/world-model.js')); }
  get images() { return require(path.join(this.launcher, 'src/texture-image.js')); }
  file(id) { if (!ID.test(String(id))) throw new Error('That is not a model of this editor.'); return path.join(this.folder, id); }
  put(data) {
    const id = crypto.createHash('sha1').update(data).digest('hex').slice(0, 20), at = this.file(id);
    if (!fs.existsSync(at)) { fs.mkdirSync(this.folder, { recursive: true }); fs.writeFileSync(`${at}.new`, data); fs.renameSync(`${at}.new`, at); }
    return id;
  }
  get(id) { const at = this.file(id); if (!fs.existsSync(at)) throw new Error('A model of this level is missing: open the level from the file it was saved in.'); return fs.readFileSync(at); }

  // The files a level names, and the level with them inside or taken out of it.
  static named(project) { return [...new Set([...Object.values(project.ownModels || {}).flatMap(o => Object.values(o).map(p => p.id)), ...(project.added || []).map(a => /^own\|(\w+)$/.exec(a.source?.id)?.[1])].filter(Boolean))]; }
  pack(project) { const ids = Own.named(project); return ids.length ? { ...project, ownFiles: Object.fromEntries(ids.map(id => [id, this.get(id).toString('base64')])) } : project; }
  unpack(input) {
    const { ownFiles, ...project } = input;
    for (const [id, data] of Object.entries(ownFiles || {})) if (this.put(Buffer.from(String(data), 'base64')) !== id) throw new Error('A model in this level file is damaged.');
    return project;
  }

  glb(data, name) { return /\.obj$/i.test(name) ? require(path.join(this.launcher, 'src/obj-glb.js')).objToGlb(data.toString('utf8'), () => null) : data; }
  // The pictures inside a model, for the page to turn into plain ones: only a browser reads every kind.
  pictures(text, name) {
    const { Glb } = require(path.join(this.launcher, 'src/glb.js')), glb = new Glb(this.glb(Buffer.from(text, 'base64'), name));
    return (glb.json.images || []).map((_, i) => glb.image(i).bytes.toString('base64'));
  }
  // The model as the launcher keeps it: parts of one picture each. pictures: PNGs with sides that are powers of two.
  read(text, name, pictures = []) {
    const data = this.glb(Buffer.from(text, 'base64'), name), { Glb } = require(path.join(this.launcher, 'src/glb.js')), glb = new Glb(data), known = new Map((glb.json.images || []).map((_, i) => [glb.image(i).bytes.toString('base64'), pictures[i]]));
    const parts = this.models.readGlb(data, bytes => this.images.readPng(Buffer.from(known.get(Buffer.from(bytes).toString('base64')) || '', 'base64')));
    const label = path.basename(name, path.extname(name)).replace(/[_-]+/g, ' ').replace(/[^\w ()'.,-]+/g, '').trim().slice(0, 40) || 'My model';
    return this.models.encodeModel({ id: `model-${crypto.createHash('sha1').update(data).digest('hex').slice(0, 12)}`, label, ...parts });
  }
  // Triangles of a kept model: [{ picture, cutout, corners: [{ p, uv, c }] }]; c is its colour with light in it.
  triangles(id) {
    if (this.read_.has(id)) return this.read_.get(id);
    const model = this.models.decodeModel(JSON.parse(this.get(id).toString('utf8'))), out = [], light = [0.35, 0.85, 0.4];
    model.parts.forEach((part, picture) => {
      const corner = v => {
        const n = [0, 1, 2].map(k => part.normal[v * 3 + k]), lit = part.unlit ? 1 : 0.6 + 0.4 * Math.max(0, n.reduce((sum, x, k) => sum + x * light[k], 0));
        return { p: [0, 1, 2].map(k => part.position[v * 3 + k]), uv: [part.uv[v * 2], part.uv[v * 2 + 1]], c: [0, 1, 2].map(k => part.color[v * 4 + k] / 255 * lit) };
      };
      for (let t = 0; t + 2 < part.index.length; t += 3) out.push({ picture, cutout: Boolean(part.cutout), corners: [0, 1, 2].map(k => corner(part.index[t + k])) });
    });
    const made = { label: model.label, pictures: model.parts.map(p => p.texture), triangles: out };
    this.read_.set(id, made);
    return made;
  }
}
// A picture at another size: the mean of what each new point covers. { width, height, rgba }
function resized({ width, height, rgba }, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * width / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * width / w)), y0 = Math.floor(y * height / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / h)), sum = [0, 0, 0, 0];
    for (let b = y0; b < y1; b++) for (let a = x0; a < x1; a++) { const i = (b * width + a) * 4, alpha = rgba[i + 3]; for (let k = 0; k < 3; k++) sum[k] += rgba[i + k] * alpha; sum[3] += alpha; }
    for (let k = 0; k < 3; k++) out[(y * w + x) * 4 + k] = sum[3] ? Math.round(sum[k] / sum[3]) : 0;
    out[(y * w + x) * 4 + 3] = Math.round(sum[3] / ((x1 - x0) * (y1 - y0)));
  }
  return { width: w, height: h, rgba: out };
}
// Triangles turned and sized as an object of the level has them, about its place.
function standing(triangles, turn, size) {
  const m = matrix(turn);
  return triangles.map(t => ({ ...t, corners: t.corners.map(c => ({ ...c, p: m.map(row => (row[0] * c.p[0] + row[1] * c.p[1] + row[2] * c.p[2]) * size) })) }));
}
// What a piece can be told, in every game that takes one.
const COLUMNS = [['Obj_arg0', 0, 1, 1, 'Solid', [[1, 'Yes'], [0, 'No: only seen']]], ['Obj_arg1', 1, 10000, 100, 'Size (%)'], ['Obj_arg2', 0, 3, 0, 'Its ground', [[0, 'Usual'], [1, 'Slippery'], [2, 'Burns'], [3, 'Never slippery']]]];
const columns = () => COLUMNS.map(([name, min, max, value, label, options]) => ({ name, type: 'int', min, max, value, label, fixed: false, ...options && { options } }));
function told(values = {}) {
  for (const [name, value] of Object.entries(values)) { const c = COLUMNS.find(x => x[0] === name); if (!c || !Number.isInteger(value) || value < c[1] || value > c[2]) throw new Error(`${name} of a model of your own cannot be ${value}.`); }
  return { solid: (values.Obj_arg0 ?? 1) === 1, size: (values.Obj_arg1 ?? 100) / 100, ground: values.Obj_arg2 ?? 0 };
}
// Its triangles as the page draws them (mesh.js).
function draw(mesh, { triangles, pictures }) {
  for (const t of triangles) mesh.triangle({ texture: mesh.texture(`own${t.picture}`, 0, 0, () => pictures[t.picture]), cutout: t.cutout }, t.corners.map(c => ({ p: c.p, uv: c.uv, c: [...c.c, 1] })));
}
module.exports = { Own, draw, resized, standing, columns, told };
