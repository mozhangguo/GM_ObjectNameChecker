import * as vscode from 'vscode';

const SUPPORTED_LANGUAGES = new Set(['c', 'cpp']);

export function activate(context: vscode.ExtensionContext): void {
  const diagnosticCollection =
    vscode.languages.createDiagnosticCollection('cNameLengthChecker');

  context.subscriptions.push(diagnosticCollection);

  const refresh = (document?: vscode.TextDocument): void => {
    if (document) {
      validateDocument(document, diagnosticCollection);
      return;
    }

    for (const doc of vscode.workspace.textDocuments) {
      validateDocument(doc, diagnosticCollection);
    }
  };

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => refresh(doc)),
    vscode.workspace.onDidChangeTextDocument((e) => refresh(e.document)),
    vscode.workspace.onDidCloseTextDocument((doc) => diagnosticCollection.delete(doc.uri)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('cNameLengthChecker')) {
        refresh();
      }
    })
  );

  refresh();
}

export function deactivate(): void {
  // no-op
}

function validateDocument(
  document: vscode.TextDocument,
  collection: vscode.DiagnosticCollection
): void {
  if (!SUPPORTED_LANGUAGES.has(document.languageId)) {
    return;
  }

  const config = vscode.workspace.getConfiguration('cNameLengthChecker');
  const maxLen = config.get<number>('maxIdentifierLength', 31);
  const checkFunctions = config.get<boolean>('enableFunctions', true);
  const checkVariables = config.get<boolean>('enableVariables', true);

  const text = document.getText();
  const diagnostics: vscode.Diagnostic[] = [];

  // Strip comments and strings to reduce false positives.
  const sanitized = sanitizeCode(text);

  if (checkFunctions) {
    diagnostics.push(...findLongFunctionNames(document, sanitized, maxLen));
  }

  if (checkVariables) {
    diagnostics.push(...findLongVariableNames(document, sanitized, maxLen));
  }

  collection.set(document.uri, diagnostics);
}

function sanitizeCode(text: string): string {
  // Replace comments and string/char literals with spaces so indexes still match.
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
    .replace(/\/\/.*$/gm, (m) => ' '.repeat(m.length))
    .replace(/"(?:\\.|[^"\\])*"/g, (m) => ' '.repeat(m.length))
    .replace(/'(?:\\.|[^'\\])*'/g, (m) => ' '.repeat(m.length));
}

function findLongFunctionNames(
  document: vscode.TextDocument,
  text: string,
  maxLen: number
): vscode.Diagnostic[] {
  const diagnostics: vscode.Diagnostic[] = [];

  // Heuristic:
  // return_type ... functionName(...) { or ;
  // Avoid control keywords.
  const functionRegex =
    /\b([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?=\{|;)/g;

  const skip = new Set(['if', 'for', 'while', 'switch', 'return', 'sizeof']);

  let match: RegExpExecArray | null;
  while ((match = functionRegex.exec(text)) !== null) {
    const name = match[1];
    if (skip.has(name)) {
      continue;
    }

    if (name.length > maxLen) {
      const startOffset = match.index;
      const fullMatch = match[0];
      const nameOffsetInMatch = fullMatch.indexOf(name);
      const absoluteStart = startOffset + nameOffsetInMatch;
      const absoluteEnd = absoluteStart + name.length;

      diagnostics.push(
        createDiagnostic(
          document,
          absoluteStart,
          absoluteEnd,
          `Function name '${name}' has length ${name.length}, which exceeds the configured limit of ${maxLen}.`
        )
      );
    }
  }

  return dedupeDiagnostics(diagnostics);
}

function findLongVariableNames(
  document: vscode.TextDocument,
  text: string,
  maxLen: number
): vscode.Diagnostic[] {
  const diagnostics: vscode.Diagnostic[] = [];

  // Heuristic for variable declarations, including pointers:
  // type ... variableName [= , ; [ ]
  //
  // Examples:
  //   int very_long_name;
  //   const char *very_long_name = ...
  //   MyType extremelyLongVariable123[10];
  const variableRegex =
    /\b(?:const|volatile|static|extern|register|signed|unsigned|short|long|struct|union|enum|typedef\s+struct|typedef\s+enum|typedef\s+union)?(?:\s+[\w]+)*\s+[*\s]*([A-Za-z_]\w*)\s*(?=[=;,\[])/g;

  const skip = new Set([
    'if', 'for', 'while', 'switch', 'return', 'case',
    'typedef', 'struct', 'union', 'enum'
  ]);

  let match: RegExpExecArray | null;
  while ((match = variableRegex.exec(text)) !== null) {
    const name = match[1];
    if (skip.has(name)) {
      continue;
    }

    // Skip likely function pointers or function declarations.
    const lookahead = text.slice(match.index, Math.min(match.index + 120, text.length));
    if (/\b[A-Za-z_]\w*\s*\(/.test(lookahead)) {
      continue;
    }

    if (name.length > maxLen) {
      const startOffset = match.index;
      const fullMatch = match[0];
      const nameOffsetInMatch = fullMatch.lastIndexOf(name);
      const absoluteStart = startOffset + nameOffsetInMatch;
      const absoluteEnd = absoluteStart + name.length;

      diagnostics.push(
        createDiagnostic(
          document,
          absoluteStart,
          absoluteEnd,
          `Variable name '${name}' has length ${name.length}, which exceeds the configured limit of ${maxLen}.`
        )
      );
    }
  }

  return dedupeDiagnostics(diagnostics);
}

function createDiagnostic(
  document: vscode.TextDocument,
  startOffset: number,
  endOffset: number,
  message: string
): vscode.Diagnostic {
  const range = new vscode.Range(
    document.positionAt(startOffset),
    document.positionAt(endOffset)
  );

  const diagnostic = new vscode.Diagnostic(
    range,
    message,
    vscode.DiagnosticSeverity.Warning
  );

  diagnostic.source = 'c-name-length-checker';
  return diagnostic;
}

function dedupeDiagnostics(
  diagnostics: vscode.Diagnostic[]
): vscode.Diagnostic[] {
  const seen = new Set<string>();
  const result: vscode.Diagnostic[] = [];

  for (const d of diagnostics) {
    const key = `${d.range.start.line}:${d.range.start.character}:${d.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(d);
    }
  }

  return result;
}