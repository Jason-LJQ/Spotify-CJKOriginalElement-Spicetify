import test from 'node:test';
import assert from 'node:assert/strict';
import { applyResetActions, createSettings, observedURIs } from '../src/management.mjs';

test('combined reset expires an observed snapshot before clearing plugin state', async () => {
  const events=[];
  const resolver={observedUris:new Set(['spotify:track:a']),clients:new Map([['spotify:track:b',{}]]),
    clear(){events.push('clear');this.observedUris.clear();this.clients.clear();}};
  const store={async reset(){events.push('reset');}};
  await applyResetActions({plugin:true,metadata:true,store,resolver,
    async refreshMetadata(uris){events.push(uris);resolver.clear();}});
  assert.deepEqual(events,[['spotify:track:a','spotify:track:b'],'clear','reset','clear']);
});

test('plugin reset is independent and no selection performs no work', async () => {
  const events=[];
  const resolver={clear(){events.push('clear');}};
  const store={async reset(){events.push('reset');}};
  const refreshMetadata=async()=>events.push('metadata');
  assert.equal(await applyResetActions({plugin:false,metadata:false,store,resolver,refreshMetadata}),false);
  assert.deepEqual(events,[]);
  await applyResetActions({plugin:true,metadata:false,store,resolver,refreshMetadata});
  assert.deepEqual(events,['reset','clear']);
});

test('metadata-only reset preserves plugin data and propagates expiration errors', async () => {
  let cleared=false;
  const resolver={observedUris:new Set(['spotify:album:a'])};
  const store={async reset(){cleared=true;}};
  await assert.rejects(applyResetActions({plugin:false,metadata:true,store,resolver,
    async refreshMetadata(){throw new Error('expire failed');}}),/expire failed/);
  assert.equal(cleared,false);
});

test('settings survive cache actions and update only the namespaced entry', () => {
  const values=new Map([['other-extension','preserved']]);
  const storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
  const settings=createSettings(storage);
  settings.update({strict:true,setupVersion:'2.0.0'});
  const reopened=createSettings(storage);
  assert.equal(reopened.strict,true);
  assert.equal(reopened.setupVersion,'2.0.0');
  assert.equal(values.get('other-extension'),'preserved');
  assert.deepEqual(observedURIs({observedUris:new Set(['a']),clients:new Map([['a',{}]])}),['a']);
});

test('combined song titles default on for existing settings and persist an explicit opt-out', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const settings = createSettings(storage);
  assert.equal(settings.combineTitles, true);
  settings.update({ strict: true, logging: true });
  assert.equal(createSettings(storage).combineTitles, true);
  settings.update({ combineTitles: false });
  const reopened = createSettings(storage);
  assert.equal(reopened.combineTitles, false);
  assert.equal(reopened.strict, true);
  assert.equal(reopened.logging, true);
});

test('the cache-clearing prompt shows once per plugin version and its title uses the new name', async () => {
  const { installManagement } = await import('../src/management.mjs');
  const node = () => { const n = { children: [], listeners: {}, style: {}, append(c) { this.children.push(c); },
    addEventListener(type, f) { this.listeners[type] = f; } }; return n; };
  const previous = globalThis.document;
  globalThis.document = { createElement: node };
  try {
    const values = new Map(); const storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v) };
    const settings = createSettings(storage);
    const shown = [];
    const S = { PopupModal: { display: m => shown.push(m), hide() {} } };
    const make = version => installManagement({ Spicetify: S, store: {}, resolver: {}, hooks: { status: () => ({}) }, settings,
      log() {}, diagnostics: {}, buildID: 'b1', version });
    make('2.0.0').offerSetup();
    assert.equal(shown.length, 1); assert.equal(shown[0].title, 'CJK Original Element (Spicetify)');
    const cancel = shown[0].content.children.find(c => c.textContent === 'Cancel');
    await cancel.listeners.click();
    assert.equal(createSettings(storage).setupVersion, '2.0.0');
    make('2.0.0').offerSetup(); assert.equal(shown.length, 1, 'not again for the same version');
    make('2.0.1').offerSetup(); assert.equal(shown.length, 2, 'once more for the next version');
  } finally { globalThis.document = previous; }
});
