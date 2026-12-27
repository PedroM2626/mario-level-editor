// 3D transform gizmo: translation arrows (X/Y/Z), plane squares (XY/XZ/YZ),
// and rotation rings on all three axes (pitch X, yaw Y, roll Z).
import * as THREE from '../node_modules/three/build/three.module.js';

const COLORS = { x: 0xe5484d, y: 0x46a758, z: 0x3e8ed0, pitch: 0xe5484d, yaw: 0xf0c43a, roll: 0x3e8ed0 };
const HOVER = 0xffffff;
const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const PLANES = { xz: 'y', xy: 'z', yz: 'x' };
const DEG = Math.PI / 180;
const RINGS = {
  pitch: { axis: 'x', index: 0, label: 'X', rot: [0, Math.PI / 2, 0], radius: 1.24, angle: (c, p) => Math.atan2(p.z - c.z, p.y - c.y) * 180 / Math.PI },
  yaw: { axis: 'y', index: 1, label: 'Y', rot: [Math.PI / 2, 0, 0], radius: 1.32, angle: (c, p) => Math.atan2(p.x - c.x, p.z - c.z) * 180 / Math.PI },
  roll: { axis: 'z', index: 2, label: 'Z', rot: [0, 0, 0], radius: 1.40, angle: (c, p) => Math.atan2(p.y - c.y, p.x - c.x) * 180 / Math.PI },
};
const PIXELS = 115;
const MAX_STEP = 60000;

export function closestOnLine(p0, d, o, r) {
  const w0 = new THREE.Vector3().subVectors(p0, o);
  const a = d.dot(d), b = d.dot(r), c = r.dot(r), dw = d.dot(w0), rw = r.dot(w0);
  const denom = a * c - b * b;
  if (Math.abs(denom) < 1e-8) return null;
  return (b * rw - c * dw) / denom;
}

export function onPlane(p0, n, o, r) {
  const along = n.dot(r);
  if (Math.abs(along) < 1e-6) return null;
  const t = n.dot(new THREE.Vector3().subVectors(p0, o)) / along;
  return t > 0 ? o.clone().addScaledVector(r, t) : null;
}

export const turnOf = (center, point) => RINGS.yaw.angle(center, point);
const wrap = degrees => ((degrees % 360) + 540) % 360 - 180;

function label(text, color) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d');
  g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#ffffff';
  g.font = 'bold 34px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 32, 34);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, transparent: true }));
  sprite.scale.setScalar(0.24);
  return sprite;
}

export function createGizmo(camera, canvas) {
  const group = new THREE.Group();
  group.visible = false;
  group.renderOrder = 20;
  const handles = new Map();
  const onTop = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity, side: THREE.DoubleSide, toneMapped: false });
  const hidden = new THREE.MeshBasicMaterial({ visible: false });
  function addHandle(name, color, parts, pick) {
    for (const part of parts) { part.renderOrder = 20; group.add(part); }
    pick.userData.handle = name;
    group.add(pick);
    handles.set(name, { parts, color, pick });
  }

  for (const [name, axis] of Object.entries(AXES)) {
    const color = COLORS[name];
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.78, 8), onTop(color));
    shaft.position.copy(axis).multiplyScalar(0.11 + 0.39);
    shaft.quaternion.copy(turn);
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.2, 16), onTop(color));
    head.position.copy(axis).multiplyScalar(0.9);
    head.quaternion.copy(turn);
    const letter = label(name.toUpperCase(), color);
    letter.position.copy(axis).multiplyScalar(1.14);
    const pick = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.15, 8), hidden);
    pick.position.copy(axis).multiplyScalar(0.11 + 0.575);
    pick.quaternion.copy(turn);
    addHandle(name, color, [shaft, head, letter], pick);
  }
  for (const [name, normal] of Object.entries(PLANES)) {
    const color = COLORS[normal];
    const [a, b] = name.split('').map(k => AXES[k]);
    const square = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2), onTop(color, 0.55));
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(square.geometry), new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true }));
    const where = a.clone().add(b).multiplyScalar(0.32);
    const facing = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), AXES[normal]);
    for (const part of [square, edge]) { part.position.copy(where); part.quaternion.copy(facing); }
    const pick = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.26), hidden);
    pick.position.copy(where); pick.quaternion.copy(facing);
    addHandle(name, color, [square, edge], pick);
  }
  for (const [name, spec] of Object.entries(RINGS)) {
    const color = COLORS[name];
    const ring = new THREE.Mesh(new THREE.TorusGeometry(spec.radius, name === 'yaw' ? 0.02 : 0.015, 8, 96), onTop(color, name === 'yaw' ? 1 : 0.72));
    ring.rotation.set(...spec.rot);
    const parts = [ring];
    if (name === 'yaw') {
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2, long = i % 6 === 0;
        const tick = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, long ? 0.12 : 0.06), onTop(color, long ? 1 : 0.7));
        tick.position.set(Math.sin(a) * spec.radius, 0, Math.cos(a) * spec.radius);
        tick.rotation.y = a;
        parts.push(tick);
      }
    }
    const pick = new THREE.Mesh(new THREE.TorusGeometry(spec.radius, 0.075, 6, 64), hidden);
    pick.rotation.set(...spec.rot);
    addHandle(name, color, parts, pick);
  }

  let hovered = null, active = null;
  const away = new Set();
  function paint() {
    for (const [name, { parts, color }] of handles) {
      const on = name === hovered || name === active;
      for (const part of parts) {
        part.visible = active ? name === active : !away.has(name);
        if (part.material.map) part.material.color.set(on ? 0xffffff : 0xdddddd);
        else part.material.color.set(on ? HOVER : color);
      }
    }
  }

  function unit() {
    const distance = camera.position.distanceTo(group.position);
    const height = canvas.clientHeight || 600;
    return distance * 2 * Math.tan((camera.fov * Math.PI / 180) / 2) * (PIXELS / height);
  }

  const raycaster = new THREE.Raycaster();
  return {
    group,
    get visible() { return group.visible; },
    attach(position) { group.position.set(position[0], position[1], position[2]); group.visible = true; },
    detach() { group.visible = false; hovered = active = null; paint(); },
    update() {
      if (!group.visible) return;
      group.scale.setScalar(unit());
      group.updateMatrixWorld(true);
      const view = new THREE.Vector3().subVectors(group.position, camera.position).normalize();
      const before = [...away].join();
      away.clear();
      for (const [name, axis] of Object.entries(AXES)) if (Math.abs(axis.dot(view)) > 0.96) away.add(name);
      for (const [name, normal] of Object.entries(PLANES)) if (Math.abs(AXES[normal].dot(view)) < 0.2) away.add(name);
      for (const [name, spec] of Object.entries(RINGS)) if (Math.abs(AXES[spec.axis].dot(view)) < 0.16) away.add(name);
      if ([...away].join() !== before) paint();
    },
    hit(ray) {
      if (!group.visible) return null;
      group.scale.setScalar(unit());
      group.updateMatrixWorld(true);
      raycaster.ray.copy(ray);
      const hits = raycaster.intersectObjects([...handles].filter(([name]) => !away.has(name)).map(([, h]) => h.pick), false);
      const order = name => (PLANES[name] ? 0 : AXES[name] ? 1 : 2);
      hits.sort((a, b) => order(a.object.userData.handle) - order(b.object.userData.handle) || a.distance - b.distance);
      return hits[0]?.object.userData.handle || null;
    },
    hover(name) { if (hovered !== name) { hovered = name; paint(); } },
    begin(name, ray, transform) {
      active = name; paint();
      const center = new THREE.Vector3(...transform.position);
      const state = { name, center, transform: JSON.parse(JSON.stringify(transform)) };
      if (AXES[name]) state.from = closestOnLine(center, AXES[name], ray.origin, ray.direction);
      else if (PLANES[name]) state.from = onPlane(center, AXES[PLANES[name]], ray.origin, ray.direction);
      else if (RINGS[name]) { const spec = RINGS[name], p = onPlane(center, AXES[spec.axis], ray.origin, ray.direction); state.from = p && spec.angle(center, p); }
      return state;
    },
    drag(state, ray, { snap = false } = {}) {
      const t = JSON.parse(JSON.stringify(state.transform));
      const step = snap ? 50 : 1, round = v => Math.round(v / step) * step;
      const { name, center, from } = state;
      if (from == null) return null;
      if (AXES[name]) {
        const s = closestOnLine(center, AXES[name], ray.origin, ray.direction);
        if (s == null) return null;
        const delta = round(Math.max(-MAX_STEP, Math.min(MAX_STEP, s - from)));
        const i = 'xyz'.indexOf(name);
        t.position[i] = Math.round(state.transform.position[i] + delta);
        group.position.set(...t.position);
        return { transform: t, text: `${name.toUpperCase()} ${delta >= 0 ? '+' : ''}${delta}` };
      }
      if (PLANES[name]) {
        const p = onPlane(center, AXES[PLANES[name]], ray.origin, ray.direction);
        if (!p) return null;
        const delta = p.sub(from);
        if (delta.length() > MAX_STEP) delta.setLength(MAX_STEP);
        const moved = [];
        for (const k of name) {
          const i = 'xyz'.indexOf(k), d = round(delta.getComponent(i));
          t.position[i] = Math.round(state.transform.position[i] + d);
          moved.push(`${k.toUpperCase()} ${d >= 0 ? '+' : ''}${d}`);
        }
        group.position.set(...t.position);
        return { transform: t, text: moved.join('  ') };
      }
      const spec = RINGS[name];
      if (!spec) return null;
      const p = onPlane(center, AXES[spec.axis], ray.origin, ray.direction);
      if (!p) return null;
      const rawTurn = wrap(spec.angle(center, p) - from);
      const turn = snap ? Math.round(rawTurn / 15) * 15 : Math.round(rawTurn);
      const qStart = new THREE.Quaternion().setFromEuler(new THREE.Euler(
        state.transform.rotation[0] * DEG,
        state.transform.rotation[1] * DEG,
        state.transform.rotation[2] * DEG,
        'ZYX'
      ));
      const qNext = new THREE.Quaternion().setFromAxisAngle(AXES[spec.axis], turn * DEG).multiply(qStart);
      const euler = new THREE.Euler().setFromQuaternion(qNext, 'ZYX');
      t.rotation = [euler.x, euler.y, euler.z].map(v => wrap(Math.round(v / DEG * 100) / 100));
      return { transform: t, text: `Turned ${spec.label} ${turn >= 0 ? '+' : ''}${turn}°` };
    },
    end() { active = null; paint(); },
    tip(name) {
      if (!name) return '';
      if (AXES[name]) return `Drag to move along ${name.toUpperCase()}${name === 'y' ? ' (up and down)' : ''}`;
      if (PLANES[name]) return name === 'xz' ? 'Drag to slide across the ground (X and Z)' : `Drag to move along ${name[0].toUpperCase()} and ${name[1].toUpperCase()}`;
      if (RINGS[name]) return `Drag to rotate around ${RINGS[name].label}`;
      return 'Drag to turn';
    },
  };
}
