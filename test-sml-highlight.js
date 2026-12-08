// Tests for the SML highlighter. No dependencies, no VS Code.
//   node test-sml-highlight.js [SML_DIR]
// The end-to-end run over a real code base takes its folder from the argument or from
// SML_HIGHLIGHT_CORPUS and is skipped when neither is given.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");
const { lex, K } = require("./lexer.js");
const { classify, encode, TOKEN_TYPES, TOKEN_MODIFIERS } = require("./classify.js");

// ---- helpers ----

function kinds(src) { return lex(src).map((t) => [t.k, src.slice(t.s, t.e)]); }

// Every token of `src` as "text:type[.modifier…]".
function tagged(src) {
  const lines = src.split(/\r\n|\n|\r/);
  return classify(src).map((t) =>
    `${lines[t.line].substr(t.startChar, t.length)}:${t.type}${t.modifiers.map((m) => "." + m).join("")}`);
}
function has(src, ...expected) {
  const got = tagged(src);
  for (const e of expected) assert.ok(got.includes(e), `missing ${e} in\n  ${got.join("  ")}`);
}
function hasNot(src, ...unexpected) {
  const got = tagged(src);
  for (const e of unexpected) assert.ok(!got.includes(e), `unexpected ${e} in\n  ${got.join("  ")}`);
}
// The invariants VS Code relies on.
function checkValid(src, tokens) {
  const lines = src.split(/\r\n|\n|\r/);
  let prevLine = -1, prevEnd = 0;
  for (const t of tokens) {
    assert.ok(TOKEN_TYPES.includes(t.type), `unknown type ${t.type}`);
    assert.ok(t.line >= 0 && t.line < lines.length, `line ${t.line} out of range`);
    assert.ok(t.length > 0 && t.startChar >= 0 && t.startChar + t.length <= lines[t.line].length,
      `token out of its line: ${JSON.stringify(t)}`);
    if (t.line === prevLine) assert.ok(t.startChar >= prevEnd, `overlap or unsorted at ${JSON.stringify(t)}`);
    else assert.ok(t.line > prevLine, `unsorted lines at ${JSON.stringify(t)}`);
    prevLine = t.line; prevEnd = t.startChar + t.length;
  }
}

// ---- lexer ----

test("lexer: nested comments, (*) and unterminated comments", () => {
  assert.deepStrictEqual(kinds("a (* x (* y *) z *) b"), [[K.ID, "a"], [K.COMMENT, "(* x (* y *) z *)"], [K.ID, "b"]]);
  assert.deepStrictEqual(kinds("(*) still a comment *) c"), [[K.COMMENT, "(*) still a comment *)"], [K.ID, "c"]]);
  assert.deepStrictEqual(kinds("x (* open (* *)"), [[K.ID, "x"], [K.COMMENT, "(* open (* *)"]]);
  assert.deepStrictEqual(kinds('(* "*)" *)'), [[K.COMMENT, '(* "*)'], [K.STRING, '" *)']]); // strings are not special in comments
});

test("lexer: strings, escapes, gaps and multi-line strings", () => {
  assert.deepStrictEqual(kinds('"a\\"b\\\\" x'), [[K.STRING, '"a\\"b\\\\"'], [K.ID, "x"]]);
  const gap = '"one \\\n    \\two" y';
  assert.deepStrictEqual(kinds(gap), [[K.STRING, '"one \\\n    \\two"'], [K.ID, "y"]]);
  assert.deepStrictEqual(kinds('"\\t\\n\\^C\\065\\u0041" z'), [[K.STRING, '"\\t\\n\\^C\\065\\u0041"'], [K.ID, "z"]]);
  // An unterminated string ends at the line break, not at the end of the file.
  assert.deepStrictEqual(kinds('"open\nval x'), [[K.STRING, '"open'], [K.KEYWORD, "val"], [K.ID, "x"]]);
});

test("lexer: character literals and # selectors", () => {
  assert.deepStrictEqual(kinds('#"a" #"\\n" #"\\"" #lab #1'),
    [[K.CHAR, '#"a"'], [K.CHAR, '#"\\n"'], [K.CHAR, '#"\\""'], [K.RESERVED, "#"], [K.ID, "lab"], [K.RESERVED, "#"], [K.NUMBER, "1"]]);
});

test("lexer: numeric literals", () => {
  for (const n of ["0", "42", "~7", "0x1F", "~0xff", "0w9", "0wx1A", "3.14", "~2.5e~3", "1E10", "6e~2"]) {
    assert.deepStrictEqual(kinds(n), [[K.NUMBER, n]], n);
  }
  assert.deepStrictEqual(kinds("1.x"), [[K.NUMBER, "1"], [K.ERROR, "."], [K.ID, "x"]]);
  assert.deepStrictEqual(kinds("0xg"), [[K.NUMBER, "0"], [K.ID, "xg"]]);
  assert.deepStrictEqual(kinds("a-~1"), [[K.ID, "a"], [K.SYM, "-~"], [K.NUMBER, "1"]]); // maximal munch
});

test("lexer: identifiers, long identifiers, tyvars", () => {
  assert.deepStrictEqual(kinds("x' foo_bar1 'a ''eq 'b1"),
    [[K.ID, "x'"], [K.ID, "foo_bar1"], [K.TYVAR, "'a"], [K.TYVAR, "''eq"], [K.TYVAR, "'b1"]]);
  const [long] = lex("Foo.Bar.baz");
  assert.strictEqual(long.k, K.ID);
  assert.deepStrictEqual(long.parts, [[0, 3], [4, 7], [8, 11]]);
  const [sym] = lex("Int.+ 1");
  assert.strictEqual(sym.text, "Int.+");
  assert.deepStrictEqual(sym.parts, [[0, 3], [4, 5]]);
  assert.deepStrictEqual(kinds("x.y"), [[K.ID, "x.y"]]);
});

test("lexer: reserved words and punctuation", () => {
  assert.deepStrictEqual(kinds("val x : t :> S => -> | = # _ ... ;"),
    [[K.KEYWORD, "val"], [K.ID, "x"], [K.RESERVED, ":"], [K.ID, "t"], [K.RESERVED, ":>"], [K.ID, "S"],
     [K.RESERVED, "=>"], [K.RESERVED, "->"], [K.RESERVED, "|"], [K.RESERVED, "="], [K.RESERVED, "#"],
     [K.RESERVED, "_"], [K.RESERVED, "..."], [K.PUNCT, ";"]]);
  assert.deepStrictEqual(kinds("x := !y :: z"), [[K.ID, "x"], [K.SYM, ":="], [K.SYM, "!"], [K.ID, "y"], [K.SYM, "::"], [K.ID, "z"]]);
  assert.deepStrictEqual(kinds("(op *)"), [[K.PUNCT, "("], [K.KEYWORD, "op"], [K.SYM, "*"], [K.PUNCT, ")"]]);
});

// ---- goal 1: context-aware names ----

test("names: structures, signatures, functors, qualifiers", () => {
  has("structure Foo :> FOO = struct end", "Foo:namespace.declaration", "FOO:namespace", ":>:punctuation");
  has("signature FOO = sig end", "FOO:namespace.declaration");
  has("functor Mk (X : ORD) : SET = struct open X end",
    "Mk:namespace.declaration", "X:namespace.declaration", "ORD:namespace", "SET:namespace", "X:namespace");
  has("val y = Foo.Bar.baz 1", "Foo.:namespace", "Bar.:namespace", "baz:function");
  has("val y = List.length xs", "List.:namespace.defaultLibrary", "length:function.defaultLibrary");
  has("structure S = F (struct type t = int end)", "F:namespace", "t:type.declaration");
});

test("names: datatype constructors and exceptions", () => {
  const src = "datatype shape = circle of real | Square of real\n" +
    "exception Bad of string\n" +
    "fun area (circle r) = r | area (Square s) = s\nval z = area (circle 1.0) handle Bad m => 0.0";
  has(src, "shape:type.declaration", "circle:constructor.declaration", "Square:constructor.declaration",
    "Bad:exception.declaration", "circle:constructor", "Square:constructor", "Bad:exception", "m:variable.declaration");
  has("val a = SOME true :: nil", "SOME:constructor.defaultLibrary", "true:constructor.defaultLibrary",
    ":::constructor.defaultLibrary", "nil:constructor.defaultLibrary");
  has("val _ = raise Fail \"x\"", "Fail:exception.defaultLibrary");
  has("val v = Unknown 3", "Unknown:constructor"); // capitalised value: a constructor by convention
  has("val it = 3", "it:variable.declaration");
});

test("names: declarations after fun / val / type / and", () => {
  has("fun f x y = x and g z = z", "f:function.declaration", "x:parameter.declaration", "y:parameter.declaration",
    "g:function.declaration", "z:parameter.declaration");
  has("fun len [] = 0\n  | len (_ :: t) = 1 + len t", "len:function.declaration", "t:parameter.declaration", "len:function");
  has("val (a, b) = p and c = 1", "a:variable.declaration", "b:variable.declaration", "c:variable.declaration");
  has("val inc = fn n => n + 1", "inc:function.declaration", "n:parameter.declaration");
  has("type 'a pair = 'a * 'a and t = int", "'a:typeParameter.declaration", "pair:type.declaration", "t:type.declaration");
  has("val rec loop = fn () => loop ()", "loop:function.declaration");
  hasNot("val n = f x", "n:function.declaration");
  // a fun-declared name is a function at every use, unless the file also binds it as a value
  has("fun twice x = x\nval y = map twice xs", "twice:function");
  has("fun len x = x\nfun g len = len + 1", "len:variable");
  has("fun a ++ b = a @ b", "++:function.declaration", "a:parameter.declaration", "b:parameter.declaration");
});

test("names: case alternatives do not restart fun clauses", () => {
  const src = "fun f x = case x of A => 1 | B y => y\nval q = 2";
  has(src, "A:constructor", "B:constructor", "y:variable.declaration", "q:variable.declaration");
  hasNot(src, "B:function.declaration");
  has("fun f A = (case x of B => 1 | C => 2)\n  | f D = 3", "f:function.declaration", "D:constructor");
});

test("names: record labels and selectors", () => {
  has("val r = {name = \"x\", age = 3}", "name:property", "age:property");
  has("val n = #name r", "#:recordSelector", "name:recordSelector");
  has("val m = #1 p + # lab q", "#:recordSelector", "1:recordSelector", "lab:recordSelector");
  hasNot("val n = #name r", "#:punctuation", "name:property");
  has("fun g {a = x, b} = x", "a:property", "x:parameter.declaration", "b:parameter.declaration");
});

// ---- goal 2: type positions ----

test("types: annotations and specs", () => {
  has("val f : int list -> 'a option = g",
    "f:function.declaration", "int:type.defaultLibrary", "list:type.defaultLibrary", "->:typeOperator", "'a:typeParameter", "option:type.defaultLibrary");
  has("fun h (x : int * real) : bool = true", "int:type.defaultLibrary", "*:typeOperator", "real:type.defaultLibrary", "bool:type.defaultLibrary", "x:parameter.declaration");
  has("signature S = sig val size : t -> int\n type t\n eqtype u end",
    "size:function.declaration", "t:type", "int:type.defaultLibrary", "t:type.declaration", "u:type.declaration");
  has("val x : {a : int, b : real} = r", "a:property", "int:type.defaultLibrary", "b:property", "real:type.defaultLibrary");
});

test("types: datatype of, withtype, where type, sharing", () => {
  has("datatype 'a tree = Leaf | Node of 'a tree * 'a * 'a tree withtype forest = int tree list",
    "Leaf:constructor.declaration", "Node:constructor.declaration", "tree:type", "*:typeOperator",
    "forest:type.declaration", "list:type.defaultLibrary");
  has("structure M : ORD_MAP where type Key.ord_key = string = RedBlackMapFn (K)",
    "ORD_MAP:namespace", "Key.:namespace", "ord_key:type", "string:type.defaultLibrary");
  has("datatype t = datatype Other.t", "Other.:namespace");
  has("exception E of int * string", "int:type.defaultLibrary", "*:typeOperator", "string:type.defaultLibrary");
});

test("types: the type ends at its delimiter", () => {
  // `y` after the closing paren is a parameter again, not a type
  has("fun f (x : int) y = y", "int:type.defaultLibrary", "y:parameter.declaration");
  // `=` ends the return type; `*` after it is multiplication again
  has("fun sq (x : int) : int = x * x", "*:operator.defaultLibrary");
  has("val p = (1 : int, 2)", "int:type.defaultLibrary");
  // case expression after a constraint
  has("val r = (e : int) handle E => 0", "E:exception");
});

// ---- goal 3: punctuation against operators ----

test("punctuation vs operators", () => {
  has("val x = a = b", "=:punctuation", "=:operator.defaultLibrary");
  has("val y = a div b mod c o d before e", "div:operator.defaultLibrary", "mod:operator.defaultLibrary", "o:operator.defaultLibrary", "before:operator.defaultLibrary");
  has("infix 4 <+> andThen\nval z = a <+> b andThen c", "<+>:operator.declaration", "andThen:operator.declaration",
    "<+>:operator", "andThen:operator");
  has("fn x => x | _ => 0", "=>:lambdaArrow", "|:punctuation", "_:punctuation");
  has("val r = x + y - z := w", "+:operator.defaultLibrary", "-:operator.defaultLibrary", ":=:operator.defaultLibrary");
  has("val n = #lab {lab = 1, ...}", "#:recordSelector", "lab:property", "...:punctuation");
  const names = tagged("val f : a -> b = g").filter((t) => t.startsWith("->:"));
  assert.deepStrictEqual(names, ["->:typeOperator"]);
});

// ---- goal 4: comment conventions ----

test("comments: doc marker, contract labels, TODO tags", () => {
  const src = "(*!\n * `f x`: the answer.\n * Requires: x > 0.\n * Ensures: a result.\n *)\nval f : int -> int\n(* TODO fix; FIXME; XXX; NOTE: see *)";
  has(src, "(*!:docTag", "Requires::docTag", "Ensures::docTag", "TODO:commentTag", "FIXME:commentTag", "XXX:commentTag", "NOTE:commentTag");
  hasNot("(* plain text here *)", "plain:variable");
  assert.deepStrictEqual(tagged("(* plain comment *)"), []);
  hasNot("(* TODOS and NOTES *)", "TODOS:commentTag", "NOTES:commentTag");
  has("(* outer (*! inner *) *)", "(*!:docTag");
});

// ---- primitive types ----

test("types: Basis types carry defaultLibrary, others do not", () => {
  has("val f : int * string -> Word8.word list", "int:type.defaultLibrary", "string:type.defaultLibrary", "word:type.defaultLibrary", "list:type.defaultLibrary");
  has("type key = int", "key:type.declaration", "int:type.defaultLibrary");
  hasNot("type key = int", "key:type.defaultLibrary");
  has("val xs : int list option ref = r", "list:type.defaultLibrary", "option:type.defaultLibrary", "ref:type.defaultLibrary");
  has("val i : TextIO.instream = s", "instream:type.defaultLibrary", "TextIO.:namespace.defaultLibrary");
  hasNot("val g : Graph.t = s", "t:type.defaultLibrary");
  hasNot("val k : key = s", "key:type.defaultLibrary");
  // a file's own list type is not the Basis one
  hasNot("datatype 'a list = N | C of 'a\nval x : int list = N", "list:type.defaultLibrary");
});

// ---- Basis values ----

test("basis values: not, operators, andalso, Basis structures and their functions get defaultLibrary; their values do not", () => {
  const src = "val b = not (x + y = 2) andalso a orelse c\nval s = List.map f xs ^ Int.toString 3";
  has(src, "not:function.defaultLibrary", "+:operator.defaultLibrary", "=:operator.defaultLibrary",
    "andalso:operator.defaultLibrary", "orelse:operator.defaultLibrary", "^:operator.defaultLibrary");
  has(src, "map:function.defaultLibrary", "toString:function.defaultLibrary");
  hasNot("val y = Graph.map g z", "map:function.defaultLibrary");
  has(src, "List.:namespace.defaultLibrary", "Int.:namespace.defaultLibrary");
  hasNot("val m = Int.maxInt", "maxInt:variable.defaultLibrary");
  has("val m = Int.maxInt", "Int.:namespace.defaultLibrary");
  has("val s = TextIO.Stream.x", "TextIO.:namespace.defaultLibrary");
  hasNot("val g = Graph.empty", "Graph.:namespace.defaultLibrary");
  hasNot("structure List = struct val x = 1 end\nval y = List.x", "List.:namespace.defaultLibrary");
  // a file's own map, or a non-Basis structure's, is not the library's
  hasNot("fun map f l = l\nval y = map g z", "map:function.defaultLibrary");
  hasNot("val y = Graph.map g z", "map:function.defaultLibrary");
  hasNot("val b = 1", "=:operator.defaultLibrary");
});

// ---- annotation colons ----

test("colons: a type annotation's : is typeColon, a signature ascription's stays punctuation", () => {
  has("val x : int = 1", "::typeColon");
  has("fun f (x : int) : bool = true", "::typeColon");
  has("val r : {a : int} = r", "::typeColon");
  has("val y = (z : real)", "::typeColon");
  has("signature S = sig val f : int -> int end", "::typeColon");
  has("structure A : S = B", "::punctuation");
  hasNot("structure A : S = B", "::typeColon");
  has("structure A :> S = B", ":>:punctuation");
});

// ---- dots ----

test("dots: a qualifier's dot belongs to the qualifier's token", () => {
  has("val y = List.map f xs", "List.:namespace.defaultLibrary", "map:function.defaultLibrary");
  has("val g = A.B.c", "A.:namespace", "B.:namespace", "c:variable");
});

// ---- keyword tokens ----

test("keywords: structure, struct, signature and eqtype get their own tokens", () => {
  const src = "signature S = sig eqtype t type u end\nstructure A :> S = struct type t = int type u = t end";
  has("signature S = sig type t end where type t = int", "where:controlKeyword");
  has(src, "signature:moduleKeyword", "structure:moduleKeyword", "struct:moduleKeyword", "eqtype:eqtypeKeyword");
  has(src, "sig:moduleKeyword");
  has("functor F (X : S) = struct end", "functor:moduleKeyword");
  hasNot(src, "type:moduleKeyword", "end:moduleKeyword");
  has("val x = if a then b else c", "if:controlKeyword", "then:controlKeyword", "else:controlKeyword");
  has("val y = let val z = 1 in z end", "let:controlKeyword");
  has("val y = let val z = 1 in z end", "in:controlKeyword");
  has("val y = let val z = 1 in z end", "end:controlKeyword");
  has("structure A = struct end", "end:controlKeyword");
  has("val v = case x of SOME y => y | NONE => 0", "case:controlKeyword", "of:controlKeyword");
  hasNot("datatype t = A of int", "of:controlKeyword");
  has("fun f x = x", "fun:declarationKeyword");
  has("fun f x = g x and g y = y", "and:declarationKeyword");
  hasNot("fun f x = g x and g y = y", "and:otherKeyword");
  has("val a = 1 and b = 2", "val:otherKeyword", "and:otherKeyword");
  has("datatype t = A of int", "datatype:otherKeyword", "of:otherKeyword");
  hasNot("val v = case x of _ => 1", "of:otherKeyword");
  hasNot("val a = 1 and b = 2", "and:declarationKeyword");
  hasNot("datatype t = A and u = B", "and:declarationKeyword");
  hasNot("val f = fn x => x", "val:declarationKeyword");
  has("val f = fn x => x", "fn:declarationKeyword", "=>:lambdaArrow");
  has("val f = fn 0 => 1 | n => n", "=>:lambdaArrow");
  hasNot("val f = fn 0 => 1 | n => n", "=>:punctuation");
  has("val f = fn (x : int) => x", "=>:lambdaArrow");
  has("val v = case x of 0 => 1 | _ => 2", "=>:punctuation");
  hasNot("val v = case x of 0 => 1 | _ => 2", "=>:lambdaArrow");
  // a lone keyword too
  has("structure", "structure:moduleKeyword");
});

// ---- robustness ----

test("incomplete input never throws and stays valid", () => {
  const src = fs.readFileSync(__filename.replace(/test-sml-highlight\.js$/, "test-fixture.sml"), "utf8");
  for (let i = 0; i <= src.length; i += 1) {
    const prefix = src.slice(0, i);
    checkValid(prefix, classify(prefix));
  }
  for (const s of ["", "(", ")", "end end end", "val", "fun", "val x :", "datatype t = | |", "fun f (x : ",
    "structure S : ", "\"unterminated", "(* open", "#", "Foo.", "1.", "'", "infix", "case of of of =>",
    "sig sig sig", "type t = ->", "val x = (((( ", "fn => =>", "and and", "where type", ")))]]]}}}",
    "a\r\nb\rc\n", "été = 1", "val 😀 = 1"]) {
    checkValid(s, classify(s));
  }
  assert.deepStrictEqual(classify(null), []);
});

test("random byte soup never throws", () => {
  const alphabet = "abcXYZ_'019~.()[]{},;:|=>-*#\"\\ \n\t(*!*)valfunofcaseendsigstruct";
  let seed = 12345;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let n = 0; n < 2000; n++) {
    let s = "";
    const len = Math.floor(rand() * 80);
    for (let i = 0; i < len; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
    checkValid(s, classify(s));
  }
});

test("encode: VS Code's relative five-integer form", () => {
  const toks = classify("val x = 1\nval yy = SOME 2");
  const data = encode(toks);
  assert.strictEqual(data.length, toks.length * 5);
  let line = 0, ch = 0;
  for (let i = 0; i < toks.length; i++) {
    const [dl, dc, len, type, mods] = data.slice(i * 5, i * 5 + 5);
    line += dl; ch = dl === 0 ? ch + dc : dc;
    assert.strictEqual(line, toks[i].line);
    assert.strictEqual(ch, toks[i].startChar);
    assert.strictEqual(len, toks[i].length);
    assert.strictEqual(TOKEN_TYPES[type], toks[i].type);
    assert.deepStrictEqual(TOKEN_MODIFIERS.filter((_, b) => mods & (1 << b)), toks[i].modifiers);
  }
});

// ---- extension.js against a stub of the vscode module ----

test("extension: registers providers that return encoded tokens", () => {
  const registered = {};
  class SemanticTokensLegend { constructor(types, mods) { this.tokenTypes = types; this.tokenModifiers = mods; } }
  class SemanticTokens { constructor(data) { this.data = data; } }
  const stub = {
    SemanticTokensLegend, SemanticTokens,
    languages: {
      registerDocumentSemanticTokensProvider(sel, p, legend) { registered.full = { sel, p, legend }; return { dispose() {} }; },
      registerDocumentRangeSemanticTokensProvider(sel, p, legend) { registered.range = { sel, p, legend }; return { dispose() {} }; },
    },
  };
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? stub : load.call(this, request, ...rest); };
  let ext;
  try { ext = require("./extension.js"); } finally { Module._load = load; }
  const context = { subscriptions: [] };
  ext.activate(context);
  assert.strictEqual(context.subscriptions.length, 2);
  assert.deepStrictEqual(registered.full.sel, { language: "sml" });
  assert.deepStrictEqual(registered.full.legend.tokenTypes, TOKEN_TYPES);

  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
  const custom = pkg.contributes.semanticTokenTypes.map((t) => t.id);
  const scoped = Object.keys(pkg.contributes.semanticTokenScopes[0].scopes);
  for (const t of TOKEN_TYPES) assert.ok(scoped.includes(t), `no scope for ${t}`);
  for (const t of ["constructor", "exception", "punctuation", "typeOperator", "typeColon", "lambdaArrow", "otherKeyword", "docTag", "commentTag", "moduleKeyword", "eqtypeKeyword", "controlKeyword", "declarationKeyword"]) assert.ok(custom.includes(t), `${t} not contributed`);

  const text = "structure S = struct\n  fun f x = SOME x\nend\n";
  const doc = { uri: { toString: () => "file:///t.sml" }, version: 1, getText: () => text };
  const full = registered.full.p.provideDocumentSemanticTokens(doc);
  assert.ok(full instanceof SemanticTokens);
  assert.deepStrictEqual(Array.from(full.data), Array.from(encode(classify(text))));
  const part = registered.range.p.provideDocumentRangeSemanticTokens(doc, { start: { line: 1 }, end: { line: 1 } });
  assert.deepStrictEqual(Array.from(part.data), Array.from(encode(classify(text).filter((t) => t.line === 1))));
  assert.ok(part.data.length > 0 && part.data.length < full.data.length);
});

// ---- end to end over a real code base ----

const corpus = process.env.SML_HIGHLIGHT_CORPUS || process.argv[2] || "";
test("end to end: every .sml/.sig/.fun file of a code base", { skip: corpus ? false : "no code base given: pass a folder as argument or set SML_HIGHLIGHT_CORPUS" }, () => {
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== ".git" && e.name !== "node_modules") walk(p); }
      else if (/\.(sml|sig|fun)$/.test(e.name)) files.push(p);
    }
  })(corpus);
  assert.ok(files.length > 0, `no SML files under ${corpus}`);
  let largest = null, total = 0, tokens = 0;
  const t0 = process.hrtime.bigint();
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    const a = process.hrtime.bigint();
    const toks = classify(src);
    const ms = Number(process.hrtime.bigint() - a) / 1e6;
    checkValid(src, toks);
    tokens += toks.length; total += src.length;
    if (largest === null || src.length > largest.size) largest = { f: path.relative(corpus, f), size: src.length, lines: src.split("\n").length, ms };
  }
  const all = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`# ${files.length} files, ${(total / 1e6).toFixed(1)} MB, ${tokens} tokens, ${all.toFixed(0)} ms in all`);
  console.log(`# largest: ${largest.f} (${largest.lines} lines, ${(largest.size / 1024).toFixed(0)} KB): ${largest.ms.toFixed(1)} ms`);
});
