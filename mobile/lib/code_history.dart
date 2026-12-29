import 'dart:convert';

/// Presentation only: the task log retains the original tool input.
class CodeHistoryDisplay {
  const CodeHistoryDisplay(this.language, this.source);
  final String language;
  final String source;
}

CodeHistoryDisplay codeHistoryDisplay(Object? input, Object? recordedLanguage) {
  final label = recordedLanguage is String ? recordedLanguage : '';
  try {
    final data = input is String ? jsonDecode(input) : input;
    if (data is Map && data['source'] is String) {
      final source = data['source'] as String;
      final language = label.isNotEmpty
          ? label
          : data['language'] is String
          ? data['language'] as String
          : '';
      final body = switch (language.toLowerCase()) {
        'javascript' || 'typescript' => _javascriptBody(source),
        'python' => _pythonBody(source),
        _ => null,
      };
      // Only a safely isolated main wrapper may lose its return keyword.
      // Everything else remains verbatim, including helper declarations.
      return CodeHistoryDisplay(
        language,
        body == null
            ? source
            : _singleReturn(body, python: language.toLowerCase() == 'python') ??
                  body,
      );
    }
  } catch (_) {
    // Do not render the raw JSON envelope or its input data when decoding fails.
  }
  return CodeHistoryDisplay(label, '코드 소스를 표시할 수 없어요.');
}

String? _javascriptBody(String source) {
  final prefix = RegExp(
    r'^\s*export\s+(?:async\s+)?function\s+main\s*\(',
  ).firstMatch(source);
  if (prefix == null) return null;
  final paramsEnd = _balancedEnd(source, prefix.end - 1);
  if (paramsEnd == null) return null;
  var bodyStart = _skipSpace(source, paramsEnd);
  // Common TypeScript return annotations; a more complex annotation or a
  // helper declaration is intentionally kept verbatim rather than guessed.
  if (bodyStart < source.length && source[bodyStart] == ':') {
    final annotation = RegExp(
      r'^:\s*[\w$]+(?:\.[\w$]+)*(?:\s*<[\w$.,\s\[\]|<>?]+>)?(?:\[\])?\s*',
    ).firstMatch(source.substring(bodyStart));
    if (annotation == null) return null;
    bodyStart += annotation.end;
  }
  if (bodyStart >= source.length || source[bodyStart] != '{') return null;
  final end = _balancedEnd(source, bodyStart);
  if (end == null || !RegExp(r'^\s*;?\s*$').hasMatch(source.substring(end))) {
    return null;
  }
  // Keep original indentation, including spaces inside multiline strings.
  return _withoutBoundaryLines(source.substring(bodyStart + 1, end - 1));
}

String? _pythonBody(String source) {
  final header = RegExp(
    r'^(?:\r?\n)*(?:async[\t ]+)?def[\t ]+main[\t ]*\([^()\r\n]*\)[\t ]*(?:->[^:\r\n]+)?[\t ]*:[\t ]*\r?\n',
  ).firstMatch(source);
  if (header == null) return null;
  final body = source.substring(header.end);
  final lines = body.split('\n');
  // A dedented line could be another function, a call, or part of a multiline
  // string. Keep the complete source if we cannot establish a sole wrapper.
  if (lines.any(
    (line) =>
        line.trim().isNotEmpty &&
        !line.startsWith(' ') &&
        !line.startsWith('\t'),
  )) {
    return null;
  }
  return _withoutBoundaryLines(body);
}

String _withoutBoundaryLines(String body) {
  // Remove only the wrapper's adjacent line breaks / horizontal whitespace.
  // Do not dedent (that could change whitespace inside strings).
  return body
      .replaceFirst(RegExp(r'^[\t ]*\r?\n'), '')
      .replaceFirst(RegExp(r'\r?\n[\t ]*$'), '');
}

/// Compact a sole return statement, never another statement or a bare return.
String? _singleReturn(String body, {required bool python}) {
  final match = RegExp(r'^\s*return(?:[ \t]+|(?=[([{]))').firstMatch(body);
  if (match == null) return null;
  var expression = body.substring(match.end).trimRight();
  // JS return followed by a line terminator means an empty return (ASI).
  if (expression.isEmpty ||
      expression.startsWith(RegExp(r'[\r\n\u2028\u2029]'))) {
    return null;
  }
  if (python &&
      (expression.contains(RegExp(r'[\r\n#]')) ||
          expression.contains('"""') ||
          expression.contains("'''"))) {
    // A Python multiline expression/string or comment needs a language parser.
    return null;
  }
  if (expression.endsWith(';')) {
    expression = expression.substring(0, expression.length - 1).trimRight();
  }
  if (expression.isEmpty) return null;
  // Scan a synthetic outer delimiter; a top-level semicolon, comment or
  // newline could separate statements. Nested expressions and literal
  // content are skipped by the existing scanner, never reserialized.
  final wrapped = '($expression)';
  if (_balancedEnd(wrapped, 0, singleExpression: true) != wrapped.length) {
    return null;
  }
  return expression;
}

int _skipSpace(String s, int i) {
  while (i < s.length && s[i].trim().isEmpty) {
    i++;
  }
  return i;
}

bool _word(String c) => RegExp(r'[\w$]').hasMatch(c) || c.codeUnitAt(0) > 127;

const _pairs = {'(': ')', '[': ']', '{': '}'};
const _expressionKeywords = {
  'return',
  'throw',
  'case',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'new',
  'in',
  'of',
  'instanceof',
  'else',
  'do',
};

enum _BeforeSlash { expression, atom, ambiguous }

/// Returns the offset after a matching delimiter or null if ambiguous.
/// Handles string/comment/regex/template delimiters without modifying text.
int? _balancedEnd(
  String s,
  int start, {
  int recursion = 0,
  bool singleExpression = false,
}) {
  if (recursion > 24) return null;
  final closing = _pairs[s[start]];
  if (closing == null) return null;
  final stack = <String>[closing];
  var previous = _BeforeSlash.expression;
  var lineBreak = false;
  var propertyAccess = false;
  var i = start + 1;
  while (i < s.length) {
    final c = s[i];
    if (singleExpression &&
        stack.length == 1 &&
        (c == ';' ||
            c == '\n' ||
            c == '\r' ||
            c == '\u2028' ||
            c == '\u2029' ||
            s.startsWith('//', i) ||
            s.startsWith('/*', i))) {
      return null;
    }
    if (c.trim().isEmpty) {
      lineBreak |= c == '\n' || c == '\r';
      i++;
      continue;
    }
    if (s.startsWith('//', i)) {
      final end = s.indexOf('\n', i + 2);
      if (end < 0) return null;
      i = end;
      continue;
    }
    if (s.startsWith('/*', i)) {
      final end = s.indexOf('*/', i + 2);
      if (end < 0) return null;
      lineBreak |= s.substring(i + 2, end).contains(RegExp(r'[\r\n]'));
      i = end + 2;
      continue;
    }
    if (c == "'" || c == '"') {
      final end = _quotedEnd(s, i, c);
      if (end == null) return null;
      i = end;
      previous = _BeforeSlash.atom;
    } else if (c == '`') {
      final end = _templateEnd(s, i, recursion + 1);
      if (end == null) return null;
      i = end;
      previous = _BeforeSlash.atom;
    } else if (c == '/') {
      if (previous == _BeforeSlash.expression) {
        final end = _regexEnd(s, i);
        if (end == null) return null;
        i = end;
        previous = _BeforeSlash.atom;
      } else if (previous == _BeforeSlash.atom && !lineBreak) {
        // Division after an unambiguous expression on the same line.
        i += s.startsWith('/=', i) ? 2 : 1;
        previous = _BeforeSlash.expression;
      } else {
        return null;
      }
    } else if (_pairs.containsKey(c)) {
      stack.add(_pairs[c]!);
      previous = _BeforeSlash.expression;
      i++;
    } else if (_pairs.containsValue(c)) {
      if (stack.isEmpty || stack.removeLast() != c) return null;
      i++;
      if (stack.isEmpty) return i;
      previous = c == ']' ? _BeforeSlash.atom : _BeforeSlash.ambiguous;
    } else if (_word(c)) {
      final from = i++;
      while (i < s.length && _word(s[i])) {
        i++;
      }
      previous =
          !propertyAccess && _expressionKeywords.contains(s.substring(from, i))
          ? _BeforeSlash.expression
          : _BeforeSlash.atom;
    } else {
      if (s.startsWith('++', i) || s.startsWith('--', i)) {
        previous = _BeforeSlash.ambiguous;
        i += 2;
      } else {
        previous = c == '.' ? _BeforeSlash.ambiguous : _BeforeSlash.expression;
        i++;
      }
    }
    propertyAccess = c == '.';
    lineBreak = false;
  }
  return null;
}

int? _quotedEnd(String s, int start, String quote) {
  for (var i = start + 1; i < s.length; i++) {
    final c = s[i];
    if (c == '\\') {
      i++;
    } else if (c == quote) {
      return i + 1;
    } else if (c == '\n' || c == '\r') {
      return null;
    }
  }
  return null;
}

int? _templateEnd(String s, int start, int recursion) {
  if (recursion > 24) return null;
  var i = start + 1;
  while (i < s.length) {
    if (s[i] == '\\') {
      i += 2;
    } else if (s[i] == '`') {
      return i + 1;
    } else if (s.startsWith(r'${', i)) {
      final end = _balancedEnd(s, i + 1, recursion: recursion);
      if (end == null) return null;
      i = end;
    } else {
      i++;
    }
  }
  return null;
}

int? _regexEnd(String s, int start) {
  var inClass = false;
  for (var i = start + 1; i < s.length; i++) {
    final c = s[i];
    if (c == '\n' || c == '\r') return null;
    if (c == '\\') {
      i++;
    } else if (c == '[') {
      // Unicode-set nested character classes require a full parser.
      if (inClass) return null;
      inClass = true;
    } else if (c == ']') {
      inClass = false;
    } else if (c == '/' && !inClass) {
      i++;
      while (i < s.length && RegExp(r'[a-z]').hasMatch(s[i])) {
        i++;
      }
      return i;
    }
  }
  return null;
}
