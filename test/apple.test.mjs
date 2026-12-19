import test from 'node:test';
import assert from 'node:assert/strict';
import { AppleLookup, appleEntry, appleChoice, APPLE_LOOKUP } from '../src/apple.mjs';
import { Resolver, hasCJK, japaneseNameCandidate } from '../src/resolver.mjs';
import { parseAlbum, ld, vi, concat, uriToGID } from '../src/wire.mjs';
import { createSettings } from '../src/management.mjs';
import { createTransformer } from '../src/transform.mjs';
import { fields, text, decodeMetadata as decode } from '../src/wire.mjs';

const uri = (type, n) => `spotify:${type}:${String(n).padStart(22, '0')}`;
// Spotify disc, number and duration are zigzag-encoded: raw values are twice the real ones.
const track = (extra = {}) => ({ uri: uri('track', 1), name: 'Shitsumon', originalTitle: 'Shitsumon', albumURI: uri('album', 1),
  disc: 2, number: 4, duration: 200000, isrc: 'QZTEST000001', artists: [], performanceLanguages: [], ...extra });
const album = (extra = {}) => ({ uri: uri('album', 1), name: 'Shitsumon EP', originalTitle: '', upc: '4580000000001',
  tracks: [uri('track', 1), uri('track', 2), uri('track', 3)], ...extra });
const collection = (id, count, name = 'Shitsumon - EP') => ({ wrapperType: 'collection', collectionId: id, trackCount: count, collectionName: name });
const song = (id, extra = {}) => ({ wrapperType: 'track', collectionId: id, discNumber: 1, trackNumber: 2, trackTimeMillis: 100500,
  trackName: '質問、恋って何でしょうか?', collectionName: '質問、恋って何でしょうか? - EP', ...extra });

test('entry needs a Latin name, ja/und/missing field 22, UPC, track list and recording position', () => {
  assert.equal(appleEntry(track(), album()), true);
  assert.equal(appleEntry(track({ performanceLanguages: ['ja'] }), album()), true);
  assert.equal(appleEntry(track({ performanceLanguages: ['und'] }), album()), true);
  for (const lang of ['zxx', 'en', 'ko', 'zh']) assert.equal(appleEntry(track({ performanceLanguages: [lang] }), album()), false, lang);
  assert.equal(appleEntry(track({ name: '質問' }), album()), false);
  assert.equal(appleEntry(track(), album({ upc: '' })), false);
  assert.equal(appleEntry(track(), album({ tracks: [] })), false);
  assert.equal(appleEntry(track({ number: 0 }), album()), false);
  assert.equal(appleEntry(track({ duration: 0 }), album()), false);
});
test('choice keeps products with the same track count and decodes disc, number and duration', () => {
  assert.deepEqual(appleChoice(track(), album(), [collection(1, 3), song(1)]), { name: '質問、恋って何でしょうか?', albumName: '質問、恋って何でしょうか?' });
  assert.equal(appleChoice(track(), album(), [collection(1, 4), song(1)]), undefined, 'track count differs');
  assert.equal(appleChoice(track({ number: 2 }), album(), [collection(1, 3), song(1)]), undefined, 'raw number compared undecoded');
  assert.equal(appleChoice(track({ disc: 4 }), album(), [collection(1, 3), song(1)]), undefined, 'disc');
  assert.ok(appleChoice(track(), album(), [collection(1, 3), song(1, { trackTimeMillis: 102000 })]), '2 s apart');
  assert.equal(appleChoice(track(), album(), [collection(1, 3), song(1, { trackTimeMillis: 102001 })]), undefined, 'over 2 s');
});
test('a UPC with two products uses the one with the same track count', () => {
  const results = [collection(1, 1, 'next to you - Single'), collection(2, 3), song(1, { trackName: '別の曲' }), song(2)];
  assert.equal(appleChoice(track(), album(), results).name, '質問、恋って何でしょうか?');
});
test('several matching songs take the first qualified one', () => {
  const results = [collection(1, 3), song(1, { trackName: 'Shitsumon (feat. 誰か)' }), song(1, { trackName: '質問A' }), song(1, { trackName: '質問B' })];
  assert.equal(appleChoice(track(), album(), results).name, '質問A');
});
test('katakana-only names need field 22 ja; und or missing need kanji or hiragana', () => {
  const results = [collection(1, 3), song(1, { trackName: 'キラキラ', collectionName: 'キラキラ - EP' })];
  assert.equal(appleChoice(track({ performanceLanguages: ['ja'] }), album(), results).name, 'キラキラ');
  assert.equal(appleChoice(track({ performanceLanguages: ['und'] }), album(), results), undefined);
  assert.equal(appleChoice(track(), album(), results), undefined);
  assert.equal(appleChoice(track({ performanceLanguages: ['ja'] }), album(), [collection(1, 3), song(1, { trackName: '퀸카' })]), undefined, 'Hangul');
  assert.equal(appleChoice(track(), album(), [collection(1, 3), song(1, { trackName: 'すきなの' })]).name, 'すきなの');
});
test('names that start with the Spotify base title are rejected', () => {
  const surges = track({ name: 'Surges', originalTitle: 'Surges' });
  assert.equal(appleChoice(surges, album(), [collection(1, 3), song(1, { trackName: 'Surges (feat. 夏背 & ルワン)' })]), undefined);
  assert.equal(appleChoice(track({ originalTitle: '', name: 'surges' }), album(), [collection(1, 3), song(1, { trackName: 'SURGES 夏' })]), undefined, 'name when field 27 empty, case-insensitive');
});
test('album name needs CJK and must not start with the Spotify album base title', () => {
  assert.equal(appleChoice(track(), album(), [collection(1, 3), song(1, { collectionName: 'Shitsumon - EP' })]).albumName, undefined);
  assert.equal(appleChoice(track(), album({ originalTitle: 'Shitsumon EP' }), [collection(1, 3), song(1, { collectionName: 'shitsumon ep 質問' })]).albumName, undefined);
  assert.equal(appleChoice(track(), album({ name: 'Romanized' }), [collection(1, 3), song(1)]).albumName, '質問、恋って何でしょうか?');
});

function fakeFetch(handler) {
  const calls = []; let active = 0, peak = 0;
  const fetch = async (url, init) => {
    calls.push({ url, init }); active++; peak = Math.max(peak, active);
    try { return await handler(url, init, calls.length); } finally { active--; }
  };
  return { fetch, calls, peak: () => peak };
}
const ok = body => ({ ok: true, status: 200, json: async () => body });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('one request per UPC to the jp store, no credentials, results cached in memory', async () => {
  const net = fakeFetch(async () => ok({ results: [collection(1, 3), song(1)] }));
  const apple = new AppleLookup({ fetch: net.fetch });
  await apple.step(new Map([[uri('track', 1), { own: track(), album: album() }], [uri('track', 2), { own: track({ uri: uri('track', 2), number: 6 }), album: album() }]]));
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].url, `${APPLE_LOOKUP}?upc=4580000000001&entity=song&country=jp`);
  assert.equal(net.calls[0].init.credentials, 'omit');
  assert.equal(apple.titles.get(uri('track', 1)).name, '質問、恋って何でしょうか?');
  assert.equal(apple.titles.has(uri('track', 2)), false, 'track 3 has no Apple song');
  assert.equal(apple.albumNames.get(uri('album', 1)), '質問、恋って何でしょうか?');
  await apple.step(new Map([[uri('track', 1), { own: track(), album: album() }]]));
  assert.equal(net.calls.length, 1, 'no repeat request for a cached UPC, also when nothing was adopted');
});
test('disabled lookup sends nothing', async () => {
  const net = fakeFetch(async () => ok({ results: [] }));
  const apple = new AppleLookup({ fetch: net.fetch, isEnabled: () => false });
  await apple.step(new Map([[uri('track', 1), { own: track(), album: album() }]]));
  assert.equal(net.calls.length, 0);
});
test('at most ten requests at once; 429 and 403 stop the rest of the response', async () => {
  const many = n => new Map(Array.from({ length: n }, (_, i) => [uri('track', i + 1), { own: track({ uri: uri('track', i + 1) }), album: album({ upc: `UPC${i}` }) }]));
  const net = fakeFetch(async () => { await wait(5); return ok({ results: [] }); });
  const outcome = await new AppleLookup({ fetch: net.fetch }).step(many(25));
  assert.equal(net.calls.length, 25); assert.equal(net.peak(), 10);
  assert.equal(outcome.failed, false, 'no match is not a failure');
  for (const status of [429, 403]) {
    const limited = fakeFetch(async () => { await wait(5); return { ok: false, status, json: async () => ({}) }; });
    const apple = new AppleLookup({ fetch: limited.fetch });
    const stopped = await apple.step(many(25));
    assert.equal(limited.calls.length, 10, `${status} stops queued requests`);
    assert.equal(apple.results.size, 0); assert.equal(stopped.failed, true, `${status} is a failure`);
  }
});
test('failures are not cached and pass through; step waits at most the limit', async () => {
  let fail = true;
  const net = fakeFetch(async () => { if (fail) throw new TypeError('Failed to fetch'); return ok({ results: [collection(1, 3), song(1)] }); });
  const apple = new AppleLookup({ fetch: net.fetch });
  const tracks = new Map([[uri('track', 1), { own: track(), album: album() }]]);
  assert.equal((await apple.step(tracks)).failed, true, 'network failure');
  assert.equal(apple.titles.size, 0); assert.equal(apple.results.size, 0);
  fail = false; assert.equal((await apple.step(tracks)).failed, false);
  assert.equal(net.calls.length, 2); assert.equal(apple.titles.size, 1);
  const malformed = new AppleLookup({ fetch: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }) });
  assert.equal((await malformed.step(tracks)).failed, true, 'malformed JSON'); assert.equal(malformed.titles.size, 0);
  const missing = new AppleLookup({ fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
  assert.equal((await missing.step(tracks)).failed, false, '404 is a completed answer');
  const slow = new AppleLookup({ fetch: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    stepLimitMs: 50, timeoutMs: 1000 });
  const started = Date.now(); const late = await slow.step(tracks);
  assert.ok(Date.now() - started < 500, 'step limit'); assert.equal(slow.titles.size, 0);
  assert.equal(late.failed, true, 'not finished in time');
});

// Resolver integration with Spotify metadata fixtures
function response(entries) {
  const kinds = new Map();
  for (const { kind, uri: u, status = 200, value } of entries) {
    if (!kinds.has(kind)) kinds.set(kind, []);
    kinds.get(kind).push(ld(3, concat(ld(1, vi(1, status)), ld(2, u), value !== undefined ? ld(3, ld(2, value)) : null)));
  }
  return concat([...kinds].map(([kind, list]) => ld(2, concat(vi(2, kind), ...list))));
}
const trackValue = t => concat(ld(2, t.name), ld(3, concat(ld(1, uriToGID(t.albumURI)), ld(2, t.albumName ?? 'Shitsumon EP'))),
  vi(5, t.number), vi(6, t.disc), vi(7, t.duration), ld(10, concat(ld(1, 'isrc'), ld(2, t.isrc))), ...(t.performanceLanguages ?? []).map(l => ld(22, l)),
  t.originalTitle ? ld(27, t.originalTitle) : null);
const albumValue = (a, withUPC = true) => concat(ld(2, a.name), withUPC && a.upc ? ld(10, concat(ld(1, 'upc'), ld(2, a.upc))) : null,
  ld(11, concat(...a.tracks.map(t => ld(3, ld(1, uriToGID(t)))))));
function resolverFixture({ enabled = true, strict = false, appleFetch } = {}) {
  const records = new Map([[uri('track', 1), track()], [uri('track', 2), track({ uri: uri('track', 2), name: '原曲', number: 6 })],
    [uri('track', 3), track({ uri: uri('track', 3), name: 'Third', number: 8 })], [uri('album', 1), album()]]);
  const spotify = [];
  const request = async entities => { spotify.push(entities.map(e => e.uri));
    return response(entities.map(e => { const r = records.get(e.uri), kind = e.kinds[0];
      return { uri: e.uri, kind, status: r ? 200 : 404, value: r ? kind === 10 ? trackValue(r) : kind === 9 ? albumValue(r) : ld(2, r.name) : undefined }; })); };
  const net = fakeFetch(appleFetch ?? (async () => ok({ results: [collection(1, 3), song(1), song(1, { trackNumber: 3, trackName: '別名', trackTimeMillis: 100000 })] })));
  const apple = new AppleLookup({ fetch: net.fetch, isEnabled: () => enabled });
  const resolver = new Resolver({ request, store: { getArtistNames: () => new Map() }, isStrict: () => strict, apple });
  return { resolver, net, spotify, apple };
}
test('resolver adopts the Apple title and album name for Latin tracks only, keeping URIs and field 27', async () => {
  const { resolver, net } = resolverFixture();
  const result = await resolver.resolve([uri('track', 1), uri('track', 2), uri('track', 3), uri('album', 1)]);
  const t1 = result.tracks.get(uri('track', 1));
  assert.equal(t1.name, '質問、恋って何でしょうか?'); assert.equal(t1.albumName, '質問、恋って何でしょうか?');
  assert.equal(t1.albumURI, uri('album', 1)); assert.equal(t1.originalTitle, 'Shitsumon');
  assert.equal(result.tracks.get(uri('track', 2)).name, '原曲', 'Spotify CJK name untouched');
  assert.equal(result.tracks.get(uri('track', 3)).name, 'Third', 'no Apple song at that position');
  assert.equal(result.albums.get(uri('album', 1)).name, '質問、恋って何でしょうか?', 'same-URI album rename');
  assert.equal(result.complete, true); assert.equal(net.calls.length, 1);
});
test('resolver output with the switch off equals the output without Apple', async () => {
  const off = resolverFixture({ enabled: false });
  const plain = new Resolver({ request: off.resolver.request, store: { getArtistNames: () => new Map() } });
  const uris = [uri('track', 1), uri('track', 3), uri('album', 1)];
  const a = await off.resolver.resolve(uris), b = await plain.resolve(uris);
  assert.deepEqual([...a.tracks], [...b.tracks]); assert.deepEqual([...a.albums], [...b.albums]);
  assert.equal(off.net.calls.length, 0);
});
test('Apple failures block delivery only in strict mode', async () => {
  for (const appleFetch of [async () => { throw new TypeError('Failed to fetch'); }, async () => ({ ok: false, status: 429, json: async () => ({}) })]) {
    const passed = resolverFixture({ strict: false, appleFetch });
    const loose = await passed.resolver.resolve([uri('track', 1)]);
    assert.equal(loose.complete, true); assert.equal(loose.failures.length, 0);
    assert.equal(loose.tracks.get(uri('track', 1)).name, 'Shitsumon');
    const { resolver } = resolverFixture({ strict: true, appleFetch });
    const result = await resolver.resolve([uri('track', 1)]);
    assert.equal(result.complete, false); assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].code, 'JPT_APPLE_FAILED');
  }
  const none = resolverFixture({ strict: true, appleFetch: async () => ok({ results: [] }) });
  const result = await none.resolver.resolve([uri('track', 1)]);
  assert.equal(result.complete, true, 'Apple without the song is no failure');
});
test('album entries without a UPC field are not fetched again (caches are cleared per version)', async () => {
  const { resolver, spotify, net } = resolverFixture();
  const stale = parseAlbum(albumValue(album(), false), uri('album', 1)); delete stale.upc;
  resolver.cache.set(uri('album', 1), stale);
  await resolver.resolve([uri('track', 1)]);
  assert.equal(spotify.filter(batch => batch.includes(uri('album', 1))).length, 0);
  assert.equal(net.calls.length, 0);
});
test('ALBUM_V4 field 10 UPC is parsed; other external IDs are ignored', () => {
  const value = concat(ld(2, 'A'), ld(10, concat(ld(1, 'ean'), ld(2, '1'))), ld(10, concat(ld(1, 'upc'), ld(2, '0123'))));
  assert.equal(parseAlbum(value, uri('album', 1)).upc, '0123');
  assert.equal(parseAlbum(ld(2, 'A'), uri('album', 1)).upc, '');
});
test('Apple lookup setting defaults on and persists', () => {
  const data = new Map(); const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const settings = createSettings(storage);
  assert.equal(settings.appleLookup, true);
  settings.update({ appleLookup: false });
  assert.equal(createSettings(storage).appleLookup, false);
});

// Display layer: an Apple album name goes only onto the album reference with the matched album URI.
test('Apple album names rename only the matched album; URIs and field 27 stay', async () => {
  const t = uri('track', 1), a = uri('album', 1), other = uri('album', 9);
  const preferred = { uri: t, name: '質問', originalTitle: 'Shitsumon', versionTitle: '', albumName: '質問 - EP', albumURI: a, appleAlbum: true, artists: [] };
  const transformer = createTransformer({ resolver: { ingest() {}, resolve: async () => ({ tracks: new Map([[t, preferred]]), sourceTracks: new Map(), albums: new Map(), artistNames: new Map(), failures: [] }) },
    store: { getPrevious: () => ({}), commit: async delta => { await delta.prepare?.({ getPrevious: () => ({}) }); } } });
  const entry = (kind, value) => ld(2, concat(vi(2, kind), ld(3, concat(ld(1, vi(1, 200)), ld(2, t), ld(3, concat(ld(1, 'type'), ld(2, value)))))));
  const identity = parent => concat(ld(2, 'Shitsumon'), ld(4, concat(ld(1, 'Shitsumon EP'), ld(2, parent))));
  const v4 = album => concat(ld(2, 'Shitsumon'), ld(3, concat(ld(1, uriToGID(album)), ld(2, 'Shitsumon EP'))), ld(27, 'Shitsumon'));
  for (const [parent, renamed] of [[a, true], [other, false]]) {
    const out = decode(await transformer.rewriteMetadata(concat(entry(178, identity(parent)), entry(10, v4(parent))))).entries;
    const trait = out.find(e => e.kind === 178).value, track = out.find(e => e.kind === 10).value;
    const p = fields(trait).find(f => f.field === 4).data;
    assert.equal(text(fields(trait).find(f => f.field === 2)), '質問');
    assert.equal(text(fields(p).find(f => f.field === 1)), renamed ? '質問 - EP' : 'Shitsumon EP');
    assert.equal(text(fields(p).find(f => f.field === 2)), parent, 'parent URI unchanged');
    const ref = fields(track).find(f => f.field === 3).data;
    assert.equal(text(fields(ref).find(f => f.field === 2)), renamed ? '質問 - EP' : 'Shitsumon EP');
    assert.equal(text(fields(track).find(f => f.field === 27)), 'Shitsumon', 'field 27 unchanged');
  }
  const json = await transformer.rewriteJSON({ data: { trackUnion: { uri: t, name: 'Shitsumon', albumOfTrack: { uri: other, name: 'Shitsumon EP' } } } });
  assert.equal(json.data.trackUnion.name, '質問'); assert.equal(json.data.trackUnion.albumOfTrack.name, 'Shitsumon EP');
  assert.equal(json.data.trackUnion.albumOfTrack.uri, other);
});
test('the lookup cache scope is lookup-v2, so lookups stored by earlier versions are not read', () => {
  const resolver = new Resolver({ request: async () => new Uint8Array(), store: { getArtistNames: () => new Map() }, scope: 'US:premium' });
  assert.equal(resolver.scope, 'lookup-v2:zh-Hans,ja:US:premium');
});

test('kana punctuation and length or voice marks are not language evidence', () => {
  for (const value of ['・', 'ー', 'ｰ', 'ﾞ', 'ﾟ', '\u3099', 'A・B', '＄・￥・€ - Death Hardcore Remix']) {
    assert.equal(hasCJK(value), false, value);
    assert.equal(japaneseNameCandidate(value), false, value);
    assert.equal(appleEntry(track({ name: value }), album()), true);
    assert.equal(appleChoice(track({ performanceLanguages: ['ja'] }), album(), [collection(1, 3), song(1, { trackName: value })]), undefined);
    assert.equal(appleChoice(track(), album(), [collection(1, 3), song(1, { collectionName: value })]).albumName, undefined);
  }
  for (const name of ['FX戦士くるみちゃん', 'ナナヲアカリ', 'ﾅ', 'ㇰ', '한', 'あ', 'ヿ']) assert.ok(hasCJK(name), name);
  assert.equal(japaneseNameCandidate('カナ'), false);
});

test('strip only the exact Apple album suffix, never the song name', () => {
  for (const suffix of [' - EP', ' - Single', ' - EP Live', ' - ep', '（EP）']) {
    const value = '名前' + suffix;
    const choice = appleChoice(track(), album(), [collection(1, 3), song(1, { trackName: value, collectionName: value })]);
    assert.equal(choice.name, value);
    assert.equal(choice.albumName, [' - EP', ' - Single'].includes(suffix) ? '名前' : value);
  }
});

test('opening an album first verifies its own recording and reuses the UPC for later songs', async () => {
  const { resolver, net } = resolverFixture();
  const a = album().uri;
  const result = await resolver.resolve([a]);
  assert.equal(result.albums.get(a).name, '質問、恋って何でしょうか?');
  assert.equal(result.albums.get(a).uri, a);
  assert.equal(result.tracks.size, 0);
  assert.equal((await resolver.resolve([track().uri])).tracks.get(track().uri).albumName, result.albums.get(a).name);
  assert.equal(net.calls.length, 1);
});

test('album-only lookup rejects an unverified position or duration and respects strict mode', async () => {
  for (const bad of [{ trackNumber: 9 }, { trackTimeMillis: 103000 }]) {
    const { resolver } = resolverFixture({ appleFetch: async () => ok({ results: [collection(1, 3, '別名'), song(1, bad)] }) });
    assert.equal((await resolver.resolve([album().uri])).albums.get(album().uri).name, album().name);
  }
  for (const strict of [true, false]) {
    const { resolver } = resolverFixture({ strict, appleFetch: async () => ({ status: 403 }) });
    assert.equal((await resolver.resolve([album().uri])).complete, !strict);
  }
});

test('album-only lookup skips CJK, missing UPC and recordings from other releases', async () => {
  for (const extra of [{ name: '原名' }, { upc: '' }, { uri: uri('album', 7) }]) {
    const { resolver, net } = resolverFixture();
    const a = album(extra);
    resolver.cache.set(a.uri, a);
    await resolver.resolve([a.uri]);
    assert.equal(net.calls.length, 0);
  }
});
