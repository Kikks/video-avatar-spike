/**
 * Turn written text into an expected sequence of mouth shapes.
 *
 * WHY THIS EXISTS
 * The Realtime API emits no phoneme timings, so mouth shapes have to be inferred from the
 * audio. Measured, that inference gets *timing* right and *identity* wrong: the mouth opens
 * and closes with the voice, but which shape it makes is close to a coin toss, and the two
 * cues a listener most readily notices — lips meeting on p/b/m and rounding on oo/oh — are
 * the ones spectral analysis is worst at.
 *
 * But the API DOES stream the text, via response.output_audio_transcript.delta. Text is a
 * near-perfect source of *identity* and carries no timing at all. The two failure modes are
 * complementary, so this module extracts the shape sequence from the text and the driver
 * advances through it using energy peaks in the audio as a syllable clock.
 *
 * This is grapheme-to-viseme by rule, not a pronunciation dictionary: it is wrong about
 * "though" and "colonel", and that is an acceptable trade for ~120 lines and no data file.
 * Errors are per-syllable and transient, and the acoustic estimate is still blended in
 * underneath, so a wrong guess costs one frame of a slightly-off vowel rather than a stall.
 */
import type { VisemeName } from "./lipsync";

export type TextViseme = {
  /** Mouth shape for this unit. */
  viseme: VisemeName;
  /** True for syllable nuclei (vowels). The energy clock advances on these. */
  nucleus: boolean;
  /** Relative duration weight; closures are brief, stressed vowels longer. */
  weight: number;
};

/** Vowel spellings -> the mouth shape they land on, longest match first. */
const VOWEL_RULES: Array<[RegExp, VisemeName]> = [
  [/^(oo|ou|ew|ue|ui|oe)/, "U"],
  [/^(oa|ow|oi|oy|o[re]|au|aw|al)/, "O"],
  [/^(ee|ea|ie|ey|y)/, "I"],
  // "are/air/ear" is the E-ish vowel of care and bare...
  [/^(are|air|ear)/, "E"],
  // ...but "ar" before a consonant is the open vowel of car, park, hard. Getting these
  // the wrong way round is very visible: open vowels are the largest mouth shape there is.
  [/^ar(?![aeiou])/, "aa"],
  [/^(ai|ay|ei|eigh)/, "E"],
  [/^(igh|ie)/, "aa"],
  [/^a/, "aa"],
  [/^e/, "E"],
  [/^i/, "I"],
  [/^o/, "O"],
  [/^u/, "U"],
];

/** Consonant spellings -> mouth shape. Order matters: digraphs before singles. */
const CONSONANT_RULES: Array<[RegExp, VisemeName]> = [
  [/^(ch|tch|j|dge|ge)/, "CH"],
  [/^(sh|ti(?=on)|ci(?=ous))/, "CH"],
  [/^th/, "TH"],
  [/^(ph|f|v)/, "FF"],
  [/^(s|z|c(?=[eiy])|x)/, "SS"],
  [/^(p|b|m)/, "PP"],          // the bilabials — lips actually meet
  [/^(wh?o)/, "U"],
  [/^(w|wh|qu)/, "U"],
  [/^r/, "RR"],
  [/^(n|ng)/, "nn"],
  [/^(k|c|g|q)/, "kk"],
  [/^(t|d|l)/, "DD"],
  [/^h/, "sil"],
];

/**
 * Split a word into rough syllable-ish units and emit a viseme for each.
 * Consonant clusters collapse to their most visible member: a listener sees the /p/ in
 * "spr", not the /s/ or the /r/.
 */
function wordToVisemes(word: string, out: TextViseme[]): void {
  let i = 0;
  const w = word.toLowerCase();
  let sawNucleusInWord = false;
  while (i < w.length) {
    const rest = w.slice(i);

    // Silent trailing 'e' ("time", "make") — it changes the vowel, it is not a shape.
    if (rest === "e" && sawNucleusInWord) break;

    let matched = false;
    for (const [re, viseme] of VOWEL_RULES) {
      const m = re.exec(rest);
      if (m) {
        out.push({ viseme, nucleus: true, weight: 1 });
        sawNucleusInWord = true;
        i += m[0].length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    for (const [re, viseme] of CONSONANT_RULES) {
      const m = re.exec(rest);
      if (m) {
        if (viseme !== "sil") out.push({ viseme, nucleus: false, weight: viseme === "PP" ? 0.55 : 0.45 });
        i += m[0].length;
        matched = true;
        break;
      }
    }
    if (!matched) i += 1;      // unknown character (digit, punctuation inside a word)
  }
}

/** Convert a run of text into the sequence of mouth shapes it should produce. */
export function textToVisemes(text: string): TextViseme[] {
  const out: TextViseme[] = [];
  const words = text.toLowerCase().match(/[a-z']+/g);
  if (!words) return out;
  for (const word of words) {
    wordToVisemes(word.replace(/'/g, ""), out);
    // A brief closure between words: this is what stops running speech reading as one
    // continuous vowel, and it is free — we know exactly where the word boundaries are.
    out.push({ viseme: "sil", nucleus: false, weight: 0.25 });
  }
  return out;
}

/**
 * A cursor over the expected shape sequence, advanced by the audio rather than by a clock.
 *
 * Energy peaks in speech are syllable nuclei. Each time the driver reports one, step to the
 * next nucleus in the text and play the consonants leading up to it. Timing therefore comes
 * entirely from the audio and identity entirely from the text, and drift self-corrects at
 * every syllable instead of accumulating.
 */
export class TextVisemeCursor {
  private seq: TextViseme[] = [];
  private pos = 0;
  /** The syllable currently playing out: its consonants, then its vowel. */
  private queue: TextViseme[] = [];
  private queueStart = 0;
  /** Vowels consumed so far — the unit the drift check counts in. */
  nucleiConsumed = 0;

  /** Milliseconds each leading consonant is shown before the vowel takes over. */
  private static readonly CONSONANT_MS = 55;
  /** Give up on a stale syllable rather than holding one shape indefinitely. */
  private static readonly STALE_MS = 450;

  /** Extend the pending sequence (a transcript delta, or a whole known script). */
  append(text: string) {
    const next = textToVisemes(text);
    if (next.length) this.seq.push(...next);
  }

  reset() {
    this.seq = [];
    this.pos = 0;
    this.queue = [];
    this.nucleiConsumed = 0;
  }

  get pending() {
    return this.seq.length - this.pos;
  }

  /** How far through the text we are, 0..1. Used to detect drift against the audio. */
  get progress() {
    return this.seq.length ? this.pos / this.seq.length : 0;
  }

  /**
   * Consume one whole syllable: every consonant up to and including the next vowel.
   *
   * An earlier version returned a single unit per call, so a syllable with an onset
   * consonant needed two audio onsets to complete and the cursor fell steadily behind the
   * speech — which is exactly how the bilabials went missing. One onset must equal one
   * syllable for the text and the audio to stay in step.
   */
  advanceSyllable(now: number): void {
    const syllable: TextViseme[] = [];
    let guard = 0;
    while (this.pos < this.seq.length && guard++ < 10) {
      const item = this.seq[this.pos++];
      if (item.viseme === "sil" && syllable.length === 0) continue;  // leading word gap
      syllable.push(item);
      if (item.nucleus) {
        this.nucleiConsumed++;
        break;
      }
    }
    if (syllable.length) {
      // Keep at most one visible consonant before the vowel: a listener sees the /p/ of
      // "spr", not the /s/ or the /r/, and cramming three shapes into 55 ms reads as noise.
      const nucleus = syllable.filter((u) => u.nucleus);
      const consonants = syllable.filter((u) => !u.nucleus && u.viseme !== "sil");
      const visible = consonants.sort((a, b) => b.weight - a.weight)[0];
      this.queue = visible ? [visible, ...nucleus] : nucleus;
      this.queueStart = now;
    }
  }

  /** Catch up when the cursor has fallen behind the audio (long word, missed onset). */
  skipAhead(syllables: number, now: number) {
    for (let i = 0; i < syllables; i++) this.advanceSyllable(now);
  }

  /** The shape the text says we should be making, or null when it has run dry. */
  current(now: number): TextViseme | null {
    if (!this.queue.length) return null;
    const elapsed = now - this.queueStart;
    if (elapsed > TextVisemeCursor.STALE_MS) return null;
    if (this.queue.length > 1 && elapsed < TextVisemeCursor.CONSONANT_MS) return this.queue[0];
    return this.queue[this.queue.length - 1];
  }
}
