// A Standard ML lexer (SML '97 lexical syntax) for highlighting. No VS Code dependency.
// Never throws: any character it does not understand becomes an ERROR token of length 1,
// and an unterminated comment or string runs to the end of the file or line.
"use strict";

const K = Object.freeze({
  COMMENT: 0,  // (* … *), nested; unterminated runs to the end of the text
  STRING: 1,   // "…" with escapes and \ <whitespace> \ gaps (may span lines)
  CHAR: 2,     // #"…"
  NUMBER: 3,   // 12, ~3, 0x1F, 0w7, 0wxFF, 1.5e~3
  ID: 4,       // alphanumeric identifier, possibly long (Foo.Bar.baz, Int.+)
  SYM: 5,      // symbolic identifier (+, ::, <=, …)
  TYVAR: 6,    // 'a, ''a
  KEYWORD: 7,  // alphanumeric reserved word
  RESERVED: 8, // reserved punctuation: : :> | = => -> # _ ...
  PUNCT: 9,    // ( ) [ ] { } , ;
  ERROR: 10,   // anything else, one character
});

const KEYWORDS = new Set([
  "abstype", "and", "andalso", "as", "case", "datatype", "do", "else", "end", "eqtype",
  "exception", "fn", "fun", "functor", "handle", "if", "in", "include", "infix", "infixr",
  "let", "local", "nonfix", "of", "op", "open", "orelse", "raise", "rec", "sharing", "sig",
  "signature", "struct", "structure", "then", "type", "val", "where", "while", "with",
  "withtype",
]);

const RESERVED_SYMBOLS = new Set([":", ":>", "|", "=", "=>", "->", "#"]);

// Character classes by code.
const SYMBOLIC = new Uint8Array(128);
for (const c of "!%&$#+-/:<=>?@\\~`^|*") SYMBOLIC[c.charCodeAt(0)] = 1;

function isLetter(c) { return (c >= 65 && c <= 90) || (c >= 97 && c <= 122); }
function isDigit(c) { return c >= 48 && c <= 57; }
function isHex(c) { return isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102); }
function isIdChar(c) { return isLetter(c) || isDigit(c) || c === 95 /* _ */ || c === 39 /* ' */; }
function isSymbolic(c) { return c < 128 && SYMBOLIC[c] === 1; }
function isSpace(c) { return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11; }

// End of a comment starting at i (text[i..i+1] === "(*"): nested, runs to the end if open.
function scanComment(text, i) {
  const n = text.length;
  let depth = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 40 /* ( */ && text.charCodeAt(i + 1) === 42 /* * */) { depth++; i += 2; }
    else if (c === 42 && text.charCodeAt(i + 1) === 41 /* ) */) { depth--; i += 2; if (depth === 0) return i; }
    else i++;
  }
  return n;
}

// End of a string body starting at i (just after the opening quote). A raw line break
// outside a gap ends an unterminated string before the break.
function scanString(text, i) {
  const n = text.length;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 34 /* " */) return i + 1;
    if (c === 10 || c === 13) return i;
    if (c === 92 /* \ */) {
      const d = text.charCodeAt(i + 1);
      if (i + 1 < n && isSpace(d)) {
        // Gap: \ followed by whitespace (line breaks too) up to the closing \.
        let j = i + 1;
        while (j < n && isSpace(text.charCodeAt(j))) j++;
        if (j < n && text.charCodeAt(j) === 92) { i = j + 1; continue; }
        i = j; // malformed gap: carry on with the string
        continue;
      }
      i += i + 1 < n ? 2 : 1; // \n \t \" \\ \^C \ddd \uxxxx: the rest are ordinary chars
      continue;
    }
    i++;
  }
  return n;
}

// End of a numeric literal starting at i (a digit, or ~ followed by a digit).
function scanNumber(text, i) {
  const n = text.length;
  if (text.charCodeAt(i) === 126 /* ~ */) i++;
  const c0 = text.charCodeAt(i), c1 = text.charCodeAt(i + 1), c2 = text.charCodeAt(i + 2);
  if (c0 === 48 && c1 === 120 /* x */ && isHex(c2)) {             // 0x…
    i += 2; while (i < n && isHex(text.charCodeAt(i))) i++; return i;
  }
  if (c0 === 48 && c1 === 119 /* w */) {
    if (c2 === 120 && isHex(text.charCodeAt(i + 3))) {             // 0wx…
      i += 3; while (i < n && isHex(text.charCodeAt(i))) i++; return i;
    }
    if (isDigit(c2)) {                                              // 0w…
      i += 2; while (i < n && isDigit(text.charCodeAt(i))) i++; return i;
    }
  }
  while (i < n && isDigit(text.charCodeAt(i))) i++;
  if (text.charCodeAt(i) === 46 /* . */ && isDigit(text.charCodeAt(i + 1))) {
    i++; while (i < n && isDigit(text.charCodeAt(i))) i++;
  }
  const e = text.charCodeAt(i);
  if (e === 101 || e === 69 /* e E */) {
    let j = i + 1;
    if (text.charCodeAt(j) === 126) j++;
    if (isDigit(text.charCodeAt(j))) { i = j; while (i < n && isDigit(text.charCodeAt(i))) i++; }
  }
  return i;
}

// End of a symbolic run starting at i. Stops before "*)" so that "(op *)" lexes as
// "op", "*", ")" and not as a stray comment end.
function scanSymbolic(text, i) {
  const n = text.length;
  const start = i;
  while (i < n && isSymbolic(text.charCodeAt(i))) {
    if (i > start && text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 41) break;
    if (i === start && text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 41) { i++; break; }
    i++;
  }
  return i;
}

// Tokens: { k: kind, s: start offset, e: end offset, text: source text (not for COMMENT
// and STRING), parts: [[s, e], …] for a long identifier (every part, the last included) }.
function lex(text) {
  const toks = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (isSpace(c)) { i++; continue; }
    const s = i;
    if (c === 40 /* ( */) {
      if (text.charCodeAt(i + 1) === 42) { i = scanComment(text, i); toks.push({ k: K.COMMENT, s, e: i }); continue; }
      toks.push({ k: K.PUNCT, s, e: i + 1, text: "(" }); i++; continue;
    }
    if (c === 41 || c === 91 || c === 93 || c === 123 || c === 125 || c === 44 || c === 59) {
      toks.push({ k: K.PUNCT, s, e: i + 1, text: text[i] }); i++; continue;
    }
    if (c === 34) { i = scanString(text, i + 1); toks.push({ k: K.STRING, s, e: i }); continue; }
    if (c === 35 /* # */ && text.charCodeAt(i + 1) === 34) {
      i = scanString(text, i + 2); toks.push({ k: K.CHAR, s, e: i }); continue;
    }
    if (isDigit(c) || (c === 126 && isDigit(text.charCodeAt(i + 1)))) {
      i = scanNumber(text, i); toks.push({ k: K.NUMBER, s, e: i, text: text.slice(s, i) }); continue;
    }
    if (c === 39 /* ' */) {
      i++; while (i < n && isIdChar(text.charCodeAt(i))) i++;
      toks.push({ k: K.TYVAR, s, e: i, text: text.slice(s, i) }); continue;
    }
    if (c === 46 /* . */ && text.charCodeAt(i + 1) === 46 && text.charCodeAt(i + 2) === 46) {
      i += 3; toks.push({ k: K.RESERVED, s, e: i, text: "..." }); continue;
    }
    if (isLetter(c) || c === 95) {
      i++; while (i < n && isIdChar(text.charCodeAt(i))) i++;
      const first = text.slice(s, i);
      if (first === "_") { toks.push({ k: K.RESERVED, s, e: i, text: "_" }); continue; }
      if (KEYWORDS.has(first)) { toks.push({ k: K.KEYWORD, s, e: i, text: first }); continue; }
      // Long identifier: structure parts joined by dots, the last part alphanumeric or symbolic.
      let parts = null;
      let partStart = s;
      while (text.charCodeAt(i) === 46) {
        const d = text.charCodeAt(i + 1);
        if (isLetter(d)) {
          let j = i + 2; while (j < n && isIdChar(text.charCodeAt(j))) j++;
          if (parts === null) parts = [];
          parts.push([partStart, i]); partStart = i + 1; i = j;
        } else if (isSymbolic(d)) {
          const j = scanSymbolic(text, i + 1);
          if (parts === null) parts = [];
          parts.push([partStart, i]); partStart = i + 1; i = j;
          break;
        } else break;
      }
      const tok = { k: K.ID, s, e: i, text: text.slice(s, i) };
      if (parts !== null) { parts.push([partStart, i]); tok.parts = parts; }
      toks.push(tok);
      continue;
    }
    if (isSymbolic(c)) {
      i = scanSymbolic(text, i);
      const t = text.slice(s, i);
      toks.push({ k: RESERVED_SYMBOLS.has(t) ? K.RESERVED : K.SYM, s, e: i, text: t });
      continue;
    }
    toks.push({ k: K.ERROR, s, e: i + 1, text: text[i] }); i++;
  }
  return toks;
}

module.exports = { lex, K, KEYWORDS };
