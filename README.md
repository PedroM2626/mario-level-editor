# Level editor for Super Mario Galaxy, Galaxy 2, Sunshine, 64 and 64 DS

One editor for these games, in the browser, on this computer only. Its screen is the World editor of
[sms-launcher](https://github.com/chasem-dev/sms-launcher) (MIT), read from a local checkout. This project adds
the games other than Sunshine. For Galaxy it reads the original stages, and turns changes into a mod of table patches for the native port
[Nebula](https://github.com/keepvaibin/nebula). No game file is changed, and a mod holds none.
The other games are played as they are, in an emulator, from your own disc or cartridge. The buttons on top choose the game.

Open it with `level-editor.bat`, or `node server.js` and http://127.0.0.1:8770 (runs side-by-side with `orbit-rl-lab` on port `8765`).

## What can be changed in Galaxy and Galaxy 2

| What | Where |
| --- | --- |
| Searchable stage selector across all worlds and games | Toolbar > Search stage |
| Save writes over the level you opened or saved before; Save as copy makes a new one and goes on in it | Toolbar > Save, Save as copy |
| Stage background / skybox switcher (Galaxy 1+2, SM64, SM64 DS; Sunshine uses Sun lighting), starting lives (1–99, game default 4), and Return to stage on Game Over | Stage inspector > Stage rules & background |
| Skip the introduction of a stage, the flight of the camera and the player's arrival (Galaxy 1+2) | Stage inspector > Stage rules & background |
| Slow-motion button (Galaxy 2): only what has its number, or the whole map, at a speed of your choice | Inspector of a Hip Drop Timer Switch |
| Position, turn (3-axis X/Y/Z 3D gizmo) and scale of objects, map parts, planets, areas, cameras' cubes, gravity, starts, zones | 3D view and inspector |
| Rail points | 3D view, after Show > Rail points |
| Objects removed, duplicated, or added (into the stage or any of its zones) from 1,264 kinds of Galaxy, or 1,171 of Galaxy 2 | Catalog & Inspector > Part of the zone |
| Bulk editing (Select all like it, multi-select shared properties and movement) | Inspector > Properties & Movement |
| Movement properties: rail speed, wait times, acceleration, rotation speed/axis/angle/stop time, and platform/spin direction reversal | Inspector > Movement & Properties |
| Stage-wide challenge modes and reproducible seeded randomizer (with shareable `MLC1-…` codes, per-object locks, and per-property bounds) | Modes and randomizer |
| Stars and their layers, cameras, lights, rails, object settings, collision attributes, cutscene steps, **game texts** and **stage music** | Tables |
| Visual 3D **Switch & Rail lines** (`SW_APPEAR`/`SW_DEAD`/`SW_A`/`SW_B`/`CommonPath_ID`), `+Free` switch ID allocator, **new rail creation** and **rail point insertion** | Show > Switch & rail lines, Inspector > Movement / Properties |
| Translucent 3D volumes for **gravity** (green), **areas** (blue), and **cameras** (red) | Show > Areas, cameras and gravity |
| Mario's and Luigi's 495 physics fields (jumps, gravity, speeds) | Physics and speeds |
| Custom `.glb` replacement models (visual and solid collision) via Nebula | Inspector > A model of your own |
| **Live Sync** (real-time Mario tracking, draggable Mario, follow camera, teleport, live physics/modes/lives) | Toolbar > Live |
| **Prefabs** (save groups of objects relative to their centroid and reuse across stages), **Pre-Play Validator**, **Multi-Stage Pack Export**, and **RL Batch / Curriculum Generator** (`batch.js`) | Toolbar > Prefabs / Validate, Export > Export pack, Modes > Batch / RL Curriculum |

Star shows the layers of one star. Play as chooses Mario or Luigi, in stages of both Galaxy games; Luigi has his own
editable physics table (`physics2`) alongside Mario's (`physics`). Changes can be undone, saved, exported, and played with Play in game, which
starts Nebula in the stage with only this mod on, on a save of its own. When the game's own validator refuses a
level, the editor shows its reason.

## Live Sync & RL Batch Generation

- **Live Sync (`live.js`, `native/live_mem.c`, `native/editor_mod.c`)**:
  - **Galaxy 1 & 2 (Nebula)**: permission-free Luma `fs` service (`live_pose.txt` / `live_cmd.txt`) + optional localhost UDP for live Mario position, teleport, physics, platform pace, and lives.
  - **Sunshine (`sms.exe`)**: persistent `.local/live_mem.exe` daemon reading/writing `gpMarioOriginal` via COFF RVA.
  - **SM64 (`sm64coopdx`)**: RAM mailbox `struct Object` for live Mario tracking/teleport, live physics/pace/lives, and **live object dragging** (`moveobj`).
  - **SM64 DS (`melonDS-mp`)**: persistent TCP connection to the ARM9 GDB stub (`127.0.0.1:3333`) for live Mario tracking/teleport and live physics words/halfwords.
- **RL Batch & Curriculum Generator (`batch.js`)**:
  - Generates deterministic seeded variants (`--kind=random`) or progressive difficulty curricula (`--kind=curriculum`) with `manifest.json` metadata via UI (**Modes and randomizer > Batch / RL Curriculum…**) or CLI:
    `node batch.js LEVEL.json OUT_DIR --kind=curriculum --count=10 --mode=platforms,spins --from=1.0 --to=2.5`
- **Sim-to-Real Validation Bridge (`eval-bridge.js`, `orbit-rl-lab/tools/mle_eval.py`)**:
  - Galaxy: tick **Eval** next to Play as before Play in game. Only then does the mod ask Nebula for `input.inject` and `net.local`; without it `/api/eval/mode` and `/api/eval/action` answer HTTP `409` with the reason.
  - The game is read while a program asks, with or without **Live** on. A text box of the game holds input until A closes it (the first visit to an SM64 course opens one).
  - Read-only telemetry endpoints (`GET /api/eval/state?game=...`, `POST /api/eval/mode`, `POST /api/eval/action`, `POST /api/eval/reset`).
  - While eval mode is active, memory-writing commands (`tp`, `lives`, `pace`, `sm64phys`, `dsphys`, `moveobj`) return HTTP `403`.
  - **Galaxy (Nebula)**: full `T` telemetry (position, velocity, gravity, rotation, grounded, lives, coins, dead, star demo, camera basis) + `luma_input.h` `input.inject` virtual controller + deterministic stage reset. (`health` is honestly `null` because `smg_game.dll` does not export `getPlayerHealth`.)
  - **SM64 (`sm64coopdx`)**: full `T` telemetry (including `health` and `gLakituState` camera) + virtual controller via `HOOK_BEFORE_MARIO_UPDATE` + `warp_to_level` reset.
  - **SM64 DS (`melonDS`) & Sunshine (`sms.exe`)**: read-only partial position telemetry (`capabilities.inputInject: false`).

## Challenge modes and reproducible randomizer

Available across all five games (**Modes and randomizer**). Modes and randomizer settings are stored separately from
hand edits (`challenge` in the project JSON) and applied non-destructively on Play, Export, and `stage-data.js`: turning
them off restores the stage as edited by hand.

- **Stage-wide modes**: scale moving platform speeds, wait times, turning speeds, platform/enemy sizes (where the game
  supports per-object scale), enemy speeds, shot rates, time limits, gravity, jump strength, and running speed; toggle
  platform direction reversal, spin direction reversal, double enemies, no enemies, no yellow coins, or no healing items.
- **Reproducible randomizer**: deterministic hash-based rolls (`seed`, intensity `Light` / `Hard` / `Chaos` or custom
  multiplier range, selectable categories including platform speed, direction, stops, spin, enemies, player physics,
  sizes, placement, and swaps). Shareable via `MLC1-…` challenge codes.
- **Locks & per-property rules**: lock individual objects from being changed by modes/randomizer, or set a custom
  `[min, max]` roll range per property using the dice control in Properties.

## Super Mario Galaxy 2

A game of its own, with its own button on top: its 62 galaxies and 210 zones, its objects and its numbers are read from
its own files (`galaxy2Files`) and played by its own engine, so everything in it is there, Yoshi too.

- **Play** opens your disc (`galaxy2Disc`, the American SB4E01) in Dolphin with the changed files over its own, and goes
  straight to the galaxy and star you chose: the logos and the file screen pass by themselves, about 20 seconds in all.
  The disc is not changed. Dolphin runs with a folder of its own (`.local/play-galaxy2`; your Wii Remote, picture and
  hotkey settings are copied to it once), so your saves and settings are not touched.
- **Export** writes a Riivolution patch: a folder for `Load/Riivolution` in Dolphin's folder, or for a Wii's SD card. It
  **holds files of your disc: keep it to yourself**.
- Physics and speeds has Mario's and Luigi's numbers, apart, up to the swimming ones: past them Galaxy 2's table is
  laid out in a way that was not worked out.
- **Slow motion**: the Hip Drop Timer Switch turns a switch on for some seconds. What has that number in "Slow motion:
  switch" (`SW_PARAM`) goes at "Slow motion: speed" (`ParamScale`) meanwhile; the game knows this for moving platforms and a
  few obstacles only, and only they show the two fields. With "Changes the speed of: the whole map", the button and the
  stage's own slow-motion buttons act on every moving platform, and a few lines of code give every enemy fewer or more
  turns, from 0.05 to 5 times. The player, characters, coins and what is neither platform nor enemy keep their speed.
  Above 1, so do enemies in a stage with Dino Packun, whose tail stops the game when it is hurried.
- Not here: Live, texts, music, models of your own (`.glb`), Return to stage on Game Over, and playing as Luigi.
- Levels made when Galaxy 2 stages ran in Galaxy 1's engine (their base is called `G2…`) do not open: make them again here.

## Super Mario Sunshine

Play opens the stage in the native PC port (`sms.exe` at 60/120 FPS HD, when `sunshinePort` is set) or in Dolphin at **60 FPS** (via verified Gecko 60 FPS codes for both `GMSE01` and `GMSP01` with `PAL60 = True`, keeping normal game speed): your disc, with the edited stage in place of its own and a start that goes straight to
it, after the logos. The disc is not changed, and Dolphin runs with a folder of its own (your buttons and picture settings
are copied to it once), so your saves and settings are not touched.

- **Physics and speeds**: edits the stage's named `.prm` parameter files (Mario's jump/gravity/run parameters and
  stage enemies' speeds and timers) and `.ral` rail speeds and waits.
- **Tables**: edits stage message banks (`map/message*.bmg`) in every language on the disc.
- **Custom models**: `.glb` and `.obj` models can be imported directly in the browser via the Build panel.

## Super Mario 64

The American cartridge, in `.z64` order. Its 45 areas, with their objects, coins, trees and signs, can be changed: place,
direction, the four parameters, and the stars an object is there for. Play defaults to **sm64coopdx** (native 60+ FPS PC
port via dynamic Lua mod with live Mario/object sync, physics, cap switches, and multi-stage pack export) or
**Mupen64Plus** (full ROM edits, custom `.glb`/`.obj` models, skybox/music/text patches). Export > Whole ROM writes a
cartridge that starts as usual.

- **Physics and speeds**: patches Mario's jump, gravity, and running speed, plus a MIPS pace routine for moving ground
  (`groundPace`, including platform carry and slow-motion collision) and enemies (`enemyPace`).
- **Tables & movement**: edits stage music, warps (doors, pipes, paintings, exits), instant warps (shifts), entry
  greetings, moving-platform track points (draggable directly in 3D as well as in Tables, plus `@direction` reversal), and shared game texts (signs, course names, star names).
- **Custom models & collision**: **Add .glb/.obj** imports custom models into the course as F3D display lists with
  32×32 textures and optional solid collision geometry (usual, slippery, burning, or non-slippery ground), packed
  automatically into exported `.json` project files.
- An object needs its model loaded in the course; the Object library says in which courses that is.
- Things of the course's list of small objects, and those written in its ground, only stand upright.
- With `sm64Source`, a checkout of the game's decompilation, objects have names; without it, numbers. Names are used only
  when they agree with the cartridge. Nothing of it is kept here.

## Super Mario 64 DS

The American cartridge, revision 1. All its 52 stages, test maps and versus maps included: place, direction, parameters,
and the star an object is there for. Models are found by following the game's own code. Play defaults to **melonDS-mp**
(60 FPS with `sm64ds60fps.xdelta`, Software Threaded renderer, 300% overclock, and live ARM9 GDB sync) or DeSmuME, with
Mario, Luigi, Wario or Yoshi. An optional experimental Tango PC port engine (`sm64dsPort`) is also selectable in
Settings, though it remains at 30 Hz logic upstream.

**Real 60 Hz logic (PC port, prototype)** in Settings > SM64 DS makes the port v1.3.9 itself tick 60 times a second, in memory only
(`sm64ds-60.js`). Mario's walking and jumping, the camera, coins and stars move at 60 positions a second and keep their 30 Hz speed (Mario
within about 5% in the moves measured). Enemies, bosses, platforms, doors, particles, cutscenes, and Mario when he swims, climbs, flies or is
hurt take their original steps every other tick: the right speed, at 30 positions a second. `gravity`, `groundPace` and `enemyPace` work with it.
Menus and minigames stay as they were. Not checked yet: flying, shells, cannons, two or more players.

- **Physics and speeds**: patches player jump, gravity, and run speed, plus an ARM pace routine for moving ground
  (`groundPace`) and enemies (`enemyPace`).
- **Tables & 3D places**: edits stage music and game texts (`msg_data_nes.bin`) in Tables; doors, warps, warp destinations, exits (ways out), views, and path points appear directly in the 3D view and can be moved there.
- **Framerate**: Super Mario 64 DS runs at its native 30 FPS on an unpatched ROM; if you point `sm64dsRom` to a copy
  patched with `sm64ds60fps.xdelta` (USA Rev 1), the editor supports its uncompressed ARM9 binary and scales gravity
  hooks automatically for 60 FPS.
- An object needs its code loaded in the stage; the Object library says in which stages that is.
- Objects only hold the way they face. Simple ones (coins, trees and such) not even that.
- A stage has room for a certain number of new objects. Tall, Tall Mountain and the last fight with Bowser have none left:
  there, a new object takes the place of a deleted one of the same list. The editor says so when it does not fit.

## Several games in one course

Not here: each stage is played by its own game, so stages of different games cannot follow one another.

## Saved stages in other programs

`node stage-data.js LEVEL.json FOLDER` writes a saved stage (`.local/levels/GAME/`) as the game's own files with the
edits in them, for a program that already reads those files:

| Game | Files |
|---|---|
| Galaxy 1 and 2 | the `StageData` archives that changed, each in its own game's form |
| Sunshine | the scene, `NAME.szs` |
| 64 DS | the whole cartridge, `stage.nds` |
| 64 | none: `level.json` lists every object of the stage, first and new places, in the order of the decompilation's files |

`FOLDER/level.json` says which game and stage it is, what was changed, and what was left out: Galaxy's tables outside the
stage, Mario's changed numbers, and objects that would close the game. **The files hold data of your own copy of the
game: keep them to yourself.**

## Setting up

Needs Node 22 or later. `.local/settings.json` (all optional but the disc folders you use):

```json
{
  "galaxyFiles": "folder with the StageData and ObjectData extracted from your own disc",
  "galaxy2Files": "the same two folders of Galaxy 2",
  "galaxy2Disc": "your own Super Mario Galaxy 2 (USA) disc image, for Play",
  "library": "folder for the converted models of your own, .local/library",
  "sunshineDisc": "your own Super Mario Sunshine disc image, as an ISO",
  "sunshinePort": "optional path to sms.exe (native 60/120 FPS Sunshine PC port)",
  "sunshinePortDisc": "optional North American Sunshine ISO (GMSE01) for sms.exe",
  "dolphin": "your Dolphin.exe",
  "dolphinFolder": "Dolphin's own folder, for your buttons: its usual place",
  "sm64Rom": "your own Super Mario 64 (USA), .z64",
  "sm64Source": "a checkout of its decompilation, for names",
  "mupen64plus": "your mupen64plus-ui-console.exe (for full N64 ROM / .glb/.obj play)",
  "sm64coopdx": "your sm64coopdx.exe (optional native 60+ FPS PC port via Lua mod)",
  "sm64dsRom": "your own Super Mario 64 DS (USA, Rev 1), .nds",
  "melonds": "your melonDS.exe (preferred for 60 FPS ROMs; enables JIT + OpenGL)",
  "desmume": "your DeSmuME.exe (fallback when melonds is not set)",
  "launcher": ".local/sms-launcher-src",
  "nebulaSource": ".local/nebula-release-src",
  "nebulaInstall": ".local/nebula-portable/versions/2.0.0",
  "nebulaPak": ".local/nebula-portable/content/game.pak"
}
```

Relative paths are not resolved: give full ones. three.js comes from the launcher's `node_modules`, or from
`.local/three/three.module.js`. `build-mod.bat` builds `editor_mod.dll`, the small mod code that Play
and Mario's physics need, and `importer.exe`, which lets Play keep converted models (give it the folder of the Nebula source and
the batch file that sets up your C compiler, if they are not in `.local`); levels without either are data only.

Levels, exports, caches and the play folder are all in `.local/`. Mods exported there go in Nebula's
mods folder; one that has code must be allowed on Nebula's Mods page.

## Limits

- A zone used by several galaxies changes in all of them.
- Some kinds close the game when they stand without what they had in their own stage. Every kind of both games was added to
  a stage and watched in the running game (Galaxy in Nebula, Galaxy 2 in Dolphin), then again in a second one. Those that
  need a rail get a copy of theirs, those that need a switch get a free number (119 kinds in each game).
  Those that closed it all the same (50 and 72: most bosses' parts, the small galaxies of the domes, characters whose
  words are in their own stage) are not in the catalog; duplicating one inside its own stage works. Play and Export leave
  one out if a level has it, and say so; Validate names it. The list is `alone.json`. Playing further into a stage, and
  what a kind does with others beside it, was not tried.
- Galaxy 2 runs in the console's own memory: a stage that is already big has no room for many more planets.
- Placing on the ground uses the stage as it was loaded: planets moved since then are felt after opening it again.
- Planets, map parts and sky are moved with the arrows, not by dragging them, so a click does not shift the ground.
- Custom `.glb`/`.obj` models are supported in Galaxy (Nebula `.glb` visual + solid replacement), Sunshine (browser
  model import), and Super Mario 64 (F3D display list + solid ground, up to 1,900 total ground triangles per area).
  Custom models are not supported in Super Mario 64 DS (Nitro BMD/KCL). Textures, sounds, and creating brand-new
  galaxies from scratch are not edited.
- 52 Galaxy table columns whose names are not known are shown nowhere and left as they are.
- Sunshine: tested with the European disc as an ISO (a compressed `.rvz` must be converted first, with Dolphin). All 108
  stages were opened in the game with one object moved. Objects added to Bianco Hills were seen in it. Play on discs of
  other regions was not tried. Full custom-level installation and custom textures remain in the launcher.
- Super Mario 64: all 45 areas were opened in the game. Objects added, moved and removed were seen in Bob-omb Battlefield.
  Per-object scale is not stored in SM64's level scripts; custom `.glb`/`.obj` models have a `Size (%)` property.
- Super Mario 64 DS: all 52 stages were opened in the game with an edit; in the two without room, a new object took a
  deleted one's place. Each of the four characters was tried. Objects added and removed were seen in Bob-omb Battlefield.
  Per-object scale is not stored in SM64 DS's object records.
- For both cartridges, an exported ROM was seen to start as usual; its course was not walked to from there. Not every
  kind of object was added to every stage: play after adding one.

## How it fits together

`server.js` answers the calls the screen makes (`window.sms.world*` in the launcher, `public/shim.js` here) from
`galaxy.js`, `galaxy2.js`, `sunshine.js`, `sm64.js` or `sm64ds.js`, and serves `public/world-gizmo.js` (adding X/Y/Z 3-axis rotation
rings to the 3D gizmo). `page.js` takes the launcher's page and makes named changes to its
script as it is served; a launcher update that changes one of those lines stops with that line's text. `formats.js`
reads BCSV tables and KCL collision. `facts.js` learns names from the Nebula source and install into a local cache.
`challenge.js` and `public/challenge-panel.js` implement stage-wide modes, the deterministic randomizer, and `MLC1-…`
share codes. `tables.js` and `texts.js` validate table edits and encode/decode game messages across all five games.
`sm64-code.js`, `sm64ds-code.js`, and `sunshine-code.js` patch physics and object/rail speeds. `own.js` and `sm64-own.js`
handle custom `.glb`/`.obj` storage, project packing, and SM64 display list + collision generation. `native/editor_mod.c`
is the Galaxy mod code (Mario/Luigi physics, music overrides, Play entry). `galaxy2.js` is
Galaxy 2, built on `galaxy.js`: a stage there is several archives. `galaxy2-start.js` makes the few instructions that take
its engine straight to a stage. `alone.json` lists the kinds that close either game without a rail or a switch, and
those that always do. `native/importer.c`, `overlay.js` and `pak.js` stand before Nebula's converter while Play runs, in a
folder of links to the install, which is not changed. Checked against sms-launcher `7a60e42` and Nebula 2.0.0.

`n64.js`, `nds.js` and `bmd.js` read those cartridges' files, and `mesh.js` puts their models in the page's form.
`dolphin.js` and `emulator.js` start the emulators. `stage-data.js` writes a saved stage for other programs.
`live.js` and `native/live_mem.c` power Live Sync for every game but Galaxy 2. `sm64-coop.js` generates `sm64coopdx` single-stage
and multi-stage Lua mods. `prefabs.js` saves/instantiates reusable object groups, `validator.js` runs pre-Play
diagnostics, `pack.js` merges multi-stage packs, and `batch.js` generates deterministic RL batches and curricula.

Tests: `node --test test/editor.test.js test/cartridges.test.js test/features.test.js` (made-up stages and
cartridges, no game files).

## Related projects

- [smg-rl](https://github.com/PedroM2626/smg-rl): agents that learn to play Super Mario Galaxy. The editor began there.
- [mario64ds-rl](https://github.com/PedroM2626/mario64ds-rl): agents that learn to play Super Mario 64 DS.
- [orbit-rl-lab](https://github.com/PedroM2626/orbit-rl-lab): a simulator for training agents on 3D Mario courses. Its **Join stages** puts stages saved here, from any of the five games, into one course.

## License

[MIT](LICENSE). What it reads and starts at run time has licenses of its own: see the [notices](THIRD_PARTY_NOTICES.md).
