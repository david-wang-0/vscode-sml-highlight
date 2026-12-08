<!-- audience: human+ai -->
# SML semantic highlighting

A small local VS Code extension that adds context-aware highlighting for Standard ML on top
of [Millet](https://github.com/azdavis/millet)'s TextMate grammar. Millet's grammar works
word by word: every capitalised word is a type, every operator the same colour, and nothing
marks a definition or a type position. This extension supplies **semantic tokens** for the
`sml` language (`.sml`, `.sig`, `.fun`, contributed by Millet), which VS Code draws over the
grammar's colours.

Plain JavaScript, no dependencies, no build step.

## What it highlights

1. **Names by context.** Structure, signature and functor names (`namespace`), the qualifier
   parts of `Foo.Bar.baz` too; datatype constructors (`constructor`) and exception names
   (`exception`), from the declarations in the file, the Basis ones (`SOME`, `NONE`, `LESS`,
   `EQUAL`, `GREATER`, `true`, `false`, `nil`, `::`, `ref`; `Fail`, `Subscript`, `Overflow`,
   …, with the `defaultLibrary` modifier), and any other capitalised word in value position
   (the SML naming convention); types, lowercase ones included (`int`, `list`). The defining
   occurrence after `fun`, `val`, `structure`, `signature`, `functor`, `datatype`, `type`,
   `eqtype`, `withtype`, `exception`, `infix` and `and` carries the `declaration` modifier:
   `function` after `fun`, `variable` after `val` (a `function` when the value is `fn …` or its
   type is an arrow), `parameter` for the arguments of a `fun` clause or an `fn`. Uses: a name
   the file declares with `fun` is a `function` (unless the file also binds the name as a
   value); otherwise the head of an application (`f x`) is a `function`, anything else a
   `variable`. Record labels (`{a = 1}`, `{a : int}`) are `property`; a record selector (`#lab`, `#1`), the `#` and the label both, is `recordSelector`. `it` is a plain identifier.
2. **Type positions.** After `:` and `:>` up to the end of the type, the right-hand side of
   `type` / `eqtype` / `withtype` / `where type`, the argument of `of` in `datatype` and
   `exception`, `val x : τ` specs in signatures: type constructors as `type`, type variables
   as `typeParameter`, `->` and `*` as `typeOperator`. A type ends at `=`, `|`, `=>`, `;`, a
   reserved word, or a `)` `]` `}` `,` that closes a bracket opened before it.
3. **Punctuation against operators.** Reserved punctuation (`=` in a binding, `|`, `=>`, `->`,
   `:`, `:>`, `_`, `...`) is `punctuation`; user operators and alphanumeric infixes
   (`+`, `@`, `:=`, `div`, `mod`, `o`, `before`, anything declared `infix`/`infixr` in the
   file) are `operator`, as is `=` used as equality.
4. **Comment conventions.** The doc-comment marker `(*!` and the contract labels `Requires:` /
   `Ensures:` (also in capitals) are `docTag`; `TODO`, `FIXME`, `XXX`, `NOTE` are
   `commentTag`. The rest of a comment gets no token and keeps Millet's comment colour.

Two kinds of keyword get a token of their own, so they can be coloured apart from the rest:
`structure`, `struct`, `signature`, `sig` and `functor` (`moduleKeyword`), `eqtype` (`eqtypeKeyword`), and
`if`, `then`, `else`, `let`, `in`, `end`, `case`, the `of` of a `case` and `where` (`controlKeyword`), and `fun` and `fn` with the `and` that joins its mutually recursive functions (`declarationKeyword`). Uses of top-level Basis values (`not`, `+`, `=` as equality, `print`, `!`, `:=`) carry the
`defaultLibrary` modifier, as do `andalso` and `orelse` (as `operator`), unless the file binds
the name itself, and so do Basis structure names (the `List` of `List.map`, `Int`, `TextIO`)
unless the file declares a structure of that name, and the functions they qualify (`map` in
`List.map`); values they qualify (`Int.maxInt`) are not marked. Every other keyword (`val`, `type`, `datatype`, `open`, …) is `otherKeyword`. Literals and comment text get no semantic token: Millet's grammar colours them.

It is a state machine over a real SML lexer (nested comments, strings with escapes and
`\ … \` gaps, character literals, every numeric form, long identifiers, type variables), not
a parser: a construct it does not follow falls back to the classification its spelling
suggests. It never throws on incomplete code. On a 6600-line, 430 KB file it takes about
25 ms.

## Token types and scopes

`semanticTokenScopes` in `package.json` maps each type to TextMate scopes, so a theme
without semantic-token rules colours them like the corresponding grammar tokens.

| Token type | Standard or custom (super type) | TextMate scopes |
|---|---|---|
| `namespace` | standard | `entity.name.namespace`, `entity.name.type.module` |
| `type` (Basis types also `defaultLibrary`: `int`, `word`, `real`, `char`, `string`, `bool`, `unit`, `exn`, `substring`, `order`, `list`, `option`, `array`, `vector`, `ref` unless the file declares the name, and any type qualified by a Basis structure, e.g. `TextIO.instream`) | standard | `entity.name.type`, `support.type` |
| `typeParameter` | standard | `entity.name.type.parameter` |
| `function` | standard | `entity.name.function` |
| `variable` | standard | `variable.other.readwrite` |
| `parameter` | standard | `variable.parameter` |
| `property` | standard | `variable.other.property` |
| `operator` | standard | `keyword.operator` |
| `constructor` | custom (`enumMember`) | `variable.other.enummember`, `constant.other` |
| `exception` | custom (`class`) | `entity.name.type.class.exception`, `support.class` |
| `punctuation` | custom | `punctuation.separator` |
| `typeOperator` | custom (`operator`) | `keyword.operator.type`, `storage.type.function.arrow` |
| `docTag` | custom | `storage.type.class.jsdoc`, `storage.type.class.doc` |
| `commentTag` | custom | `keyword.other.todo`, `keyword.codetag.notation` |
| `moduleKeyword` | custom (`keyword`) | `keyword.other.module`, `storage.type.module` |
| `eqtypeKeyword` | custom (`keyword`) | `keyword.other.eqtype`, `storage.type.eqtype` |
| `controlKeyword` | custom (`keyword`) | `keyword.control` |
| `otherKeyword` | custom (`keyword`) | `keyword.other` |
| `lambdaArrow` | custom (`punctuation`) | `storage.type.function.arrow.lambda` |
| `typeColon` | custom (`punctuation`) | `punctuation.separator.annotation` |
| `declarationKeyword` | custom (`keyword`) | `keyword.other.fun`, `storage.type.function` |
| `recordSelector` | custom (`property`) | `variable.other.property.selector`, `entity.name.function.selector` |

Modifiers: `declaration` (defining occurrences), `defaultLibrary` (Basis constructors and
exceptions). Every scope carries the `.sml` suffix in `package.json`.

## How it layers over Millet

Millet's language server (`millet-ls`, 0.15) advertises no semantic-token provider, so this
extension is the only source of semantic tokens for `sml` and its tokens sit over the
grammar's colours. If Millet ever adds semantic tokens, there would be two providers for
`sml`; VS Code does not merge them but takes the tokens of one, so the result would depend
on which it asks first. To check which one is active: Ctrl+Shift+P, "Developer: Inspect
Editor Tokens and Scopes" on an identifier shows the semantic token type; with this
extension disabled it should show none. Or look for `semanticTokensProvider` in the
server's capabilities (Output panel, Millet's log with tracing on).

The extension turns semantic highlighting on for SML files
(`"[sml]": {"editor.semanticHighlighting.enabled": true}` as a configuration default),
whatever the theme says.

Each qualifier's token takes the dot after it (`List.` in `List.map`), so the dot always has
the colour of the module it follows.

## Colours

Most themes colour the standard types. To change a colour or give the custom types one
(settings.json):

```json
"editor.semanticTokenColorCustomizations": {
  "[Default Dark Modern]": {
    "rules": {
      "constructor:sml": "#4FC1FF",
      "exception:sml": { "foreground": "#F48771", "italic": true },
      "punctuation:sml": "#808080",
      "typeOperator:sml": "#4EC9B0",
      "docTag:sml": { "foreground": "#569CD6", "bold": true },
      "commentTag:sml": { "foreground": "#FFCC00", "bold": true },
      "moduleKeyword:sml": "#C586C0",
      "eqtypeKeyword:sml": { "foreground": "#4EC9B0", "bold": true },
      "controlKeyword:sml": "#C586C0",
      "declarationKeyword:sml": "#C586C0",
      "recordSelector:sml": "#DCDCAA",
      "*.declaration:sml": { "bold": true }
    }
  }
}
```

Leave out the `"[Theme]"` level to apply the rules to every theme.

## Files

| File | What it is |
|---|---|
| `lexer.js` | The SML lexer: text → tokens with kinds and offsets |
| `classify.js` | `classify(text)` → `[{line, startChar, length, type, modifiers}]`, and `encode` to VS Code's integer form. No VS Code dependency |
| `extension.js` | Registers the document and range providers for `sml`; caches the last result per document version |
| `test-sml-highlight.js`, `test-fixture.sml` | The tests |

## Install

Symlink the folder into VS Code's extensions folder (`.vscode/extensions` in the home
directory) under the name `sml-highlight`, then reload the window (Ctrl+Shift+P, "Developer:
Reload Window"). VS Code loads it as `david-wang-0.sml-highlight`. Millet must be installed:
it contributes the `sml` language.

## Verify

```sh
node test-sml-highlight.js                 # lexer, the four goals, robustness, extension with a stubbed vscode
node test-sml-highlight.js path/to/sml     # also every .sml/.sig/.fun under that folder (or set SML_HIGHLIGHT_CORPUS)
```

The end-to-end run, which can be pointed at any SML code base, checks that no file throws
and that the tokens are in range, sorted and non-overlapping, and prints the time for the
largest file. Manual check: open a `.sml` file, run "Developer: Inspect Editor Tokens and
Scopes" on a structure name, a constructor and a `->` in a type; it should show
`namespace`, `constructor` and `typeOperator` under "semantic token type".

## Remove

Delete the link in the extensions folder and reload VS Code.
