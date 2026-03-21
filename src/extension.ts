import * as vscode from 'vscode';

const SUPPORTED_LANGUAGES = new Set(['c', 'cpp']);

type VariableKind = 'scalar' | 'pointer' | 'array';

interface PrefixRules {
	localScalarPrefix: string;
	localPointerPrefix: string;
	localArrayPrefix: string;
	globalScalarPrefix: string;
	globalPointerPrefix: string;
	globalArrayPrefix: string;
}

interface VariableCandidate {
	name: string;
	nameStart: number;
	nameEnd: number;
	kind: VariableKind;
	isGlobal: boolean;
	declarationText: string;
}

export function activate(context: vscode.ExtensionContext): void {
  //todo, will be removed
  console.log("GM Object Name Checker activated");
  vscode.window.showInformationMessage("GM Object Name Checker activated");
	const diagnosticCollection =
		vscode.languages.createDiagnosticCollection('gmObjectNameChecker');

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
			if (e.affectsConfiguration('gmObjectNameChecker')) {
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

	const config = vscode.workspace.getConfiguration('gmObjectNameChecker');

	const maxLen = config.get<number>('maxIdentifierLength', 31);
	const checkFunctions = config.get<boolean>('enableFunctions', true);
	const checkVariables = config.get<boolean>('enableVariables', true);
	const enablePrefixRules = config.get<boolean>('enablePrefixRules', true);

	const prefixRules: PrefixRules = {
		localScalarPrefix: config.get<string>('localScalarPrefix', 'Le'),
		localPointerPrefix: config.get<string>('localPointerPrefix', 'Lp'),
		localArrayPrefix: config.get<string>('localArrayPrefix', 'La'),
		globalScalarPrefix: config.get<string>('globalScalarPrefix', 'Ve'),
		globalPointerPrefix: config.get<string>('globalPointerPrefix', 'Vp'),
		globalArrayPrefix: config.get<string>('globalArrayPrefix', 'Va')
	};

	const text = document.getText();
	const sanitized = sanitizeCode(text);
	const diagnostics: vscode.Diagnostic[] = [];

	const variables =
		(checkVariables || enablePrefixRules)
			? findVariableCandidates(sanitized)
			: [];

	if (checkFunctions) {
		diagnostics.push(...findLongFunctionNames(document, sanitized, maxLen));
	}

	if (checkVariables) {
		diagnostics.push(...buildVariableLengthDiagnostics(document, variables, maxLen));
	}

	if (enablePrefixRules) {
		diagnostics.push(...buildVariablePrefixDiagnostics(document, variables, prefixRules));
	}

	collection.set(document.uri, dedupeDiagnostics(diagnostics));
}

function sanitizeCode(text: string): string {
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

	const functionRegex = /\b([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?=\{|;)/g;
	const skip = new Set(['if', 'for', 'while', 'switch', 'return', 'sizeof']);

	let match: RegExpExecArray | null;
	while ((match = functionRegex.exec(text)) !== null) {
		const name = match[1];
		if (skip.has(name)) {
			continue;
		}

		if (name.length > maxLen) {
			const fullMatch = match[0];
			const nameOffsetInMatch = fullMatch.indexOf(name);
			const absoluteStart = match.index + nameOffsetInMatch;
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

	return diagnostics;
}

function findVariableCandidates(text: string): VariableCandidate[] {
	const candidates: VariableCandidate[] = [];
	const lines = text.split('\n');

	let braceDepth = 0;
	let offset = 0;

	for (const line of lines) {
		const trimmed = line.trim();
		const depthAtLineStart = braceDepth;

		const isCandidateLine =
			trimmed.length > 0 &&
			trimmed.endsWith(';') &&
			!trimmed.startsWith('#') &&
			!trimmed.startsWith('return') &&
			!trimmed.startsWith('goto') &&
			!trimmed.startsWith('break') &&
			!trimmed.startsWith('continue') &&
			!trimmed.startsWith('typedef') &&
			!trimmed.startsWith('struct ') &&
			!trimmed.startsWith('enum ') &&
			!trimmed.startsWith('union ') &&
			!trimmed.includes('(') &&
			!trimmed.includes(')');

		if (isCandidateLine) {
			const match = /([A-Za-z_]\w*)\s*(\[[^\]]*\])?\s*(=\s*[^;]+)?;\s*$/.exec(trimmed);

			if (match) {
				const name = match[1];
				const nameIndexInLine = line.lastIndexOf(name);

				if (nameIndexInLine >= 0) {
					const beforeName = line.slice(0, nameIndexInLine);
					const afterName = line.slice(nameIndexInLine + name.length);

					let kind: VariableKind = 'scalar';
					if (beforeName.includes('*')) {
						kind = 'pointer';
					} else if (afterName.includes('[')) {
						kind = 'array';
					}

					candidates.push({
						name,
						nameStart: offset + nameIndexInLine,
						nameEnd: offset + nameIndexInLine + name.length,
						kind,
						isGlobal: depthAtLineStart === 0,
						declarationText: line
					});
				}
			}
		}

		for (const ch of line) {
			if (ch === '{') {
				braceDepth++;
			} else if (ch === '}') {
				braceDepth = Math.max(0, braceDepth - 1);
			}
		}

		offset += line.length + 1;
	}

	return candidates;
}

function splitIntoStatements(text: string): Array<{ text: string; start: number; braceDepth: number }> {
	const result: Array<{ text: string; start: number; braceDepth: number }> = [];

	let braceDepth = 0;
	let statementStart = 0;
	let currentBraceDepthAtStatementStart = 0;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];

		if (i === statementStart) {
			currentBraceDepthAtStatementStart = braceDepth;
		}

		if (ch === '{') {
			braceDepth++;
		} else if (ch === '}') {
			braceDepth = Math.max(0, braceDepth - 1);
		} else if (ch === ';') {
			result.push({
				text: text.slice(statementStart, i + 1),
				start: statementStart,
				braceDepth: currentBraceDepthAtStatementStart
			});
			statementStart = i + 1;
		}
	}

	return result;
}

function looksLikeVariableDeclaration(statement: string): boolean {
	const s = statement.replace(/\s+/g, ' ').trim();

	if (!s.endsWith(';')) {
		return false;
	}

	if (s.includes('(') || s.includes(')')) {
		return false;
	}

	if (/^\s*(return|goto|break|continue)\b/.test(s)) {
		return false;
	}

	if (/^\s*#/.test(s)) {
		return false;
	}

	if (/^\s*(typedef|struct\b\s*\{|union\b\s*\{|enum\b\s*\{)/.test(s)) {
		return false;
	}

	return /\b[A-Za-z_]\w*\b/.test(s);
}

function extractDeclarators(statement: string): Array<{
	name: string;
	nameStartInStatement: number;
	nameEndInStatement: number;
	kind: VariableKind;
}> {
	const results: Array<{
		name: string;
		nameStartInStatement: number;
		nameEndInStatement: number;
		kind: VariableKind;
	}> = [];

	const withoutSemicolon = statement.replace(/;\s*$/, '');
	const parts = splitTopLevelDeclarators(withoutSemicolon);

	if (parts.length === 0) {
		return results;
	}

	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		const nameMatch = /([A-Za-z_]\w*)/.exec(part.text);
		if (!nameMatch) {
			continue;
		}

		const name = nameMatch[1];
		const localNameStart = part.start + nameMatch.index;
		const localNameEnd = localNameStart + name.length;

		// Skip likely type-only first segment, e.g. "static const BYTE"
		if (i === 0 && isProbablyTypeSegment(part.text, name)) {
			continue;
		}

		const kind = classifyDeclarator(part.text, name);

		results.push({
			name,
			nameStartInStatement: localNameStart,
			nameEndInStatement: localNameEnd,
			kind
		});
	}

	return results;
}

function splitTopLevelDeclarators(statement: string): Array<{ text: string; start: number }> {
	const parts: Array<{ text: string; start: number }> = [];
	let depthSquare = 0;
	let depthAngle = 0;
	let partStart = 0;

	for (let i = 0; i < statement.length; i++) {
		const ch = statement[i];

		if (ch === '[') {
			depthSquare++;
		} else if (ch === ']') {
			depthSquare = Math.max(0, depthSquare - 1);
		} else if (ch === '<') {
			depthAngle++;
		} else if (ch === '>') {
			depthAngle = Math.max(0, depthAngle - 1);
		} else if (ch === ',' && depthSquare === 0 && depthAngle === 0) {
			parts.push({
				text: statement.slice(partStart, i),
				start: partStart
			});
			partStart = i + 1;
		}
	}

	parts.push({
		text: statement.slice(partStart),
		start: partStart
	});

	return parts;
}

function isProbablyTypeSegment(segment: string, firstWord: string): boolean {
	const normalized = segment.replace(/\s+/g, ' ').trim();

	if (normalized === firstWord) {
		return false;
	}

	const tokens = normalized.split(/\s+/);
	if (tokens.length <= 1) {
		return false;
	}

	const lastToken = tokens[tokens.length - 1];

	// If the final token is the matched word and the text before it looks like a type,
	// treat it as a real declaration.
	if (lastToken === firstWord) {
		return false;
	}

	return true;
}

function classifyDeclarator(segment: string, name: string): VariableKind {
	const nameIndex = segment.indexOf(name);
	if (nameIndex < 0) {
		return 'scalar';
	}

	const before = segment.slice(0, nameIndex);
	const after = segment.slice(nameIndex + name.length);

	if (/\*/.test(before)) {
		return 'pointer';
	}

	if (/\[/.test(after)) {
		return 'array';
	}

	return 'scalar';
}

function buildVariableLengthDiagnostics(
	document: vscode.TextDocument,
	variables: VariableCandidate[],
	maxLen: number
): vscode.Diagnostic[] {
	const diagnostics: vscode.Diagnostic[] = [];

	for (const variable of variables) {
		if (variable.name.length > maxLen) {
			diagnostics.push(
				createDiagnostic(
					document,
					variable.nameStart,
					variable.nameEnd,
					`Variable name '${variable.name}' has length ${variable.name.length}, which exceeds the configured limit of ${maxLen}.`
				)
			);
		}
	}

	return diagnostics;
}

function buildVariablePrefixDiagnostics(
	document: vscode.TextDocument,
	variables: VariableCandidate[],
	rules: PrefixRules
): vscode.Diagnostic[] {
	const diagnostics: vscode.Diagnostic[] = [];

	for (const variable of variables) {
		const expectedPrefix = getExpectedPrefix(variable.isGlobal, variable.kind, rules);

		if (!variable.name.startsWith(expectedPrefix)) {
			const scopeText = variable.isGlobal ? 'global' : 'local';

			diagnostics.push(
				createDiagnostic(
					document,
					variable.nameStart,
					variable.nameEnd,
					`${capitalize(scopeText)} ${variable.kind} variable '${variable.name}' should start with '${expectedPrefix}'.`
				)
			);
		}
	}

	return diagnostics;
}

function getExpectedPrefix(
	isGlobal: boolean,
	kind: VariableKind,
	rules: PrefixRules
): string {
	if (isGlobal) {
		if (kind === 'pointer') {
			return rules.globalPointerPrefix;
		}
		if (kind === 'array') {
			return rules.globalArrayPrefix;
		}
		return rules.globalScalarPrefix;
	}

	if (kind === 'pointer') {
		return rules.localPointerPrefix;
	}
	if (kind === 'array') {
		return rules.localArrayPrefix;
	}
	return rules.localScalarPrefix;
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

	diagnostic.source = 'gm-objectnamechecker';
	return diagnostic;
}

function dedupeDiagnostics(diagnostics: vscode.Diagnostic[]): vscode.Diagnostic[] {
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

function capitalize(value: string): string {
	if (!value) {
		return value;
	}
	return value.charAt(0).toUpperCase() + value.slice(1);
}