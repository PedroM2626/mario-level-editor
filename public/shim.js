// The launcher's calls (window.sms), answered by the local server instead of Electron.
(() => {
  const asked = new URLSearchParams(location.search).get('game'), wanted = ['galaxy2', 'sunshine', 'sm64', 'sm64ds'].includes(asked) ? asked : 'galaxy';
  document.documentElement.dataset.game = wanted;
  const ask = async (name, ...args) => {
    const answer = await fetch(`/api/${wanted}/${name}`, { method: 'POST', headers: { 'X-Level-Editor': '1' }, body: JSON.stringify(args) });
    if (!answer.ok) throw new Error(await answer.text());
    return window.smsWire.decode(await answer.arrayBuffer());
  };
  const unavailable = async () => { throw new Error('This is only in the launcher itself.'); };
  const pickFile = () => new Promise((resolve, reject) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,.smsworld' });
    input.addEventListener('change', async () => { try { resolve(input.files[0] ? await ask('import', JSON.parse(await input.files[0].text())) : null); } catch (error) { reject(error); } });
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
  const toBase64 = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(text); };
  const pot = n => { let p = 8; while (p < n && p < 256) p <<= 1; return p; };
  async function decodePicture(base64) {
    const raw = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([raw]));
    try {
      const canvas = Object.assign(document.createElement('canvas'), { width: pot(bitmap.width), height: pot(bitmap.height) });
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      return toBase64(new Uint8Array(await blob.arrayBuffer()));
    } finally { bitmap.close(); }
  }
  const pickModel = () => new Promise((resolve, reject) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.glb,.obj' });
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return resolve(null);
      try {
        if (file.size > 48e6) throw new Error('That model is too big: 48 MB at most.');
        const text = toBase64(new Uint8Array(await file.arrayBuffer()));
        const rawPics = await ask('ownPictures', text, file.name);
        const pictures = await Promise.all(rawPics.map(decodePicture));
        resolve(await ask('ownImport', text, file.name, pictures));
      } catch (error) { reject(error); }
    });
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
  window.sms = {
    ask, game: wanted,
    worldLevels: () => ask('levels'), worldCatalog: () => ask('catalog'), worldLoad: scene => ask('load', scene), worldModel: ref => ask('model', ref),
    worldModMarkers: async () => [], nativeMods: async () => [], worldRelease: async () => {},
    worldSave: project => ask('save', project), worldProjects: () => ask('projects'), worldOpen: file => ask('open', file), worldDelete: file => ask('delete', file),
    worldImport: kind => kind ? unavailable() : pickFile(), worldExport: (project, kind) => ask('export', project, kind), worldBudget: (project, episode) => ask('budget', project, episode),
    worldPlay: async project => { const result = await ask('play', project, window.smsGalaxy.star(), document.getElementById('gx-character').value, wanted === 'galaxy' && document.getElementById('gx-eval').checked); window.smsEditor.flash(result.message); },
    worldTextures: (base, list) => ask('textures', base, list), worldModels: (base, list) => ask('models', base, list), worldModelPieces: async () => [],
    worldRetexturable: ref => ask('retexturable', ref), worldStagePlan: project => ask('stagePlan', project),
    worldTextureImport: unavailable, worldModelImport: async () => (await pickModel())?.model || null, worldSavePicture: unavailable,
    pickOwnModel: pickModel,
  };
  if (/^galaxy/.test(wanted)) for (const option of [...document.getElementById('gx-character').options]) if (!['Mario', 'Luigi'].includes(option.value)) option.remove();
  window.smsOnPage = (_, hooks) => { addEventListener('pagehide', () => hooks.hide?.()); };
  addEventListener('beforeunload', event => { if (window.smsEditor?.dirty) event.preventDefault(); });
  for (const button of document.querySelectorAll('[data-game]')) {
    button.classList.toggle('active', button.dataset.game === wanted);
    button.addEventListener('click', () => { if (button.dataset.game !== wanted) location.search = `?game=${button.dataset.game}`; });
  }
  ask('games').then(ready => { for (const [game, setting] of [['galaxy2', 'galaxy2Files'], ['sunshine', 'sunshineDisc'], ['sm64', 'sm64Rom'], ['sm64ds', 'sm64dsRom']]) if (!ready[game]) { const button = document.querySelector(`[data-game="${game}"]`); button.disabled = true; button.title = `Set ${setting} in .local/settings.json to your own copy of the game first.`; } }).catch(() => {});
})();
