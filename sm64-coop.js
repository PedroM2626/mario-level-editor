'use strict';
// Generates a dynamic Lua mod (level-editor.lua) for sm64coopdx (native 60+ FPS PC port)
// from an SM64 level editor project: warps straight to the edited course/area/star,
// applies Mario's start, moved/removed objects, player physics, starting lives, and Game Over retry.

function luaMod(sm64, project, { star = 1 } = {}) {
  const name = sm64.known(project.base), { number, index: area } = sm64.scene(name);
  const act = Number.isInteger(star) && star >= 1 && star <= 6 ? star : 1;
  const startEdit = project.edits?.[`${name}|start|0`]?.transform;
  const items = new Map(sm64.placed(name).map(o => [o.id, o]));
  const moves = [], removes = [];
  for (const [id, edit] of Object.entries(project.edits || {})) {
    const item = items.get(id);
    if (!item) continue;
    const [ox, oy, oz] = item.position.map(Math.round);
    if (edit.removed) { removes.push([ox, oy, oz]); continue; }
    if (edit.transform) {
      const [nx, ny, nz] = edit.transform.position.map(Math.round);
      const [rx, ry, rz] = edit.transform.rotation.map(v => Math.round(v * 65536 / 360));
      moves.push([ox, oy, oz, nx, ny, nz, rx, ry, rz]);
    }
  }
  const phys = project.physics || {};
  const jumpScale = phys.jump?.[0] ? phys.jump[0] / 42 : 1;
  const gravScale = phys.gravity?.[0] ? phys.gravity[0] / 4 : 1;
  const runScale = phys.runSpeed?.[0] ? phys.runSpeed[0] / 32 : 1;
  const lives = Number.isInteger(project.lives) && project.lives >= 1 && project.lives <= 99 ? project.lives : 4;
  const retry = Boolean(project.retry);

  const lines = [
    '-- name: Mario Level Editor',
    `-- description: Plays ${String(project.name || name).replace(/[\r\n]/g, ' ')} at 60+ FPS in sm64coopdx.`,
    '',
    `local TARGET_LEVEL = ${number}`,
    `local TARGET_AREA = ${area}`,
    `local TARGET_ACT = ${act}`,
    `local START_LIVES = ${lives}`,
    `local RETRY_ON_GAMEOVER = ${retry ? 'true' : 'false'}`,
    `local JUMP_SCALE = ${jumpScale.toFixed(4)}`,
    `local GRAV_SCALE = ${gravScale.toFixed(4)}`,
    `local RUN_SCALE = ${runScale.toFixed(4)}`,
    startEdit ? `local CUSTOM_START = { ${Math.round(startEdit.position[0])}, ${Math.round(startEdit.position[1])}, ${Math.round(startEdit.position[2])}, ${Math.round(startEdit.rotation[1] * 65536 / 360)} }` : 'local CUSTOM_START = nil',
    `local REMOVES = { ${removes.map(r => `{${r.join(',')}}`).join(', ')} }`,
    `local MOVES = { ${moves.map(m => `{${m.join(',')}}`).join(', ')} }`,
    '',
    'local warped = false',
    'local lives_set = false',
    'local prev_action = 0',
    '',
    'local function near(o, x, y, z)',
    '    return math.abs(o.oPosX - x) < 12 and math.abs(o.oPosY - y) < 12 and math.abs(o.oPosZ - z) < 12',
    'end',
    '',
    'local function apply_objects()',
    '    if gNetworkPlayers[0].currLevelNum ~= TARGET_LEVEL or gNetworkPlayers[0].currAreaIndex ~= TARGET_AREA then return end',
    '    for list = 0, NUM_OBJ_LISTS - 1 do',
    '        local o = obj_get_first(list)',
    '        while o ~= nil do',
    '            local nxt = obj_get_next(o)',
    '            local removed = false',
    '            for _, r in ipairs(REMOVES) do',
    '                if near(o, r[1], r[2], r[3]) then obj_mark_for_deletion(o); removed = true; break end',
    '            end',
    '            if not removed then',
    '                for _, mv in ipairs(MOVES) do',
    '                    if near(o, mv[1], mv[2], mv[3]) then',
    '                        o.oPosX, o.oPosY, o.oPosZ = mv[4], mv[5], mv[6]',
    '                        o.oHomeX, o.oHomeY, o.oHomeZ = mv[4], mv[5], mv[6]',
    '                        o.oFaceAnglePitch, o.oFaceAngleYaw, o.oFaceAngleRoll = mv[7], mv[8], mv[9]',
    '                        o.oMoveAngleYaw = mv[8]',
    '                        break',
    '                    end',
    '                end',
    '            end',
    '            o = nxt',
    '        end',
    '    end',
    'end',
    '',
    'local function on_level_init()',
    '    apply_objects()',
    '    if CUSTOM_START ~= nil and gNetworkPlayers[0].currLevelNum == TARGET_LEVEL and gNetworkPlayers[0].currAreaIndex == TARGET_AREA then',
    '        local m = gMarioStates[0]',
    '        m.pos.x, m.pos.y, m.pos.z = CUSTOM_START[1], CUSTOM_START[2], CUSTOM_START[3]',
    '        m.faceAngle.y = CUSTOM_START[4]',
    '    end',
    'end',
    '',
    'local function on_mario_update(m)',
    '    if m.playerIndex ~= 0 then return end',
    '    if not warped then',
    '        warped = true',
    '        m.numLives = START_LIVES',
    '        lives_set = true',
    '        warp_to_level(TARGET_LEVEL, TARGET_AREA, TARGET_ACT)',
    '        return',
    '    end',
    '    if not lives_set then m.numLives = START_LIVES; lives_set = true end',
    '    if RETRY_ON_GAMEOVER and m.numLives <= 0 then',
    '        m.numLives = START_LIVES',
    '        warp_to_level(TARGET_LEVEL, TARGET_AREA, TARGET_ACT)',
    '        return',
    '    end',
    '    if JUMP_SCALE ~= 1 and m.action ~= prev_action and (m.action & ACT_FLAG_AIR) ~= 0 and m.vel.y > 0 then',
    '        m.vel.y = m.vel.y * JUMP_SCALE',
    '    end',
    '    if GRAV_SCALE ~= 1 and (m.action & ACT_FLAG_AIR) ~= 0 then',
    '        m.vel.y = m.vel.y - 4.0 * (GRAV_SCALE - 1.0)',
    '    end',
    '    if RUN_SCALE ~= 1 and (m.action & ACT_FLAG_MOVING) ~= 0 and m.forwardVel > 0 then',
    '        local cap = 32.0 * RUN_SCALE',
    '        if m.forwardVel < cap then m.forwardVel = math.min(cap, m.forwardVel * (1 + (RUN_SCALE - 1) * 0.15)) end',
    '    end',
    '    prev_action = m.action',
    'end',
    '',
    'hook_event(HOOK_ON_LEVEL_INIT, on_level_init)',
    'hook_event(HOOK_MARIO_UPDATE, on_mario_update)',
    '',
  ];
  return lines.join('\n');
}

module.exports = { luaMod };
