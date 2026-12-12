/**
 * Developer mode: dictating code and commands. Spoken symbols ("open paren",
 * "dot") become characters, case commands ("camel case get user name") join
 * words, and the engine's sentence formatting (a capital first letter, a final
 * period) is taken off a single phrase. Terminals get one line, since a
 * pasted line break runs a command. The command words are English.
 */

/** How a symbol sits against its neighbours. Calls and indexing hug their name: "log(x)", "items[0]". */
type Spacing = "tight" | "left" | "right" | "spaced" | "quote";

const SYMBOLS: [string, string, Spacing][] = [
  ["open parenthesis", "(", "tight"],
  ["close parenthesis", ")", "left"],
  ["open paren", "(", "tight"],
  ["close paren", ")", "left"],
  ["left paren", "(", "tight"],
  ["right paren", ")", "left"],
  ["open bracket", "[", "tight"],
  ["close bracket", "]", "left"],
  ["open brace", "{", "right"],
  ["close brace", "}", "left"],
  ["open curly", "{", "right"],
  ["close curly", "}", "left"],
  ["less than or equal", "<=", "spaced"],
  ["greater than or equal", ">=", "spaced"],
  ["less than", "<", "spaced"],
  ["greater than", ">", "spaced"],
  ["triple equals", "===", "spaced"],
  ["double equals", "==", "spaced"],
  ["not equals", "!=", "spaced"],
  ["fat arrow", "=>", "spaced"],
  ["double colon", "::", "tight"],
  ["question mark", "?", "left"],
  ["exclamation mark", "!", "left"],
  ["single quote", "'", "quote"],
  ["at sign", "@", "right"],
  ["dollar sign", "$", "right"],
  ["new line", "\n", "tight"],
  ["arrow", "->", "spaced"],
  ["equals", "=", "spaced"],
  ["plus", "+", "spaced"],
  ["minus", "-", "spaced"],
  ["asterisk", "*", "spaced"],
  ["star", "*", "spaced"],
  ["pipe", "|", "spaced"],
  ["ampersand", "&", "spaced"],
  ["percent", "%", "spaced"],
  ["dot", ".", "tight"],
  ["underscore", "_", "tight"],
  ["dash", "-", "right"],
  ["hyphen", "-", "tight"],
  ["slash", "/", "tight"],
  ["backslash", "\\", "tight"],
  ["tilde", "~", "right"],
  ["caret", "^", "tight"],
  ["backtick", "`", "quote"],
  ["quote", '"', "quote"],
  ["comma", ",", "left"],
  ["semicolon", ";", "left"],
  ["colon", ":", "left"],
  ["hash", "#", "right"],
];

/** Phrases by word count, longest first, so "open paren" beats "paren". */
const PHRASES = SYMBOLS.map(([words, symbol, spacing]) => ({ words: words.split(" "), symbol, spacing })).sort(
  (a, b) => b.words.length - a.words.length,
);

/** A word without the punctuation the engine may have put around it. */
const bare = (token: string) => token.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

interface Piece {
  text: string;
  spacing?: Spacing;
}

const CASES: Record<string, (words: string[]) => string> = {
  camel: (w) => w.map((x, i) => (i === 0 ? x : x[0].toUpperCase() + x.slice(1))).join(""),
  pascal: (w) => w.map((x) => x[0].toUpperCase() + x.slice(1)).join(""),
  snake: (w) => w.join("_"),
  kebab: (w) => w.join("-"),
  constant: (w) => w.map((x) => x.toUpperCase()).join("_"),
};

/** "camel case get user name" → "getUserName", up to the next punctuation mark. */
function applyCaseCommands(text: string): string {
  return text
    .replace(/\b(camel|pascal|snake|kebab|constant)[\s,]+case\b[\s,:]*([^.,;:!?\n]+)/giu, (_m, kind: string, rest: string) => {
      // The name ends at a spoken symbol: "snake case user id equals five" → "user_id equals five"
      const tokens = rest.trim().split(/\s+/);
      const stop = tokens.findIndex((_t, i) => PHRASES.some((p) => p.words.every((w, j) => bare(tokens[i + j] ?? "") === w)));
      const nameTokens = stop === -1 ? tokens : tokens.slice(0, stop);
      const words = nameTokens.map(bare).filter(Boolean);
      if (!words.length) return _m;
      const after = stop === -1 ? "" : ` ${tokens.slice(stop).join(" ")}`;
      return CASES[kind.toLowerCase()](words) + after;
    })
    .replace(/\ball[\s-]+caps\b[\s,:]*([^.,;:!?\n]+)/giu, (_m, rest: string) => rest.trim().toUpperCase());
}

/** Spoken symbols and case commands → code. */
export function spokenCode(text: string): string {
  const cased = applyCaseCommands(text);
  // Lines are handled one by one so line breaks stay where they are
  return cased
    .split("\n")
    .map((line) => {
      const tokens = line.split(/\s+/).filter(Boolean);
      const pieces: Piece[] = [];
      for (let i = 0; i < tokens.length; ) {
        const match = PHRASES.find((p) => p.words.every((w, j) => bare(tokens[i + j] ?? "") === w));
        if (match) {
          // The engine's punctuation on a spoken symbol is noise ("Open paren,")
          pieces.push({ text: match.symbol, spacing: match.spacing });
          i += match.words.length;
        } else {
          pieces.push({ text: tokens[i] });
          i += 1;
        }
      }
      return join(pieces);
    })
    .join("\n");
}

function join(pieces: Piece[]): string {
  let out = "";
  let quoteOpen: Record<string, boolean> = {};
  let attachNext = true; // nothing before the first piece
  for (const p of pieces) {
    let attachPrev = false;
    let attachAfter = false;
    switch (p.spacing) {
      case "tight":
        attachPrev = attachAfter = true;
        break;
      case "left":
        attachPrev = true;
        break;
      case "right":
        attachAfter = true;
        break;
      case "quote": {
        // An opening quote hugs what follows, a closing one what came before
        const open = !quoteOpen[p.text];
        quoteOpen = { ...quoteOpen, [p.text]: open };
        if (open) attachAfter = true;
        else attachPrev = true;
        break;
      }
    }
    out += attachNext || attachPrev ? p.text : ` ${p.text}`;
    attachNext = attachAfter || p.text === "\n";
  }
  return out;
}

export interface FinishOptions {
  /** Dictating into a terminal: one line. */
  terminal: boolean;
  /** Words whose capital letter is the user's own. */
  vocabulary?: string[];
}

/**
 * Take the engine's sentence formatting off a single phrase (capital first
 * letter, final period), and keep terminals to one line.
 */
export function finishCode(text: string, { terminal, vocabulary = [] }: FinishOptions): string {
  let out = text.trim();
  if (terminal) out = out.replace(/\s*\n+\s*/g, " ");
  const oneSentence = !/[.!?]\s+\S/.test(out);
  if (oneSentence && /[^.]\.$/.test(out)) out = out.slice(0, -1);
  const first = out.match(/^\p{L}[\p{L}\p{N}'_-]*/u)?.[0] ?? "";
  const keepCapital =
    !first ||
    first === "I" ||
    /^I'/.test(first) ||
    first === first.toUpperCase() ||
    vocabulary.some((v) => v.split(/\s+/)[0] === first) ||
    /\p{Lu}/u.test(first.slice(1));
  if (!keepCapital && /^\p{Lu}/u.test(first)) out = first[0].toLowerCase() + out.slice(1);
  return out;
}

/** Every spoken symbol, for Settings ("open paren" → "("). */
export const SPOKEN_SYMBOLS: { words: string; symbol: string }[] = SYMBOLS.map(([words, symbol]) => ({
  words,
  symbol: symbol === "\n" ? "new line" : symbol,
}));

/** The case commands, with an example each, for Settings. */
export const CASE_COMMANDS: { words: string; example: string }[] = [
  { words: "camel case get user name", example: "getUserName" },
  { words: "pascal case user service", example: "UserService" },
  { words: "snake case max size", example: "max_size" },
  { words: "kebab case main nav", example: "main-nav" },
  { words: "constant case max size", example: "MAX_SIZE" },
  { words: "all caps todo", example: "TODO" },
];
