// Context-aware classification of Standard ML source for semantic highlighting.
// No VS Code dependency: classify(text) returns
//   [{ line, startChar, length, type, modifiers: [..] }, …]
// sorted by position, non-overlapping, each within one line. Not a parser: a small state
// machine over the tokens of lexer.js ("after `:` the type runs to a delimiter at depth 0",
// "after `fun` the next identifier is a declaration"). It never throws on bad input; when
// the context is unclear a word gets the classification its spelling suggests.
"use strict";

const { lex, K } = require("./lexer.js");

const TOKEN_TYPES = [
  "namespace", "type", "typeParameter", "function", "variable", "parameter", "property",
  "constructor", "exception", "operator", "punctuation", "typeOperator", "docTag", "commentTag",
  "moduleKeyword", "eqtypeKeyword", "controlKeyword", "declarationKeyword", "typeColon", "lambdaArrow", "otherKeyword",
  "recordSelector",
];
const TOKEN_MODIFIERS = ["declaration", "defaultLibrary"];

// Constructors and exceptions of the Basis Library that are in scope everywhere.
const BASIS_CONSTRUCTORS = new Set(["SOME", "NONE", "LESS", "EQUAL", "GREATER", "true", "false", "nil", "::", "ref"]);
const BASIS_EXCEPTIONS = new Set([
  "Bind", "Chr", "Div", "Domain", "Empty", "Fail", "Match", "Option", "Overflow", "Size",
  "Span", "Subscript", "Interrupt",
]);
// Keywords that get a token of their own (all other keywords keep Millet's colour).
const KEYWORD_TOKENS = new Map([
  ["structure", "moduleKeyword"], ["struct", "moduleKeyword"], ["signature", "moduleKeyword"],
  ["sig", "moduleKeyword"], ["functor", "moduleKeyword"],
  ["eqtype", "eqtypeKeyword"],
  ["if", "controlKeyword"], ["then", "controlKeyword"], ["else", "controlKeyword"],
  ["let", "controlKeyword"], ["in", "controlKeyword"], ["end", "controlKeyword"], ["case", "controlKeyword"], ["where", "controlKeyword"], ["fn", "declarationKeyword"],
  ["fun", "declarationKeyword"],
]);
// Types of the Basis top level (primitives and type constructors): `type` with defaultLibrary,
// as is any type qualified by a Basis structure (Int64.int, TextIO.instream, Time.time).
const BASIS_TYPES = new Set([
  "int", "word", "real", "char", "string", "bool", "unit", "exn", "substring", "order",
  "list", "option", "array", "vector", "ref",
]);
// Values of the Basis top-level environment: their uses get
// defaultLibrary (unless the file binds the name itself). andalso and orelse join them.
const BASIS_VALUES = new Set([
  "!", ":=", "@", "^", "*", "/", "+", "-", "<", ">", "<=", ">=", "=", "<>", "~",
  "abs", "app", "before", "ceil", "chr", "concat", "div", "exnMessage", "exnName", "explode",
  "floor", "foldl", "foldr", "getOpt", "hd", "ignore", "implode", "isSome", "length", "map",
  "mod", "not", "null", "o", "ord", "print", "real", "rev", "round", "size", "str",
  "substring", "tl", "trunc", "use", "valOf", "vector",
]);
const BASIS_STRUCTURES = new Set([
  "Array", "Array2", "ArraySlice", "BinIO", "Bool", "Byte", "Char", "CharArray", "CharArraySlice",
  "CharVector", "CharVectorSlice", "CommandLine", "Date", "General", "IEEEReal", "Int", "Int8",
  "Int16", "Int32", "Int63", "Int64", "IntInf", "LargeInt", "LargeReal", "LargeWord", "List",
  "ListPair", "Math", "OS", "Option", "Position", "Real", "Real32", "Real64", "String",
  "StringCvt", "Substring", "TextIO", "Time", "Timer", "Vector", "VectorSlice", "Word", "Word8",
  "Word16", "Word32", "Word63", "Word64",
]);
const BASIS_INFIXES = new Set(["div", "mod", "o", "before"]);

// Modes of the state machine.
const M = Object.freeze({
  EXPR: 0,      // expressions and declarations in general
  VALPAT: 1,    // after val: pattern up to = (binders are variable declarations)
  FUNNAME: 2,   // after fun / and / |: the function name comes next
  FUNHEAD: 3,   // fun clause arguments up to = (binders are parameter declarations)
  MATCHPAT: 4,  // after fn / of / handle / |: pattern up to =>
  TYPEHEAD: 5,  // after type / datatype / eqtype / withtype: tyvars and the type name
  CONDECL: 6,   // datatype right-hand side: a constructor comes next
  CONAFTER: 7,  // after a constructor: of, | or the end of the binding
  EXNDECL: 8,   // after exception / and: the exception name
  EXNAFTER: 9,  // after an exception name: of, = or the end
  EXNREF: 10,   // exception E = <long name>
  STRNAME: 11,  // after structure / signature / functor: the name
  STRAFTER: 12, // after that name: functor parameters, : SIG, = …
  SIGREF: 13,   // a signature expression: names are namespaces; where type …
  STREXPR: 14,  // a structure expression after =: names are namespaces
  OPEN: 15,     // after open: structure names
  INFIX: 16,    // after infix / infixr / nonfix: operator names
  SHARING: 17,  // after sharing: structure names
  TYPEREPL: 18, // datatype t = datatype <long type name>
});

function isUpper(c) { return c >= 65 && c <= 90; }

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10) starts.push(i + 1);
    else if (c === 13) { if (text.charCodeAt(i + 1) === 10) i++; starts.push(i + 1); }
  }
  return starts;
}

// (*! opens a doc comment (also a nested one); contract labels; work markers.
const COMMENT_TAG = /\(\*!|\b(?:Requires|Ensures|REQUIRES|ENSURES):|\b(TODO|FIXME|XXX|NOTE)\b/g;

// One pass over the tokens. `sets` holds what the file declares (constructors, exceptions,
// infix operators, functions); `emit` is null in the collecting pass.
function pass(text, toks, sets, emit) {
  const n = toks.length;
  const sig = [];     // indices of the significant (non-comment) tokens
  for (let i = 0; i < n; i++) if (toks[i].k !== K.COMMENT) sig.push(i);

  // Per-depth bookkeeping; depth 0 is the file.
  let depth = 0;
  const matchKind = [null];   // "fn" | "case" | "handle" when a | at this depth continues a match
  const declKind = [null];    // the declaration keyword whose `and` / `|` continue at this depth
  const pendingCase = [0];    // `case` seen, its `of` not yet
  const opener = [null];      // the bracket or keyword that opened this depth

  let st = { mode: M.EXPR, base: 0 };
  // Type mode is a layer over st: { depth, outer state, upgrade: emitted index or -1 }.
  let ty = null;
  let expectExn = false;      // after raise
  let afterHash = false;      // after # (record selector): the label comes next
  let funInfixName = false;   // fun x ++ y: the next token is the function name

  const out = emit;
  function put(s, e, type, mods) {
    if (out === null || e <= s) return -1;
    out.push({ s, e, type, mods });
    return out.length - 1;
  }
  function putWord(t, type, mods) {
    if (type === "type" && !(mods & DECL) && isBasisType(t)) mods |= LIB;
    // Long identifier: qualifier parts are namespaces, the last part gets `type`.
    if (t.parts) {
      // each qualifier takes the dot after it, so the dot has the qualifier's colour
      for (let p = 0; p < t.parts.length - 1; p++) put(t.parts[p][0], t.parts[p][1] + 1, "namespace", 0);
      const last = t.parts[t.parts.length - 1];
      return put(last[0], last[1], type, mods);
    }
    return put(t.s, t.e, type, mods);
  }
  function isBasisType(t) {
    if (!t.parts) return BASIS_TYPES.has(t.text) && !sets.types.has(t.text);
    const q = t.parts[t.parts.length - 2];
    return BASIS_STRUCTURES.has(text.slice(q[0], q[1]));
  }
  function lastName(t) {
    if (!t.parts) return t.text;
    const last = t.parts[t.parts.length - 1];
    return text.slice(last[0], last[1]);
  }
  const DECL = 1, LIB = 2;

  // Classification of a value identifier by what the file and the Basis declare.
  // Returns [type, mods] or null when it is an ordinary variable.
  function valueKind(t) {
    const name = lastName(t);
    const c = name.charCodeAt(0);
    if (expectExn && isUpper(c)) return ["exception", sets.exns.has(name) || !BASIS_EXCEPTIONS.has(name) ? 0 : LIB];
    if (sets.exns.has(name)) return ["exception", 0];
    if (sets.cons.has(name)) return ["constructor", 0];
    if (BASIS_EXCEPTIONS.has(name)) return ["exception", LIB];
    if (BASIS_CONSTRUCTORS.has(name)) return ["constructor", LIB];
    if (!(c >= 65 && c <= 90) && !(c >= 97 && c <= 122)) return ["operator", 0]; // symbolic
    if (sets.infixes.has(name) || (!t.parts && BASIS_INFIXES.has(name))) return ["operator", 0];
    if (isUpper(c)) return ["constructor", 0]; // convention: capitalised values are constructors
    return null;
  }

  function tokAt(j) { return j >= 0 && j < sig.length ? toks[sig[j]] : null; }
  function isRecordLabel(j) {
    // `{ lab = …` or `, lab = …` directly inside braces.
    if (opener[depth] !== "{") return false;
    const prev = tokAt(j - 1), next = tokAt(j + 1);
    return prev !== null && prev.k === K.PUNCT && (prev.text === "{" || prev.text === ",") &&
      next !== null && next.k === K.RESERVED && (next.text === "=" || next.text === ":");
  }
  function startsAtom(t) {
    if (t === null) return false;
    switch (t.k) {
      case K.ID: return !sets.infixes.has(lastName(t)) && !(BASIS_INFIXES.has(t.text));
      case K.NUMBER: case K.STRING: case K.CHAR: case K.TYVAR: return true;
      case K.PUNCT: return t.text === "(" || t.text === "[" || t.text === "{";
      case K.RESERVED: return t.text === "#";
      case K.KEYWORD: return t.text === "op" || t.text === "let";
      default: return false;
    }
  }
  function endsAtom(t) {
    if (t === null) return false;
    switch (t.k) {
      case K.ID: return !sets.infixes.has(lastName(t)) && !(BASIS_INFIXES.has(t.text));
      case K.NUMBER: case K.STRING: case K.CHAR: return true;
      case K.PUNCT: return t.text === ")" || t.text === "]" || t.text === "}";
      case K.KEYWORD: return t.text === "end";
      default: return false;
    }
  }

  // A word in a pattern: constructor or exception, record label, or a binder.
  function patternWord(t, j, binderType, inHandle) {
    if (isRecordLabel(j) && tokAt(j + 1).text === "=") { put(t.s, t.e, "property", 0); return -2; }
    const vk = valueKind(t);
    if (vk !== null) {
      let [type, mods] = vk;
      if (inHandle && type === "constructor" && !BASIS_CONSTRUCTORS.has(lastName(t))) type = "exception";
      putWord(t, type, mods);
      return -2;
    }
    if (t.parts) { putWord(t, "variable", 0); return -2; }
    sets.binders.add(t.text);
    return put(t.s, t.e, binderType, DECL);
  }

  // upgrade/upgradeName: the binder of `val f : a -> b`, which becomes a function at the
  // first top-level arrow of its type.
  function enterType(outer, upgrade, upgradeName) { ty = { depth, outer, upgrade, upgradeName: upgradeName || null }; }

  function openDepth(what) {
    depth++;
    matchKind[depth] = null; declKind[depth] = null; pendingCase[depth] = 0; opener[depth] = what;
  }
  function closeDepth() {
    if (depth === 0) return;
    depth--;
    if (st.base > depth) {
      // The closer ended the construct the mode belonged to.
      st = st.back && st.back.base <= depth ? st.back : { mode: M.EXPR, base: depth };
    }
  }
  function clearAt() { matchKind[depth] = null; pendingCase[depth] = 0; }

  // Keywords that start declarations or matches, whatever the mode.
  function keyword(t, j) {
    const w = t.text;
    const prev = tokAt(j - 1);
    switch (w) {
      case "val": clearAt(); declKind[depth] = "val"; st = { mode: M.VALPAT, base: depth, binders: 0, first: -1 }; return;
      case "fun": clearAt(); declKind[depth] = "fun"; st = { mode: M.FUNNAME, base: depth }; return;
      case "type": case "eqtype": {
        const inWhere = prev !== null && prev.k === K.KEYWORD && (prev.text === "where" || prev.text === "sharing" || prev.text === "and") &&
          (st.mode === M.SIGREF || st.mode === M.SHARING || declKind[depth] === "where");
        if (!inWhere) { clearAt(); declKind[depth] = "type"; }
        st = { mode: M.TYPEHEAD, base: depth, data: false, decl: !inWhere, named: false,
          back: inWhere ? (st.mode === M.SIGREF ? st : st.back || null) : null };
        if (inWhere) declKind[depth] = "where";
        return;
      }
      case "withtype": declKind[depth] = "type"; st = { mode: M.TYPEHEAD, base: depth, data: false, decl: true, named: false }; return;
      case "datatype":
        if (st.mode === M.TYPEHEAD && st.data && st.named) { st = { mode: M.TYPEREPL, base: st.base }; return; }
        clearAt(); declKind[depth] = "datatype";
        st = { mode: M.TYPEHEAD, base: depth, data: true, decl: true, named: false };
        return;
      case "abstype":
        clearAt(); openDepth("abstype"); declKind[depth] = "datatype";
        st = { mode: M.TYPEHEAD, base: depth, data: true, decl: true, named: false };
        return;
      case "exception": clearAt(); declKind[depth] = "exception"; st = { mode: M.EXNDECL, base: depth }; return;
      case "structure": case "signature": case "functor":
        clearAt(); declKind[depth] = w;
        if (st.mode === M.SHARING) return;
        st = { mode: M.STRNAME, base: depth, kind: w };
        return;
      case "and": {
        const d = declKind[depth];
        clearAt();
        if (d === "val") st = { mode: M.VALPAT, base: depth, binders: 0, first: -1 };
        else if (d === "fun") { put(t.s, t.e, "declarationKeyword", 0); st = { mode: M.FUNNAME, base: depth }; } // coloured like fun
        else if (d === "type") st = { mode: M.TYPEHEAD, base: depth, data: false, decl: true, named: false };
        else if (d === "datatype") st = { mode: M.TYPEHEAD, base: depth, data: true, decl: true, named: false };
        else if (d === "exception") st = { mode: M.EXNDECL, base: depth };
        else if (d === "structure" || d === "signature" || d === "functor") st = { mode: M.STRNAME, base: depth, kind: d };
        else if (d === "where") st = st.mode === M.SIGREF ? st : { mode: M.SIGREF, base: depth };
        else st = { mode: M.EXPR, base: depth };
        return;
      }
      case "case": pendingCase[depth]++; st = { mode: M.EXPR, base: depth }; return;
      case "of":
        if (pendingCase[depth] > 0) {
          pendingCase[depth]--; matchKind[depth] = "case";
          put(t.s, t.e, "controlKeyword", 0); // the of of a case, coloured like case
          st = { mode: M.MATCHPAT, base: depth, kind: "case" };
        } else st = { mode: M.EXPR, base: depth };
        return;
      case "fn": matchKind[depth] = "fn"; st = { mode: M.MATCHPAT, base: depth, kind: "fn" }; return;
      case "handle": matchKind[depth] = "handle"; st = { mode: M.MATCHPAT, base: depth, kind: "handle" }; return;
      case "raise": st = { mode: M.EXPR, base: depth }; expectExn = true; return;
      case "open": st = { mode: M.OPEN, base: depth }; return;
      case "include": st = { mode: M.SIGREF, base: depth }; return;
      case "infix": case "infixr": case "nonfix": st = { mode: M.INFIX, base: depth, kind: w }; return;
      case "sharing": declKind[depth] = "where"; st = { mode: M.SHARING, base: depth }; return;
      case "where": declKind[depth] = "where"; if (st.mode !== M.SIGREF) st = { mode: M.SIGREF, base: depth }; return;
      case "in": case "with": clearAt(); declKind[depth] = null; st = { mode: M.EXPR, base: depth }; return;
      case "then": case "else": case "do": st = { mode: M.EXPR, base: depth }; return; // a match goes on past them
      case "op": case "rec": case "as": return; // keep the mode (patterns, fun names)
      case "let": case "local": case "struct": case "sig":
        openDepth(w); st = { mode: M.EXPR, base: depth }; return;
      case "end": closeDepth(); st = { mode: M.EXPR, base: depth }; return;
      default: st = { mode: M.EXPR, base: depth }; return; // if while andalso orelse
    }
  }

  // Brackets: depth changes for every mode.
  function bracket(t) {
    const w = t.text;
    if (w === "(" || w === "[" || w === "{") { openDepth(w); return true; }
    if (w === ")" || w === "]" || w === "}") { closeDepth(); return true; }
    return false;
  }

  // Returns false when the token ends the type (it is then handled by the outer mode).
  function typeToken(t, j) {
    switch (t.k) {
      case K.ID: {
        const next = tokAt(j + 1);
        if (next !== null && next.k === K.RESERVED && next.text === ":" && !t.parts) { put(t.s, t.e, "property", 0); return true; }
        putWord(t, "type", 0);
        return true;
      }
      case K.TYVAR: put(t.s, t.e, "typeParameter", 0); return true;
      case K.NUMBER: return true; // record type label 1, 2, …
      case K.SYM:
        if (t.text === "*") { put(t.s, t.e, "typeOperator", 0); return true; }
        return false;
      case K.RESERVED:
        if (t.text === "->") {
          put(t.s, t.e, "typeOperator", 0);
          if (depth === ty.depth && ty.upgradeName !== null) {
            if (out !== null && ty.upgrade >= 0) out[ty.upgrade].type = "function";
            sets.funs.add(ty.upgradeName);
            ty.upgradeName = null;
          }
          return true;
        }
        if (t.text === ":" && depth > ty.depth) { put(t.s, t.e, "typeColon", 0); return true; }
        return false;
      case K.PUNCT:
        if (t.text === "(" || t.text === "{" || t.text === "[") { openDepth(t.text); return true; }
        if (t.text === ",") return depth > ty.depth;
        if (t.text === ")" || t.text === "}" || t.text === "]") {
          if (depth <= ty.depth) return false;
          closeDepth(); return true;
        }
        return false; // ;
      case K.COMMENT: return true;
      default: return false; // keywords, strings, errors
    }
  }

  for (let j = 0, ci = 0; j <= sig.length; j++) {
    // Comments before this token: tags inside them.
    const upto = j < sig.length ? sig[j] : n;
    for (; ci < upto; ci++) {
      const c = toks[ci];
      if (c.k !== K.COMMENT || out === null) continue;
      const body = text.slice(c.s, c.e);
      COMMENT_TAG.lastIndex = 0;
      let m;
      while ((m = COMMENT_TAG.exec(body)) !== null) {
        put(c.s + m.index, c.s + m.index + m[0].length, m[1] ? "commentTag" : "docTag", 0);
      }
    }
    if (j === sig.length) break;
    ci = sig[j] + 1;
    const t = toks[sig[j]];

    if (ty !== null) {
      if (typeToken(t, j)) continue;
      const outer = ty.outer;
      ty = null;
      st = outer; // reprocess t in the outer mode
    }

    const hash = afterHash; afterHash = false;
    if (hash && (t.k === K.ID || t.k === K.NUMBER)) { put(t.s, t.e, "recordSelector", 0); continue; }

    if (t.k === K.KEYWORD) {
      if (t.text === "of" && (st.mode === M.CONAFTER || st.mode === M.EXNAFTER)) { enterType(st, -1); continue; }
      if (st.mode === M.FUNNAME && t.text === "op") continue;
      expectExn = false;
      keyword(t, j);
      continue;
    }
    if (t.k === K.TYVAR) { put(t.s, t.e, "typeParameter", st.mode === M.TYPEHEAD ? DECL : 0); continue; }
    if (t.k === K.STRING || t.k === K.CHAR || t.k === K.NUMBER || t.k === K.ERROR) {
      if (st.mode === M.INFIX && t.k === K.NUMBER) continue;
      if (st.mode !== M.VALPAT && st.mode !== M.FUNHEAD && st.mode !== M.MATCHPAT) st = { mode: M.EXPR, base: depth };
      expectExn = false;
      continue;
    }

    const isWord = t.k === K.ID || t.k === K.SYM;
    const isRes = t.k === K.RESERVED;
    const r = isRes ? t.text : "";

    // Patterns: brackets, wildcards and `...` keep the mode.
    if (st.mode === M.VALPAT || st.mode === M.FUNHEAD || st.mode === M.MATCHPAT) {
      if (t.k === K.PUNCT && t.text !== ";") { if (t.text !== ",") bracket(t); continue; }
      if (r === "_" || r === "...") { put(t.s, t.e, "punctuation", 0); continue; }
    }

    switch (st.mode) {
      case M.VALPAT:
        if (isWord) {
          const idx = patternWord(t, j, "variable", false);
          if (idx !== -2) { st.binders++; st.first = idx; st.firstName = t.text; }
          continue;
        }
        if (r === ":") {
          put(t.s, t.e, "typeColon", 0);
          const single = depth === st.base && st.binders === 1;
          enterType(st, single ? st.first : -1, single ? st.firstName : null);
          continue;
        }
        if (r === "=" && depth > st.base) { put(t.s, t.e, "punctuation", 0); continue; } // record pattern
        if (r === "=" && depth === st.base) {
          put(t.s, t.e, "punctuation", 0);
          const next = tokAt(j + 1);
          if (st.binders === 1 && next !== null && next.k === K.KEYWORD && next.text === "fn") {
            if (st.first >= 0 && out !== null) out[st.first].type = "function";
            if (st.firstName) sets.funs.add(st.firstName);
          }
          st = { mode: M.EXPR, base: depth };
          continue;
        }
        break;
      case M.FUNNAME:
        if (isWord) {
          if (funInfixName) {
            funInfixName = false; sets.funs.add(t.text);
            put(t.s, t.e, "function", DECL); st = { mode: M.FUNHEAD, base: st.base }; continue;
          }
          const next = tokAt(j + 1);
          if (next !== null && (next.k === K.SYM || (next.k === K.ID && sets.infixes.has(next.text)))) {
            put(t.s, t.e, "parameter", DECL); funInfixName = true; continue;
          }
          sets.funs.add(t.text);
          put(t.s, t.e, "function", DECL);
          st = { mode: M.FUNHEAD, base: st.base };
          continue;
        }
        if (t.k === K.PUNCT && bracket(t)) { if (st.base > depth) st = { mode: M.EXPR, base: depth }; continue; }
        break;
      case M.FUNHEAD:
        if (isWord) { patternWord(t, j, "parameter", false); continue; }
        if (r === ":") { put(t.s, t.e, "typeColon", 0); enterType(st, -1); continue; }
        if (r === "=") { put(t.s, t.e, "punctuation", 0); if (depth === st.base) st = { mode: M.EXPR, base: depth }; continue; }
        break;
      case M.MATCHPAT:
        if (isWord) { patternWord(t, j, st.kind === "fn" ? "parameter" : "variable", st.kind === "handle"); continue; }
        if (r === ":") { put(t.s, t.e, "typeColon", 0); enterType(st, -1); continue; }
        if (r === "=>") { put(t.s, t.e, st.kind === "fn" ? "lambdaArrow" : "punctuation", 0); if (depth === st.base) st = { mode: M.EXPR, base: depth }; continue; }
        if (r === "=") { put(t.s, t.e, "punctuation", 0); continue; }
        break;
      case M.TYPEHEAD:
        if (isWord && !st.named) {
          st.named = true;
          if (st.decl) sets.types.add(lastName(t)); putWord(t, "type", st.decl ? DECL : 0);
          continue;
        }
        if (r === "=") {
          put(t.s, t.e, "punctuation", 0);
          if (st.data) {
            const next = tokAt(j + 1);
            if (next !== null && next.k === K.KEYWORD && next.text === "datatype") { st.named = true; continue; }
            st = { mode: M.CONDECL, base: st.base };
          } else {
            const outer = st.back || { mode: M.EXPR, base: st.base };
            st = outer;
            enterType(outer, -1);
          }
          continue;
        }
        if (t.k === K.PUNCT && (t.text === "(" || t.text === "," || t.text === ")")) {
          if (t.text !== ",") bracket(t);
          continue;
        }
        break;
      case M.TYPEREPL:
        if (isWord) { putWord(t, "type", 0); st = { mode: M.EXPR, base: depth }; continue; }
        break;
      case M.CONDECL:
        if (isWord) {
          const name = t.text;
          sets.cons.add(name);
          put(t.s, t.e, "constructor", DECL);
          st = { mode: M.CONAFTER, base: st.base };
          continue;
        }
        if (r === "|") { put(t.s, t.e, "punctuation", 0); continue; }
        break;
      case M.CONAFTER:
        if (r === "|" && depth === st.base) { put(t.s, t.e, "punctuation", 0); st = { mode: M.CONDECL, base: st.base }; continue; }
        break;
      case M.EXNDECL:
        if (isWord) {
          sets.exns.add(t.text);
          put(t.s, t.e, "exception", DECL);
          st = { mode: M.EXNAFTER, base: st.base };
          continue;
        }
        break;
      case M.EXNAFTER:
        if (r === "=") { put(t.s, t.e, "punctuation", 0); st = { mode: M.EXNREF, base: st.base }; continue; }
        break;
      case M.EXNREF:
        if (isWord) { putWord(t, "exception", 0); st = { mode: M.EXPR, base: depth }; continue; }
        break;
      case M.STRNAME:
        if (isWord) { sets.structs.add(t.text); put(t.s, t.e, "namespace", DECL); st = { mode: M.STRAFTER, base: st.base, kind: st.kind }; continue; }
        break;
      case M.STRAFTER:
        if (t.k === K.PUNCT && (t.text === "(" || t.text === ")")) { bracket(t); continue; }
        if (isWord && depth > st.base) {
          // functor parameter: name : SIG, or an opaque spec list handled by the keywords
          const next = tokAt(j + 1);
          put(t.s, t.e, next !== null && next.k === K.RESERVED && next.text === ":" ? "namespace" : "variable", DECL);
          continue;
        }
        if (r === ":" || r === ":>") {
          put(t.s, t.e, "punctuation", 0);
          st = { mode: M.SIGREF, base: depth, back: depth > st.base ? st : null };
          continue;
        }
        if (r === "=") {
          put(t.s, t.e, "punctuation", 0);
          st = st.kind === "signature" ? { mode: M.SIGREF, base: depth } : { mode: M.STREXPR, base: depth };
          continue;
        }
        break;
      case M.SIGREF:
        if (isWord) { putWord(t, "namespace", 0); continue; }
        if (r === "=") { put(t.s, t.e, "punctuation", 0); continue; } // where S = T
        if (t.k === K.PUNCT && (t.text === ")" || t.text === "(")) {
          const back = st.back;
          bracket(t);
          if (t.text === ")" && back && back.base <= depth) st = back;
          continue;
        }
        break;
      case M.STREXPR:
        if (isWord) { putWord(t, "namespace", 0); continue; }
        if (t.k === K.PUNCT && (t.text === "(" || t.text === ")")) { bracket(t); continue; }
        if (r === ":" || r === ":>") { put(t.s, t.e, "punctuation", 0); st = { mode: M.SIGREF, base: depth }; continue; }
        break;
      case M.OPEN:
        if (isWord) { putWord(t, "namespace", 0); continue; }
        break;
      case M.SHARING:
        if (isWord) { putWord(t, "namespace", 0); continue; }
        if (r === "=") { put(t.s, t.e, "punctuation", 0); continue; }
        break;
      case M.INFIX:
        if (isWord) {
          if (st.kind !== "nonfix") sets.infixes.add(t.text); else sets.infixes.delete(t.text);
          put(t.s, t.e, "operator", DECL);
          continue;
        }
        break;
      default: break;
    }

    // Expression mode (also the fallback of every mode for a token it does not expect).
    if (st.mode !== M.EXPR) st = { mode: M.EXPR, base: depth };
    if (isWord) {
      if (isRecordLabel(j)) { put(t.s, t.e, "property", 0); continue; }
      const vk = valueKind(t);
      expectExn = false;
      if (vk !== null) { putWord(t, vk[0], vk[1]); continue; }
      const name = lastName(t);
      // A name the file declares with fun is a function at every use, unless the file also
      // binds it as a variable or parameter somewhere (then only the application test).
      const isFun = (sets.funs.has(name) && !sets.binders.has(name)) || (!endsAtom(tokAt(j - 1)) && startsAtom(tokAt(j + 1)));
      putWord(t, isFun ? "function" : "variable", 0);
      continue;
    }
    if (isRes) {
      switch (r) {
        case "=": {
          const prev = tokAt(j - 1);
          const field = opener[depth] === "{" && prev !== null && prev.k === K.ID && isRecordLabel(j - 1);
          put(t.s, t.e, field ? "punctuation" : "operator", 0);
          continue;
        }
        case "|":
          put(t.s, t.e, "punctuation", 0);
          if (matchKind[depth]) st = { mode: M.MATCHPAT, base: depth, kind: matchKind[depth] };
          else if (declKind[depth] === "fun") st = { mode: M.FUNNAME, base: depth };
          continue;
        case ":": case ":>":
          put(t.s, t.e, "typeColon", 0);
          enterType({ mode: M.EXPR, base: depth }, -1);
          continue;
        case "#": put(t.s, t.e, "recordSelector", 0); afterHash = true; continue;
        default: put(t.s, t.e, "punctuation", 0); continue; // => -> _ ...
      }
    }
    if (t.k === K.PUNCT) { expectExn = false; bracket(t); continue; }
  }
}

// Uses of top-level Basis values (not, +, print, …) get the defaultLibrary modifier, unless the
// file binds the name, and so do Basis structure names (the List of List.map) and the
// functions qualified by them (map); values qualified by them (maxInt) are not marked.
function markBasisValues(text, raw, sets) {
  for (const r of raw) {
    if (r.mods & 1) continue; // declarations
    if (r.type === "namespace") {
      const name = text.slice(r.s, text[r.e - 1] === "." ? r.e - 1 : r.e); // without the qualifier's dot
      if (BASIS_STRUCTURES.has(name) && !sets.structs.has(name)) r.mods |= 2;
      continue;
    }
    if (r.type !== "function" && r.type !== "variable" && r.type !== "operator") continue;
    const name = text.slice(r.s, r.e);
    if (text[r.s - 1] === ".") {
      // qualified: a function of a Basis structure (List.map) is marked, a value (Int.maxInt) not
      let q = r.s - 1;
      while (q > 0 && /[A-Za-z0-9_']/.test(text[q - 1])) q--;
      if (r.type === "function" && BASIS_STRUCTURES.has(text.slice(q, r.s - 1))) r.mods |= 2;
      continue;
    }
    if (BASIS_VALUES.has(name) && !sets.funs.has(name) && !sets.binders.has(name) && !sets.infixes.has(name)) r.mods |= 2;
  }
}

// classify(text) → [{ line, startChar, length, type, modifiers }], sorted, non-overlapping.
function classify(text) {
  if (typeof text !== "string" || text.length === 0) return [];
  let toks;
  try { toks = lex(text); } catch (_) { return []; }
  const sets = { cons: new Set(), exns: new Set(), infixes: new Set(), funs: new Set(), binders: new Set(), types: new Set(), structs: new Set() };
  let raw = [];
  try {
    pass(text, toks, sets, null);       // collect what the file declares
    pass(text, toks, sets, raw);        // classify with it
  } catch (_) {
    raw = lexicalOnly(text, toks);      // never fail: fall back to spelling alone
  }
  markBasisValues(text, raw, sets);
  for (const t of toks) {
    if (t.k === K.KEYWORD && (t.text === "andalso" || t.text === "orelse")) raw.push({ s: t.s, e: t.e, type: "operator", mods: 2 });
    // every other keyword (val, type, datatype, open, …); a token the pass gave already
    // (the and of a fun, the of of a case) comes first after the stable sort and wins
    else if (t.k === K.KEYWORD && !KEYWORD_TOKENS.has(t.text) && t.text !== "andalso" && t.text !== "orelse")
      raw.push({ s: t.s, e: t.e, type: "otherKeyword", mods: 0 });
    if (t.k === K.KEYWORD && KEYWORD_TOKENS.has(t.text)) raw.push({ s: t.s, e: t.e, type: KEYWORD_TOKENS.get(t.text), mods: 0 });
  }
  raw.sort((a, b) => a.s - b.s);
  const starts = lineStarts(text);
  const result = [];
  let line = 0, lastEnd = -1;
  for (const r of raw) {
    if (r.s < lastEnd) continue; // defensive: never emit overlapping tokens
    while (line + 1 < starts.length && starts[line + 1] <= r.s) line++;
    const lineEnd = line + 1 < starts.length ? starts[line + 1] : text.length;
    const end = Math.min(r.e, lineEnd);
    if (end <= r.s) continue;
    const modifiers = [];
    if (r.mods & 1) modifiers.push("declaration");
    if (r.mods & 2) modifiers.push("defaultLibrary");
    result.push({ line, startChar: r.s - starts[line], length: end - r.s, type: r.type, modifiers });
    lastEnd = r.e;
  }
  return result;
}

// Fallback when the state machine fails: comment tags and spelling-based classes only.
function lexicalOnly(text, toks) {
  const raw = [];
  for (const t of toks) {
    if (t.k === K.TYVAR) raw.push({ s: t.s, e: t.e, type: "typeParameter", mods: 0 });
    else if (t.k === K.ID && t.parts) {
      for (let p = 0; p < t.parts.length - 1; p++) raw.push({ s: t.parts[p][0], e: t.parts[p][1] + 1, type: "namespace", mods: 0 });
    } else if (t.k === K.SYM) raw.push({ s: t.s, e: t.e, type: "operator", mods: 0 });
    else if (t.k === K.RESERVED) raw.push({ s: t.s, e: t.e, type: "punctuation", mods: 0 });
  }
  return raw;
}

// VS Code's encoding: five integers per token (delta line, delta start, length, type index,
// modifier bits), positions relative to the previous token.
function encode(tokens) {
  const data = new Uint32Array(tokens.length * 5);
  let prevLine = 0, prevChar = 0, k = 0;
  for (const t of tokens) {
    const type = TOKEN_TYPES.indexOf(t.type);
    if (type < 0) continue;
    let mods = 0;
    for (const m of t.modifiers) { const b = TOKEN_MODIFIERS.indexOf(m); if (b >= 0) mods |= 1 << b; }
    data[k++] = t.line - prevLine;
    data[k++] = t.line === prevLine ? t.startChar - prevChar : t.startChar;
    data[k++] = t.length;
    data[k++] = type;
    data[k++] = mods;
    prevLine = t.line; prevChar = t.startChar;
  }
  return k === data.length ? data : data.slice(0, k);
}

module.exports = { classify, encode, TOKEN_TYPES, TOKEN_MODIFIERS };
