// Punctuation, length marks and voicing marks alone do not establish a Japanese name.
const kanjiOrHiragana = /[\u3041-\u3096\u309f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const katakana = /[\u30a1-\u30fa\u30ff\u31f0-\u31ff\uff66-\uff6f\uff71-\uff9d]/;
const hangul = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
export const japaneseNameCandidate = value => kanjiOrHiragana.test(value ?? '');
export const kanaOrKanji = value => japaneseNameCandidate(value) || katakana.test(value ?? '');
export const hasCJK = value => kanaOrKanji(value) || hangul.test(value ?? '');
