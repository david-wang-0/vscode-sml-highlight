// SML semantic highlighting: registers a semantic-token provider for the `sml` language
// (contributed by Millet) that layers context-aware token types over Millet's TextMate
// grammar. All the work is in classify.js, which has no VS Code dependency.
const vscode = require("vscode");
const { classify, encode, TOKEN_TYPES, TOKEN_MODIFIERS } = require("./classify.js");

// The last result, so that the range request and the full request after an edit share it.
function cachedClassifier() {
  let key = null, tokens = null;
  return (doc) => {
    const k = `${doc.uri.toString()}#${doc.version}`;
    if (k !== key) { tokens = classify(doc.getText()); key = k; }
    return tokens;
  };
}

function createProviders(api) {
  const legend = new api.SemanticTokensLegend(TOKEN_TYPES, TOKEN_MODIFIERS);
  const tokensOf = cachedClassifier();
  const full = {
    provideDocumentSemanticTokens(doc) {
      return new api.SemanticTokens(encode(tokensOf(doc)));
    },
  };
  const range = {
    provideDocumentRangeSemanticTokens(doc, r) {
      const lo = r.start.line, hi = r.end.line;
      return new api.SemanticTokens(encode(tokensOf(doc).filter((t) => t.line >= lo && t.line <= hi)));
    },
  };
  return { legend, full, range };
}

function activate(context) {
  const { legend, full, range } = createProviders(vscode);
  const selector = { language: "sml" };
  context.subscriptions.push(
    vscode.languages.registerDocumentSemanticTokensProvider(selector, full, legend),
    vscode.languages.registerDocumentRangeSemanticTokensProvider(selector, range, legend),
  );
}

module.exports = { activate, deactivate() {}, createProviders };
