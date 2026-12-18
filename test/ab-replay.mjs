// Offline A/B replay (plan section 9.1, Mac): runs one extension source's Resolver on recorded Spotify metadata and
// iTunes Lookup responses. Missing responses are fetched live once and recorded, so both sources replay the same bytes.
// Usage: node test/ab-replay.mjs <src dir> <cache dir> <requests file> <out.json> [--apple] [--offline] [--apple-fail=<status|network>]
//        env AB_SPOTIFY_TOKEN_FILE for live recording. Requests: one line per page, "<kinds>\t<uri> <uri> ...".
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [src, cacheDir, requestsFile, outFile, ...flags] = process.argv.slice(2);
const offline = flags.includes('--offline'), useApple = flags.includes('--apple');
const appleFail = flags.find(f => f.startsWith('--apple-fail='))?.split('=')[1];
const { Resolver } = await import(resolve(src, 'resolver.mjs'));
const { ld, vi, concat, encodeRequest } = await import(resolve(src, 'wire.mjs'));
const spotifyPath = join(cacheDir, 'spotify.json'), applePath = join(cacheDir, 'apple.json');
const spotify = existsSync(spotifyPath) ? JSON.parse(readFileSync(spotifyPath, 'utf8')) : {};
const apple = existsSync(applePath) ? JSON.parse(readFileSync(applePath, 'utf8')) : {};
const token = process.env.AB_SPOTIFY_TOKEN_FILE ? readFileSync(process.env.AB_SPOTIFY_TOKEN_FILE, 'utf8').trim() : undefined;
const stats = { spotifyRequests: 0, spotifyLive: 0, appleRequests: 0, appleLive: 0, misses: 0 };
const text = new TextEncoder();

// Spotify extended-metadata from the recorded entries ("<language>|<uri>|<kind>" -> base64 entry, empty: absent)
async function request(entities, language = 'zh-Hans') {
  stats.spotifyRequests++;
  const wanted = entities.flatMap(e => e.kinds.map(kind => [e.uri, kind]));
  const key = ([uri, kind]) => `${language}|${uri}|${kind}`;
  const missing = wanted.filter(w => !(key(w) in spotify));
  if (missing.length) {
    stats.misses += missing.length;
    if (offline || !token) { const e = new Error('offline'); e.offline = true; throw e; }
    const header = concat(ld(1, text.encode('US')), ld(2, text.encode('premium')));
    const byURI = new Map(); for (const [uri, kind] of missing) byURI.set(uri, [...(byURI.get(uri) ?? []), kind]);
    const body = encodeRequest([...byURI].map(([uri, kinds]) => ({ uri, kinds })), { header });
    const response = await fetch('https://spclient.wg.spotify.com/extended-metadata/v0/extended-metadata', { method: 'POST', body,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-protobuf', Accept: 'application/x-protobuf', 'Accept-Language': language } });
    if (!response.ok) { const e = new Error(`HTTP ${response.status}`); e.status = response.status; throw e; }
    const { fields, text: str } = await import(resolve(src, 'wire.mjs'));
    const found = {};
    for (const array of fields(new Uint8Array(await response.arrayBuffer()))) {
      if (array.field !== 2) continue;
      const parts = fields(array.data), kind = parts.find(f => f.field === 2 && f.wire === 0)?.value;
      for (const part of parts) if (part.field === 3) {
        const uri = str(fields(part.data).find(f => f.field === 2));
        if (uri) found[`${language}|${uri}|${kind}`] = Buffer.from(part.data).toString('base64');
      }
    }
    for (const w of missing) spotify[key(w)] = found[key(w)] ?? '';
    stats.spotifyLive++;
  }
  const byKind = new Map();
  for (const w of wanted) { const entry = spotify[key(w)]; if (!entry) continue; byKind.set(w[1], [...(byKind.get(w[1]) ?? []), Buffer.from(entry, 'base64')]); }
  return concat([...byKind].map(([kind, list]) => ld(2, concat(vi(2, kind), ...list.map(e => ld(3, new Uint8Array(e)))))));
}

// iTunes Lookup from the recorded bodies (URL -> {status, body})
async function appleFetch(url) {
  stats.appleRequests++;
  if (appleFail === 'network') throw new TypeError('Failed to fetch');
  if (appleFail) return { ok: false, status: Number(appleFail), json: async () => ({}) };
  if (!(url in apple)) {
    if (offline) throw new TypeError('offline');
    const response = await fetch(url);
    apple[url] = { status: response.status, body: response.ok ? await response.text() : '' };
    stats.appleLive++;
  }
  const { status, body } = apple[url];
  return { ok: status >= 200 && status < 300, status, json: async () => JSON.parse(body) };
}

let lookup;
if (useApple) {
  const { AppleLookup } = await import(resolve(src, 'apple.mjs'));
  lookup = new AppleLookup({ fetch: appleFetch, ...(flags.includes('--record') ? { stepLimitMs: 600000, timeoutMs: 120000 } : {}) });
}
const resolver = new Resolver({ request, store: { getArtistNames: () => new Map() }, apple: lookup });
const out = {}, timings = [];
for (const line of readFileSync(requestsFile, 'utf8').split('\n')) {
  const [, list] = line.split('\t'); if (!list) continue;
  const uris = list.split(' ');
  const started = performance.now();
  const result = await resolver.resolve(uris);
  timings.push(Math.round(performance.now() - started));
  for (const uri of uris) {
    const t = result.tracks.get(uri), a = result.albums.get(uri);
    if (t) out[uri] = { name: t.name, albumName: t.albumName, albumURI: t.albumURI, originalTitle: t.originalTitle, versionTitle: t.versionTitle,
      artists: (t.artists ?? []).map(x => [result.artistNames.get(x.uri) || x.name, x.uri]) };
    else if (a) out[uri] = { name: a.name, originalTitle: a.originalTitle };
  }
}
if (!offline) { writeFileSync(spotifyPath, JSON.stringify(spotify)); writeFileSync(applePath, JSON.stringify(apple)); }
writeFileSync(outFile, JSON.stringify({ stats: { ...stats, ...lookup?.stats() }, timings, apple: lookup ? Object.fromEntries(lookup.titles) : {}, out }, null, 1));
console.log(JSON.stringify(stats));
