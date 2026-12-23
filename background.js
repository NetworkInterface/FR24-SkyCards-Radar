// Skycards Radar - background service worker.
// Serves the aircraft model data to the content script and refreshes it on request.

const DATA_URL = 'https://raw.githubusercontent.com/Skycards/Changes/main/models.json';

// Shrink the community models.json to what the extension needs:
// rows: { TYPE: [name, manufacturer, rareness (x100), category, military 0/1] }
function compact(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid aircraft data format');
  const rows = {};
  for (const r of raw.rows || []) {
    if (!r || !r.id) continue;
    rows[String(r.id).trim().toUpperCase()] = [
      r.name || '',
      r.manufacturer || '',
      Number(r.rareness) || 0,
      r.cardCategory || '',
      r.military ? 1 : 0,
    ];
  }
  const blacklist = [...new Set((raw.blacklist || []).map(b => String(b).trim().toUpperCase()).filter(Boolean))];
  return { updatedAt: raw.updatedAt || null, rows, blacklist };
}

async function getModels() {
  try {
    const { models } = await chrome.storage.local.get('models');
    if (models && models.rows && Object.keys(models.rows).length) return models;
  } catch (_) {}
  const res = await fetch(chrome.runtime.getURL('data/models.json'));
  if (!res.ok) throw new Error('Bundled data failed (HTTP ' + res.status + ')');
  return res.json();
}

async function updateModels() {
  const res = await fetch(DATA_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error('Download failed (HTTP ' + res.status + ')');
  const models = compact(await res.json());
  const count = Object.keys(models.rows).length;
  if (count < 500) throw new Error('Downloaded data looks incomplete (' + count + ' types)');
  models.fetchedAt = Date.now();
  await chrome.storage.local.set({ models });
  return models;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'badge') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId != null) {
      const n = Number(msg.count) || 0;
      const noop = () => {};
      Promise.resolve(chrome.action.setBadgeBackgroundColor({ tabId, color: '#b45309' })).catch(noop);
      if (chrome.action.setBadgeTextColor) {
        Promise.resolve(chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' })).catch(noop);
      }
      Promise.resolve(chrome.action.setBadgeText({ tabId, text: n ? (n > 999 ? '999+' : String(n)) : '' })).catch(noop);
    }
    return false;
  }
  const run = msg && msg.type === 'getModels' ? getModels
            : msg && msg.type === 'updateModels' ? updateModels
            : null;
  if (!run) return false;
  run().then(models => sendResponse({ ok: true, models }))
       .catch(err => sendResponse({ ok: false, error: String(err && err.message || err) }));
  return true; // async response
});

chrome.action.onClicked.addListener(tab => {
  if (!tab || tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: 'togglePanel' }).catch(() => {
    // Not on Flightradar24: open it.
    chrome.tabs.create({ url: 'https://www.flightradar24.com/' });
  });
});
