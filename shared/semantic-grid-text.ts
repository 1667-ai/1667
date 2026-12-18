// Tokens and sparse tf-idf vectors of the part previews. Words come from
// Intl.Segmenter, so Latin, Japanese, Arabic and Thai text all work.

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "word" });
const LATIN = /^[\p{Script=Latin}'’]+$/u;
const HIRAGANA_ONLY = /^[\p{Script=Hiragana}ー]+$/u;
const ARABIC = /^[\p{Script=Arabic}\p{M}]+$/u;
const NUMERIC = /^[\p{N}\p{P}\p{S}_]+$/u;
const MAX_TEXT_UNITS = 400;
const MAX_DOCUMENT_FREQUENCY_SHARE = 0.5;
const TOKEN_CACHE_LIMIT = 40_000;
const CUT_PREVIEW_UNITS = 99;
const CJK_ONLY = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
const SENTENCE_END = /[.!?…:;"“”«»‘'(\[—–-]$/u;

/** A capitalized word that does not open a sentence: a name. */
function isInnerCapital(text: string, index: number, word: string): boolean {
  const first = [...word][0]!;
  if (first === first.toLowerCase() || first !== first.toUpperCase()) return false;
  const before = text.slice(0, index).trimEnd();
  return before !== "" && !SENTENCE_END.test(before);
}

const STOP_WORDS = new Set(
  (
    "the and but for with from that this these those was were been being are has had have not nor then than when what which " +
    "where while who whom why how into onto out off over under again once only own same too very can will just said would could " +
    "should all any some each other about after before through more most such here there also did does doing because until " +
    "against between both few her his him she they them their its our your you yours one two three four six upon like still " +
    "even back down away across along around without within toward towards looked look come came went asked meant anyway " +
    "close first old day name put took made let got know knew thought never always last long nothing something every another " +
    "enough already least half moment above below behind beneath whenever though himself herself itself myself yourself " +
    "themselves don didn doesn isn wasn weren won wouldn couldn shouldn whoever whatever whichever else yes yeah okay " +
    "maybe perhaps really quite rather almost ever much many well now then soon later again away never anything everything " +
    "someone anyone everyone nobody somebody something sometimes suddenly finally slowly quickly simply only even just " +
    "ill ive youll youve youd theyll theyve theyd hed shed wed weve cant wont dont didnt isnt wasnt wouldnt couldnt shouldnt " +
    "arent werent hasnt havent hadnt lets thats theres heres whats hows hes shes its itll " +
    "either neither however although instead whether whose among beside besides during since thing things " +
    "get gets getting going gone goes means mean seemed seem seems tell told say says saying see saw seen way ways " +
    "أن إلى على في من عن مع هذا هذه ذلك التي الذي كان كانت ثم لكن قد لم لا ما هو هي هم كل بعد قبل حتى عندما كما إذا أو " +
    "بين قال وقال قالت حين عند أنا أنت نحن هنا هناك لقد إلا فقط ذات دون منذ خلال حول نحو لدى عليه عليها إليه إليها منه منها " +
    "به بها له لها فيه فيها معه معها كانوا يكون تكون ليس لكنه لكنها وكان وكانت ولم ولا وما وهو وهي"
  ).split(" ")
);

export interface CachedTokens {
  /** Folded key of each word, in order. */
  readonly keys: readonly string[];
  /** Surface form (original case) of each word, aligned with `keys`. */
  readonly surfaces: readonly string[];
  /** 1 when the word is capitalized inside a sentence: a name. */
  readonly proper: readonly number[];
}

const tokenCache = new Map<string, CachedTokens>();

function foldWord(word: string): string | null {
  let key = word.normalize("NFC").toLowerCase();
  if (NUMERIC.test(key)) return null;
  if (LATIN.test(key)) {
    key = key.replace(/['’]s$/u, "").replace(/['’]/gu, "");
    if (key.length < 3 || STOP_WORDS.has(key)) return null;
    if (key.length > 5 && key.endsWith("ies")) key = `${key.slice(0, -3)}y`;
    else if (key.length > 4 && key.endsWith("s") && !key.endsWith("ss") && !key.endsWith("us")) key = key.slice(0, -1);
    return STOP_WORDS.has(key) ? null : key;
  }
  if (HIRAGANA_ONLY.test(key)) return key.length <= 2 ? null : key;
  if (ARABIC.test(key)) {
    // Light stemming: the definite article prefix would split one word in two.
    if (key.length > 4 && key.startsWith("ال")) key = key.slice(2);
    else if (key.length > 5 && key.startsWith("وال")) key = key.slice(3);
    return key.length < 2 || STOP_WORDS.has(key) ? null : key;
  }
  return key.length === 0 || STOP_WORDS.has(key) ? null : key;
}

export function tokenizeGridText(text: string): CachedTokens {
  const cached = tokenCache.get(text);
  if (cached !== undefined) return cached;
  const source = text.length > MAX_TEXT_UNITS ? text.slice(0, MAX_TEXT_UNITS) : text;
  // A preview cuts at 100 units, often inside a word: that last word is not a word.
  const cut = text.length >= CUT_PREVIEW_UNITS;
  const keys: string[] = [];
  const surfaces: string[] = [];
  const proper: number[] = [];
  for (const segment of SEGMENTER.segment(source)) {
    if (segment.isWordLike !== true) continue;
    if (cut && segment.index + segment.segment.length >= source.length) continue;
    const key = foldWord(segment.segment);
    if (key === null) continue;
    keys.push(key);
    surfaces.push(segment.segment.normalize("NFC").replace(/['’]s$/u, ""));
    proper.push(isInnerCapital(source, segment.index, segment.segment) ? 1 : 0);
  }
  const tokens = { keys, surfaces, proper };
  if (tokenCache.size >= TOKEN_CACHE_LIMIT) tokenCache.clear();
  tokenCache.set(text, tokens);
  return tokens;
}

/** Words, then pairs of neighbouring words: a shared phrase says more than a shared word, so near-copies stand out. */
function termsOfTokens(tokens: CachedTokens): CachedTokens {
  const { keys, surfaces } = tokens;
  if (keys.length < 2) return tokens;
  return {
    keys: [...keys, ...keys.slice(1).map((key, at) => `${keys[at]} ${key}`)],
    surfaces: [...surfaces, ...surfaces.slice(1).map((surface, at) => `${surfaces[at]}${CJK_ONLY.test(surface) ? "" : " "}${surface}`)],
    proper: tokens.proper
  };
}

export function isFillerGridWord(word: string): boolean {
  return foldWord(word) === null;
}

/** Sparse unit-length tf-idf vectors in compressed row form. */
export interface GridTextModel {
  readonly count: number;
  readonly indptr: Int32Array;
  readonly indices: Int32Array;
  readonly values: Float32Array;
  /** Parts that hold each term. */
  readonly documentFrequency: Int32Array;
  readonly terms: readonly string[];
  /** Original spelling of each term, as first seen. */
  readonly surfaces: readonly string[];
  /** Share of the uses of a term that are capitalized inside a sentence. */
  readonly properShare: Float32Array;
  /** 1 for a term that is a pair of words, 0 for a single word. */
  readonly isPair: Uint8Array;
  /** Parts that hold a word, for every word including the ones the vectors drop. */
  readonly frequencyOfKey: ReadonlyMap<string, number>;
  /** Word keys of each part, in order, before the document-frequency limits. */
  readonly tokens: readonly CachedTokens[];
}

export function buildGridTextModel(texts: readonly string[]): GridTextModel {
  const count = texts.length;
  const tokens = texts.map(tokenizeGridText);
  const termOf = new Map<string, number>();
  const frequency: number[] = [];
  const terms: string[] = [];
  const surfaces: string[] = [];
  const seenAt: number[] = [];
  const uses: number[] = [];
  const properUses: number[] = [];
  for (let doc = 0; doc < count; doc += 1) {
    const { keys, surfaces: forms } = termsOfTokens(tokens[doc]!);
    for (let at = 0; at < keys.length; at += 1) {
      const key = keys[at]!;
      let id = termOf.get(key);
      if (id === undefined) {
        id = terms.length;
        termOf.set(key, id);
        terms.push(key);
        surfaces.push(forms[at]!);
        frequency.push(0);
        seenAt.push(-1);
        uses.push(0);
        properUses.push(0);
      }
      uses[id]! += 1;
      if (at < tokens[doc]!.proper.length && tokens[doc]!.proper[at] === 1) properUses[id]! += 1;
      if (seenAt[id] !== doc) {
        seenAt[id] = doc;
        frequency[id]! += 1;
      }
    }
  }
  const maxFrequency = Math.max(2, Math.floor(count * MAX_DOCUMENT_FREQUENCY_SHARE));
  // Dense renumbering of the kept terms keeps the vectors small.
  const keptId = new Int32Array(terms.length).fill(-1);
  const keptTerms: string[] = [];
  const keptSurfaces: string[] = [];
  const keptFrequency: number[] = [];
  const keptSource: number[] = [];
  for (let id = 0; id < terms.length; id += 1) {
    const df = frequency[id]!;
    if (df < 2 || df > maxFrequency) continue;
    keptId[id] = keptTerms.length;
    keptTerms.push(terms[id]!);
    keptSurfaces.push(surfaces[id]!);
    keptFrequency.push(df);
    keptSource.push(id);
  }
  const indptr = new Int32Array(count + 1);
  const rowIndices: number[][] = [];
  const rowCounts: number[][] = [];
  let nonZero = 0;
  for (let doc = 0; doc < count; doc += 1) {
    const local = new Map<number, number>();
    for (const key of termsOfTokens(tokens[doc]!).keys) {
      const id = keptId[termOf.get(key)!]!;
      if (id >= 0) local.set(id, (local.get(id) ?? 0) + 1);
    }
    const ordered = [...local.keys()].sort((a, b) => a - b);
    rowIndices.push(ordered);
    rowCounts.push(ordered.map((id) => local.get(id)!));
    nonZero += ordered.length;
    indptr[doc + 1] = nonZero;
  }
  const indices = new Int32Array(nonZero);
  const values = new Float32Array(nonZero);
  for (let doc = 0; doc < count; doc += 1) {
    const base = indptr[doc]!;
    const ids = rowIndices[doc]!;
    let norm = 0;
    for (let at = 0; at < ids.length; at += 1) {
      const weight = (1 + Math.log(rowCounts[doc]![at]!)) * Math.log((count + 1) / keptFrequency[ids[at]!]!);
      indices[base + at] = ids[at]!;
      values[base + at] = weight;
      norm += weight * weight;
    }
    norm = Math.sqrt(norm) || 1;
    for (let at = 0; at < ids.length; at += 1) values[base + at]! /= norm;
  }
  return {
    count, indptr, indices, values,
    documentFrequency: Int32Array.from(keptFrequency),
    terms: keptTerms, surfaces: keptSurfaces,
    properShare: Float32Array.from(keptSource, (id) => properUses[id]! / Math.max(1, uses[id]!)),
    isPair: Uint8Array.from(keptTerms, (term) => (term.includes(" ") ? 1 : 0)),
    frequencyOfKey: new Map(terms.map((term, id) => [term, frequency[id]!] as const)),
    tokens
  };
}
