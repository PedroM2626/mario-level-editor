'use strict';
// Generates a dynamic Lua mod (level-editor.lua) for sm64coopdx (native 60+ FPS PC port)
// from an SM64 level editor project: warps straight to the edited course/area/star,
// applies Mario's start, moved/removed/added objects, cap switches, player physics, starting lives, and Game Over retry.

function luaMod(sm64, project, { star = 1 } = {}) {
  const name = sm64.known(project.base), { number, index: area } = sm64.scene(name);
  const act = Number.isInteger(star) && star >= 1 && star <= 6 ? star : 1;
  const startEdit = project.edits?.[`${name}|start|0`]?.transform;
  const items = new Map(sm64.placed(name).map(o => [o.id, o]));
  const moves = [], removes = [], adds = [];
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
  for (const add of project.added || []) {
    if (!add?.source?.id || String(add.source.id).startsWith('own|')) continue;
    try {
      const source = sm64.item(add.source.id);
      const bhvName = sm64.behaviour(source.behaviour);
      if (!bhvName || !/^bhv[A-Za-z0-9_]+$/.test(bhvName)) continue;
      const { param, acts } = sm64.settled(source, add.values);
      const [x, y, z] = add.transform.position.map(Math.round);
      const [rx, ry, rz] = add.transform.rotation.map(v => Math.round(v * 65536 / 360));
      adds.push([`id_${bhvName}`, source.model >>> 0, x, y, z, rx, ry, rz, param >>> 0, acts === 0x1f ? 0x3f : acts]);
    } catch (_) { /* skip unknown or custom objects */ }
  }
  const phys = project.physics || {};
  const jumpScale = phys.jump?.[0] ? phys.jump[0] / 42 : 1;
  const gravScale = phys.gravity?.[0] ? phys.gravity[0] / 4 : 1;
  const runScale = phys.runSpeed?.[0] ? phys.runSpeed[0] / 32 : 1;
  const lives = Number.isInteger(project.lives) && project.lives >= 1 && project.lives <= 99 ? project.lives : 4;
  const retry = Boolean(project.retry);
  const unlockCaps = Boolean(project.unlockCaps);

  const lines = [
    '-- name: Mario Level Editor',
    `-- description: Plays ${String(project.name || name).replace(/[\r\n]/g, ' ')} at 60+ FPS in sm64coopdx.`,
    '',
    `local TARGET_LEVEL = ${number}`,
    `local TARGET_AREA = ${area}`,
    `local TARGET_ACT = ${act}`,
    `local START_LIVES = ${lives}`,
    `local RETRY_ON_GAMEOVER = ${retry ? 'true' : 'false'}`,
    `local UNLOCK_CAPS = ${unlockCaps ? 'true' : 'false'}`,
    `local JUMP_SCALE = ${jumpScale.toFixed(4)}`,
    `local GRAV_SCALE = ${gravScale.toFixed(4)}`,
    `local RUN_SCALE = ${runScale.toFixed(4)}`,
    startEdit ? `local CUSTOM_START = { ${Math.round(startEdit.position[0])}, ${Math.round(startEdit.position[1])}, ${Math.round(startEdit.position[2])}, ${Math.round(startEdit.rotation[1] * 65536 / 360)} }` : 'local CUSTOM_START = nil',
    `local REMOVES = { ${removes.map(r => `{${r.join(',')}}`).join(', ')} }`,
    `local MOVES = { ${moves.map(m => `{${m.join(',')}}`).join(', ')} }`,
    `local ADDS = { ${adds.map(a => `{"${a[0]}",${a.slice(1).join(',')}}`).join(', ')} }`,
    '',
    'local warped = false',
    'local lives_set = false',
    'local prev_action = 0',
    'local applied = {}',
    'local spawned = false',
    'local sync_frames = 0',
    '',
    'local function near(o, x, y, z)',
    '    local hp = math.abs(o.oHomeX - x) < 24 and math.abs(o.oHomeY - y) < 24 and math.abs(o.oHomeZ - z) < 24',
    '    local pp = math.abs(o.oPosX - x) < 24 and math.abs(o.oPosY - y) < 24 and math.abs(o.oPosZ - z) < 24',
    '    return hp or pp',
    'end',
    '',
    'local function unlock_cap_switches()',
    '    if UNLOCK_CAPS then',
    '        save_file_set_flags(SAVE_FLAG_HAVE_WING_CAP | SAVE_FLAG_HAVE_METAL_CAP | SAVE_FLAG_HAVE_VANISH_CAP)',
    '    end',
    'end',
    '',
    'local function apply_objects()',
    '    if gNetworkPlayers[0].currLevelNum ~= TARGET_LEVEL or gNetworkPlayers[0].currAreaIndex ~= TARGET_AREA then return end',
    '    for list = 0, NUM_OBJ_LISTS - 1 do',
    '        local o = obj_get_first(list)',
    '        while o ~= nil do',
    '            local nxt = obj_get_next(o)',
    '            if not applied[o] then',
    '                local removed = false',
    '                for _, r in ipairs(REMOVES) do',
    '                    if near(o, r[1], r[2], r[3]) then applied[o] = true; obj_mark_for_deletion(o); removed = true; break end',
    '                end',
    '                if not removed then',
    '                    for _, mv in ipairs(MOVES) do',
    '                        if near(o, mv[1], mv[2], mv[3]) then',
    '                            applied[o] = true',
    '                            o.oPosX, o.oPosY, o.oPosZ = mv[4], mv[5], mv[6]',
    '                            o.oHomeX, o.oHomeY, o.oHomeZ = mv[4], mv[5], mv[6]',
    '                            o.oFaceAnglePitch, o.oFaceAngleYaw, o.oFaceAngleRoll = mv[7], mv[8], mv[9]',
    '                            o.oMoveAngleYaw = mv[8]',
    '                            break',
    '                        end',
    '                    end',
    '                end',
    '            end',
    '            o = nxt',
    '        end',
    '    end',
    '    if not spawned then',
    '        spawned = true',
    '        local act_bit = 1 << (TARGET_ACT - 1)',
    '        for _, a in ipairs(ADDS) do',
    '            if (a[10] & act_bit) ~= 0 then',
    '                local bhv = _G[a[1]]',
    '                if bhv ~= nil then',
    '                    local obj = spawn_non_sync_object(bhv, a[2], a[3], a[4], a[5], function(o)',
    '                        o.oHomeX, o.oHomeY, o.oHomeZ = a[3], a[4], a[5]',
    '                        o.oFaceAnglePitch, o.oFaceAngleYaw, o.oFaceAngleRoll = a[6], a[7], a[8]',
    '                        o.oMoveAngleYaw = a[7]',
    '                        o.oBehParams = a[9]',
    '                        o.oBehParams2ndByte = (a[9] >> 16) & 0xFF',
    '                    end)',
    '                    if obj ~= nil then applied[obj] = true end',
    '                end',
    '            end',
    '        end',
    '    end',
    'end',
    '',
    'local function on_level_init()',
    '    applied = {}',
    '    spawned = false',
    '    sync_frames = 8',
    '    unlock_cap_switches()',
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
    '        unlock_cap_switches()',
    '        m.numLives = START_LIVES',
    '        lives_set = true',
    '        warp_to_level(TARGET_LEVEL, TARGET_AREA, TARGET_ACT)',
    '        return',
    '    end',
    '    if sync_frames > 0 then sync_frames = sync_frames - 1; apply_objects() end',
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
