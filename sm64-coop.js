'use strict';
// Generates a dynamic Lua mod (level-editor.lua) for sm64coopdx (native 60+ FPS PC port)
// from an SM64 level editor project: warps straight to the edited course/area/star,
// applies Mario's start, moved/removed/added objects, cap switches, player physics, starting lives, and Game Over retry.

// Maps common global SM64 behaviors to sm64coopdx E_MODEL_* names so added enemies/items/platforms render in any course.
const GLOBAL_MODEL = {
  bhvGoomba: 'E_MODEL_GOOMBA', bhvGoombaTripletSpawner: 'E_MODEL_NONE',
  bhvBobomb: 'E_MODEL_BLACK_BOBOMB', bhvBobombBuddy: 'E_MODEL_BOBOMB_BUDDY', bhvBobombBuddyOpensCannon: 'E_MODEL_BOBOMB_BUDDY',
  bhvKoopa: 'E_MODEL_KOOPA_WITH_SHELL', bhvKoopaShell: 'E_MODEL_KOOPA_SHELL', bhvKoopaShellUnderwater: 'E_MODEL_KOOPA_SHELL',
  bhvCheckerboardElevatorGroup: 'E_MODEL_CHECKERBOARD_PLATFORM', bhvCheckerboardPlatformSub: 'E_MODEL_CHECKERBOARD_PLATFORM',
  bhvExclamationBox: 'E_MODEL_EXCLAMATION_BOX', bhvBreakableBox: 'E_MODEL_BREAKABLE_BOX', bhvBreakableBoxSmall: 'E_MODEL_BREAKABLE_BOX_SMALL',
  bhvPushableMetalBox: 'E_MODEL_METAL_BOX', bhvWoodenPost: 'E_MODEL_WOODEN_POST', bhvMessagePanel: 'E_MODEL_WOODEN_SIGNPOST',
  bhvYellowCoin: 'E_MODEL_YELLOW_COIN', bhvMovingYellowCoin: 'E_MODEL_YELLOW_COIN', bhvRedCoin: 'E_MODEL_RED_COIN', bhvBlueCoinJumping: 'E_MODEL_BLUE_COIN', bhvHiddenBlueCoin: 'E_MODEL_BLUE_COIN',
  bhvStar: 'E_MODEL_STAR', bhv1Up: 'E_MODEL_1UP', bhv1upWalking: 'E_MODEL_1UP', bhv1upRunningAway: 'E_MODEL_1UP', bhvRecoveryHeart: 'E_MODEL_HEART',
  bhvAmp: 'E_MODEL_AMP', bhvCirclingAmp: 'E_MODEL_AMP', bhvHomingAmp: 'E_MODEL_AMP', bhvFlyGuy: 'E_MODEL_FLYGUY', bhvChuckya: 'E_MODEL_CHUCKYA',
  bhvThwomp: 'E_MODEL_THWOMP', bhvThwomp2: 'E_MODEL_THWOMP', bhvWhompKingBoss: 'E_MODEL_WHOMP', bhvSmallWhomp: 'E_MODEL_WHOMP',
  bhvBoo: 'E_MODEL_BOO', bhvGhostHuntBoo: 'E_MODEL_BOO', bhvSmallBully: 'E_MODEL_BULLY', bhvBigBully: 'E_MODEL_BULLY_BOSS',
  bhvBowserBomb: 'E_MODEL_BOWSER_BOMB', bhvCannon: 'E_MODEL_CANNON_BASE', bhvPurpleSwitchHiddenBoxes: 'E_MODEL_PURPLE_SWITCH',
  bhvFloorSwitchHiddenObjects: 'E_MODEL_PURPLE_SWITCH', bhvFloorSwitchGrills: 'E_MODEL_PURPLE_SWITCH',
  bhvDonutPlatformSpawner: 'E_MODEL_NONE', bhvSeesawPlatform: 'E_MODEL_CHECKERBOARD_PLATFORM',
};

function luaMod(sm64, project, { star = 1 } = {}) {
  const name = sm64.known(project.base), { number, index: area, level: targetLevel } = sm64.scene(name);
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
      let fits = true;
      try { if (targetLevel && sm64.fits && sm64.needs) fits = sm64.fits(sm64.needs(sm64.scene(source.scene).level, source.model, source.behaviour), targetLevel); } catch (_) {}
      const globalModel = GLOBAL_MODEL[bhvName];
      // If a foreign-course platform's bank isn't loaded in this course, spawn a solid Checkerboard Platform so it still works in-game.
      const isPlatform = /Platform|Lift|Elevator|Seesaw|Tilt|Block|Bridge/i.test(bhvName);
      const useBhv = (!fits && !globalModel && isPlatform) ? 'id_bhvCheckerboardElevatorGroup' : `id_${bhvName}`;
      const modelExpr = globalModel || (fits ? String(source.model >>> 0) : (isPlatform ? 'E_MODEL_CHECKERBOARD_PLATFORM' : String(source.model >>> 0)));
      adds.push([useBhv, modelExpr, x, y, z, rx, ry, rz, param >>> 0, acts === 0x1f ? 0x3f : acts]);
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
    `local ADDS = { ${adds.map(a => `{"${a[0]}",${a[1]},${a.slice(2).join(',')}}`).join(', ')} }`,
    '',
    'local warped = false',
    'local lives_set = false',
    'local prev_action = 0',
    'local applied = {}',
    'local spawned = false',
    'local sync_frames = 0',
    'local live_tick = 0',
    'local live_box = nil',
    'local last_cmd = 0',
    'local pending_orig = nil',
    'local eval_stick_x, eval_stick_y, eval_buttons, eval_frames = 0, 0, 0, 0',
    'local PLAT_PACE = 1.0',
    'local ENEMY_PACE = 1.0',
    'local LIVE_MAGIC_X, LIVE_MAGIC_Y, LIVE_MAGIC_Z = 13579.25, -24680.5, 31415.75',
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
    'local function ensure_live_box()',
    '    if live_box ~= nil and live_box.activeFlags ~= ACTIVE_FLAG_DEACTIVATED then',
    '        if math.abs(live_box.oPosX - LIVE_MAGIC_X) < 1 then return live_box end',
    '    end',
    '    live_box = spawn_non_sync_object(id_bhvStaticObject, E_MODEL_NONE, LIVE_MAGIC_X, LIVE_MAGIC_Y, LIVE_MAGIC_Z, function(o)',
    '        o.oVelX, o.oVelY, o.oVelZ, o.oForwardVel = 0, 0, 0, 0',
    '        o.oHomeX, o.oHomeY, o.oHomeZ = 0, 0, 0',
    '    end)',
    '    if live_box ~= nil then applied[live_box] = true end',
    '    return live_box',
    'end',
    '',
    'local function on_level_init()',
    '    applied = {}',
    '    spawned = false',
    '    live_box = nil',
    '    sync_frames = 8',
    '    unlock_cap_switches()',
    '    apply_objects()',
    '    ensure_live_box()',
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
    '    local box = ensure_live_box()',
    '    if box ~= nil then',
    '        box.oPosX, box.oPosY, box.oPosZ = LIVE_MAGIC_X, LIVE_MAGIC_Y, LIVE_MAGIC_Z',
    '        box.oHomeX, box.oHomeY, box.oHomeZ = m.pos.x, m.pos.y, m.pos.z',
    '        box.oFaceAngleYaw = m.faceAngle.y',
    '        local cmd = math.floor(box.oForwardVel + 0.5)',
    '        if cmd ~= 0 and cmd ~= last_cmd then',
    '            last_cmd = cmd',
    '            local kind = cmd % 16',
    '            if kind == 1 then',
    '                m.pos.x, m.pos.y, m.pos.z = box.oVelX, box.oVelY, box.oVelZ',
    '                m.vel.x, m.vel.y, m.vel.z = 0, 0, 0',
    '            elseif kind == 2 then',
    '                if box.oVelX > 0.05 then JUMP_SCALE = box.oVelX end',
    '                if box.oVelY > 0.05 then GRAV_SCALE = box.oVelY end',
    '                if box.oVelZ > 0.05 then RUN_SCALE = box.oVelZ end',
    '            elseif kind == 3 then',
    '                if box.oVelX >= 0 then PLAT_PACE = box.oVelX end',
    '                if box.oVelY >= 0 then ENEMY_PACE = box.oVelY end',
    '                if box.oVelZ >= 1 and box.oVelZ <= 99 then m.numLives = math.floor(box.oVelZ) end',
    '            elseif kind == 4 then',
    '                pending_orig = { box.oVelX, box.oVelY, box.oVelZ }',
    '            elseif kind == 5 and pending_orig ~= nil then',
    '                local best, best_d = nil, 64.0',
    '                local lists = { OBJ_LIST_SURFACE, OBJ_LIST_GENACTOR, OBJ_LIST_LEVEL, OBJ_LIST_DEFAULT }',
    '                for _, list in ipairs(lists) do',
    '                    local o = obj_get_first(list)',
    '                    while o ~= nil do',
    '                        if o ~= box then',
    '                            local dh = math.abs(o.oHomeX - pending_orig[1]) + math.abs(o.oHomeY - pending_orig[2]) + math.abs(o.oHomeZ - pending_orig[3])',
    '                            local dp = math.abs(o.oPosX - pending_orig[1]) + math.abs(o.oPosY - pending_orig[2]) + math.abs(o.oPosZ - pending_orig[3])',
    '                            local d = math.min(dh, dp)',
    '                            if d < best_d then best_d = d; best = o end',
    '                        end',
    '                        o = obj_get_next(o)',
    '                    end',
    '                end',
    '                if best ~= nil then',
    '                    best.oPosX, best.oPosY, best.oPosZ = box.oVelX, box.oVelY, box.oVelZ',
    '                    best.oHomeX, best.oHomeY, best.oHomeZ = box.oVelX, box.oVelY, box.oVelZ',
    '                end',
    '                pending_orig = { box.oVelX, box.oVelY, box.oVelZ }',
    '            elseif kind == 6 then',
    '                eval_stick_x = math.max(-128, math.min(127, math.floor(box.oVelX)))',
    '                eval_stick_y = math.max(-128, math.min(127, math.floor(box.oVelY)))',
    '                eval_buttons = math.floor(box.oVelZ)',
    '                eval_frames = 6',
    '            elseif kind == 7 then',
    '                eval_frames = 0',
    '                warp_to_level(TARGET_LEVEL, TARGET_AREA, TARGET_ACT)',
    '                return',
    '            end',
    '        end',
    '    end',
    '    if PLAT_PACE ~= 1.0 then',
    '        local delta = PLAT_PACE - 1.0',
    '        local o = obj_get_first(OBJ_LIST_SURFACE)',
    '        while o ~= nil do',
    '            if o ~= box then',
    '                o.oPosX = o.oPosX + o.oVelX * delta',
    '                o.oPosY = o.oPosY + o.oVelY * delta',
    '                o.oPosZ = o.oPosZ + o.oVelZ * delta',
    '            end',
    '            o = obj_get_next(o)',
    '        end',
    '    end',
    '    if ENEMY_PACE ~= 1.0 then',
    '        local delta = ENEMY_PACE - 1.0',
    '        local o = obj_get_first(OBJ_LIST_GENACTOR)',
    '        while o ~= nil do',
    '            o.oPosX = o.oPosX + o.oVelX * delta',
    '            o.oPosZ = o.oPosZ + o.oVelZ * delta',
    '            o = obj_get_next(o)',
    '        end',
    '    end',
    '    live_tick = live_tick + 1',
    '    if (live_tick % 4) == 0 then',
    '        local yaw = (m.faceAngle.y * 360.0) / 65536.0',
    '        local grounded = ((m.action & ACT_FLAG_AIR) == 0) and 1 or 0',
    '        local dead = (m.health <= 0xFF or m.action == ACT_STANDING_DEATH or m.action == ACT_DEATH_ON_BACK or m.action == ACT_DEATH_ON_STOMACH or m.action == ACT_EATEN_BY_BUBBA or m.action == ACT_QUICKSAND_DEATH or m.action == ACT_SUFFOCATION or m.action == ACT_ELECTROCUTION) and 1 or 0',
    '        local complete = (m.action == ACT_STAR_DANCE_EXIT or m.action == ACT_STAR_DANCE_NO_EXIT or m.action == ACT_STAR_DANCE_WATER or m.action == ACT_FALL_AFTER_STAR_GRAB) and 1 or 0',
    '        local c = gLakituState.pos',
    '        local f = gLakituState.focus',
    '        local dx, dy, dz = f.x - c.x, f.y - c.y, f.z - c.z',
    '        local dlen = math.sqrt(dx * dx + dy * dy + dz * dz)',
    '        if dlen < 1e-4 then dlen = 1 end',
    '        mod_storage_save("live_pose", string.format("%d %d %.1f %.1f %.1f %.1f", gNetworkPlayers[0].currLevelNum, gNetworkPlayers[0].currAreaIndex, m.pos.x, m.pos.y, m.pos.z, yaw))',
    '        mod_storage_save("eval_state", string.format("T %d-%d %d %d %.2f %.2f %.2f %.2f %.2f %.2f 0 -1 0 %.2f %.2f %.2f %d %d %d %d %d %.2f %.2f %.2f %.2f %.2f %.2f %d", gNetworkPlayers[0].currLevelNum, gNetworkPlayers[0].currAreaIndex, gNetworkPlayers[0].currActNum, live_tick, m.pos.x, m.pos.y, m.pos.z, m.vel.x, m.vel.y, m.vel.z, (m.faceAngle.x * 360.0) / 65536.0, yaw, (m.faceAngle.z * 360.0) / 65536.0, grounded, m.numLives, m.numCoins, dead, complete, c.x, c.y, c.z, dx / dlen, dy / dlen, dz / dlen, m.health >> 8))',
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
    'local function on_before_mario_update(m)',
    '    if m.playerIndex ~= 0 or eval_frames <= 0 then return end',
    '    eval_frames = eval_frames - 1',
    '    m.controller.rawStickX = eval_stick_x',
    '    m.controller.rawStickY = eval_stick_y',
    '    m.controller.stickX = eval_stick_x',
    '    m.controller.stickY = eval_stick_y',
    '    m.controller.stickMag = math.min(64, math.sqrt(eval_stick_x * eval_stick_x + eval_stick_y * eval_stick_y))',
    '    m.controller.buttonDown = eval_buttons',
    '    m.controller.buttonPressed = eval_buttons',
    'end',
    '',
    'hook_event(HOOK_ON_LEVEL_INIT, on_level_init)',
    'hook_event(HOOK_BEFORE_MARIO_UPDATE, on_before_mario_update)',
    'hook_event(HOOK_MARIO_UPDATE, on_mario_update)',
    '',
  ];
  return lines.join('\n');
}

// Multi-stage campaign pack Lua mod for sm64coopdx: applies each edited course/area whenever Mario enters it.
function luaPack(sm64, projects, { name = 'Mario Level Editor Pack' } = {}) {
  const stageEntries = [];
  for (const project of projects || []) {
    const sceneName = sm64.known(project.base), { number, index: area, level: targetLevel } = sm64.scene(sceneName);
    const items = new Map(sm64.placed(sceneName).map(o => [o.id, o]));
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
        let fits = true;
        try { if (targetLevel && sm64.fits && sm64.needs) fits = sm64.fits(sm64.needs(sm64.scene(source.scene).level, source.model, source.behaviour), targetLevel); } catch (_) {}
        const globalModel = GLOBAL_MODEL[bhvName];
        const isPlatform = /Platform|Lift|Elevator|Seesaw|Tilt|Block|Bridge/i.test(bhvName);
        const useBhv = (!fits && !globalModel && isPlatform) ? 'id_bhvCheckerboardElevatorGroup' : `id_${bhvName}`;
        const modelExpr = globalModel || (fits ? String(source.model >>> 0) : (isPlatform ? 'E_MODEL_CHECKERBOARD_PLATFORM' : String(source.model >>> 0)));
        adds.push([useBhv, modelExpr, x, y, z, rx, ry, rz, param >>> 0, acts === 0x1f ? 0x3f : acts]);
      } catch (_) {}
    }
    const startEdit = project.edits?.[`${sceneName}|start|0`]?.transform;
    const phys = project.physics || {};
    stageEntries.push({
      key: number * 16 + area,
      name: String(project.name || sceneName).replace(/[\r\n"]/g, ' '),
      start: startEdit ? [Math.round(startEdit.position[0]), Math.round(startEdit.position[1]), Math.round(startEdit.position[2]), Math.round(startEdit.rotation[1] * 65536 / 360)] : null,
      removes, moves, adds,
      jump: phys.jump?.[0] ? phys.jump[0] / 42 : 1,
      grav: phys.gravity?.[0] ? phys.gravity[0] / 4 : 1,
      run: phys.runSpeed?.[0] ? phys.runSpeed[0] / 32 : 1,
    });
  }
  const lines = [
    `-- name: ${String(name).replace(/[\r\n]/g, ' ')}`,
    `-- description: Multi-stage pack (${stageEntries.length} stages) from Mario Level Editor.`,
    '',
    'local STAGES = {',
    ...stageEntries.map(s => `    [${s.key}] = { name = "${s.name}", start = ${s.start ? `{${s.start.join(',')}}` : 'nil'}, jump = ${s.jump.toFixed(4)}, grav = ${s.grav.toFixed(4)}, run = ${s.run.toFixed(4)}, removes = { ${s.removes.map(r => `{${r.join(',')}}`).join(', ')} }, moves = { ${s.moves.map(m => `{${m.join(',')}}`).join(', ')} }, adds = { ${s.adds.map(a => `{"${a[0]}",${a[1]},${a.slice(2).join(',')}}`).join(', ')} } },`),
    '}',
    '',
    'local applied = {}',
    'local spawned_key = -1',
    'local prev_action = 0',
    '',
    'local function near(o, x, y, z)',
    '    return (math.abs(o.oHomeX - x) < 24 and math.abs(o.oHomeY - y) < 24 and math.abs(o.oHomeZ - z) < 24) or (math.abs(o.oPosX - x) < 24 and math.abs(o.oPosY - y) < 24 and math.abs(o.oPosZ - z) < 24)',
    'end',
    '',
    'local function apply_stage(st)',
    '    for list = 0, NUM_OBJ_LISTS - 1 do',
    '        local o = obj_get_first(list)',
    '        while o ~= nil do',
    '            local nxt = obj_get_next(o)',
    '            if not applied[o] then',
    '                local removed = false',
    '                for _, r in ipairs(st.removes) do',
    '                    if near(o, r[1], r[2], r[3]) then applied[o] = true; obj_mark_for_deletion(o); removed = true; break end',
    '                end',
    '                if not removed then',
    '                    for _, mv in ipairs(st.moves) do',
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
    '    local cur_key = gNetworkPlayers[0].currLevelNum * 16 + gNetworkPlayers[0].currAreaIndex',
    '    if spawned_key ~= cur_key then',
    '        spawned_key = cur_key',
    '        for _, a in ipairs(st.adds) do',
    '            local bhv = _G[a[1]]',
    '            if bhv ~= nil then',
    '                local obj = spawn_non_sync_object(bhv, a[2], a[3], a[4], a[5], function(o)',
    '                    o.oHomeX, o.oHomeY, o.oHomeZ = a[3], a[4], a[5]',
    '                    o.oFaceAnglePitch, o.oFaceAngleYaw, o.oFaceAngleRoll = a[6], a[7], a[8]',
    '                    o.oMoveAngleYaw = a[7]',
    '                    o.oBehParams = a[9]',
    '                    o.oBehParams2ndByte = (a[9] >> 16) & 0xFF',
    '                end)',
    '                if obj ~= nil then applied[obj] = true end',
    '            end',
    '        end',
    '    end',
    'end',
    '',
    'hook_event(HOOK_ON_LEVEL_INIT, function()',
    '    applied = {}',
    '    spawned_key = -1',
    '    local st = STAGES[gNetworkPlayers[0].currLevelNum * 16 + gNetworkPlayers[0].currAreaIndex]',
    '    if st ~= nil then',
    '        apply_stage(st)',
    '        if st.start ~= nil then',
    '            local m = gMarioStates[0]',
    '            m.pos.x, m.pos.y, m.pos.z = st.start[1], st.start[2], st.start[3]',
    '            m.faceAngle.y = st.start[4]',
    '        end',
    '    end',
    'end)',
    '',
    'hook_event(HOOK_MARIO_UPDATE, function(m)',
    '    if m.playerIndex ~= 0 then return end',
    '    local st = STAGES[gNetworkPlayers[0].currLevelNum * 16 + gNetworkPlayers[0].currAreaIndex]',
    '    if st == nil then return end',
    '    if st.jump ~= 1 and m.action ~= prev_action and (m.action & ACT_FLAG_AIR) ~= 0 and m.vel.y > 0 then m.vel.y = m.vel.y * st.jump end',
    '    if st.grav ~= 1 and (m.action & ACT_FLAG_AIR) ~= 0 then m.vel.y = m.vel.y - 4.0 * (st.grav - 1.0) end',
    '    if st.run ~= 1 and (m.action & ACT_FLAG_MOVING) ~= 0 and m.forwardVel > 0 then local cap = 32.0 * st.run; if m.forwardVel < cap then m.forwardVel = math.min(cap, m.forwardVel * (1 + (st.run - 1) * 0.15)) end end',
    '    prev_action = m.action',
    'end)',
    '',
  ];
  return lines.join('\n');
}

module.exports = { luaMod, luaPack };
