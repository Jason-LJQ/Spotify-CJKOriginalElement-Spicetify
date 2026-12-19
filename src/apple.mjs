// Apple Music lookup (plan step 5, Mac): iTunes Lookup by the Spotify album UPC, after the Spotify lookups of
// one response. Results stay in process memory. A failure passes through, except in strict mode, where a step that
// did not finish in time or had a failed request blocks the response (the resolver decides).

export const APPLE_LOOKUP = 'https://itunes.apple.com/lookup';
const STEP_LIMIT_MS = 5000, REQUEST_TIMEOUT_MS = 3000, CONCURRENCY = 10;
const kanjiOrHiragana = value => /[\u3040-\u309f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(value ?? '');
const kanaOrKanji = value => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f]/.test(value ?? '');
const hasCJK = value => /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff66-\uff9f]/.test(value ?? '');
const prefixed = (name, base) => !!base?.trim() && name.toLowerCase().startsWith(base.trim().toLowerCase());

// Field 22 is ja, und or missing; Spotify disc, number and duration are zigzag-encoded (raw / 2).
export function appleEntry(track, album) {
  if (!track?.name || hasCJK(track.name)) return false;
  const languages = track.performanceLanguages ?? [];
  if (languages.length && !languages.some(l => l === 'ja' || l === 'und')) return false;
  return !!(album?.upc && album.tracks?.length && track.disc && track.number && track.duration);
}

// Plan "曲名·Mac" 1-4, then the album name from the song row.
export function appleChoice(track, album, results) {
  const disc = Math.floor(track.disc / 2), number = Math.floor(track.number / 2), duration = Math.floor(track.duration / 2);
  const collections = new Set(results.filter(x => x?.wrapperType === 'collection' && x.trackCount === album.tracks.length).map(x => x.collectionId));
  if (!collections.size) return undefined;
  const matches = results.filter(x => x?.wrapperType === 'track' && collections.has(x.collectionId) && x.discNumber === disc
    && x.trackNumber === number && Number.isFinite(x.trackTimeMillis) && Math.abs(x.trackTimeMillis - duration) <= 2000);
  const ja = (track.performanceLanguages ?? []).includes('ja');
  const song = matches.find(x => typeof x.trackName === 'string' && (ja ? kanaOrKanji(x.trackName) : kanjiOrHiragana(x.trackName))
    && !prefixed(x.trackName, track.originalTitle || track.name));
  if (!song) return undefined;
  const albumName = typeof song.collectionName === 'string' && kanaOrKanji(song.collectionName)
    && !prefixed(song.collectionName, album.originalTitle || album.name) ? song.collectionName : undefined;
  return { name: song.trackName, albumName };
}

export class AppleLookup {
  constructor({ fetch: send, isEnabled = () => true, log = () => {}, stepLimitMs = STEP_LIMIT_MS, timeoutMs = REQUEST_TIMEOUT_MS }) {
    this.send = send; this.isEnabled = isEnabled; this.log = log; this.stepLimitMs = stepLimitMs; this.timeoutMs = timeoutMs;
    this.results = new Map();      // UPC -> iTunes results (empty: none)
    this.titles = new Map();       // track URI -> { name, albumName }
    this.albumNames = new Map();   // Spotify album URI -> Apple album name of an adopted track
    this.requests = 0;
  }
  clear() { this.results.clear(); this.titles.clear(); this.albumNames.clear(); }
  stats() { return { appleRequests: this.requests, appleAlbums: this.results.size, appleTitles: this.titles.size }; }
  async fetchUPC(upc, run) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      this.requests++; run.requests++;
      const response = await this.send(`${APPLE_LOOKUP}?upc=${encodeURIComponent(upc)}&entity=song&country=jp`,
        { method: 'GET', credentials: 'omit', cache: 'no-store', signal: controller.signal });
      if (response.status === 403 || response.status === 429) { run.stopped = true; run.failed = true; return; }
      if (response.status === 404) return;
      if (!response.ok) { run.failed = true; return; }
      const body = await response.json();
      if (Array.isArray(body?.results)) this.results.set(upc, body.results);
      else run.failed = true;
    } catch { run.failed = true; /* Failures are not cached. */ }
    finally { clearTimeout(timer); }
  }
  // tracks: URI -> { own, album } with album the Spotify source album (with UPC and track list).
  // Returns { failed }: true when the step did not finish in time or a request failed (no match is not a failure).
  async step(tracks) {
    if (!this.isEnabled() || !tracks.size) return { failed: false };
    const run = { stopped: false, failed: false, requests: 0 }, started = Date.now();
    const upcs = [...new Set([...tracks.values()].map(t => t.album.upc))].filter(upc => !this.results.has(upc));
    const queue = [...upcs];
    const worker = async () => { while (queue.length && !run.stopped) await this.fetchUPC(queue.shift(), run); };
    let timer, timedOut = false;
    const deadline = new Promise(resolve => { timer = setTimeout(() => { timedOut = true; resolve(); }, this.stepLimitMs); });
    await Promise.race([Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker)), deadline]);
    clearTimeout(timer);
    let adopted = 0;
    for (const [uri, { own, album }] of tracks) {
      const results = this.results.get(album.upc);
      const choice = results && appleChoice(own, album, results);
      if (!choice) continue;
      adopted++;
      this.titles.set(uri, choice);
      if (choice.albumName && own.albumURI) this.albumNames.set(own.albumURI, choice.albumName);
    }
    this.log('apple-step', { ms: Date.now() - started, requests: run.requests, albums: upcs.length, tracks: tracks.size, adopted, stopped: run.stopped, failed: run.failed, timedOut });
    return { failed: run.failed || timedOut };
  }
}
