import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/code_history.dart';
import 'package:hamchi/jobs.dart';

String _input(String language, String source) => jsonEncode({
  'language': language,
  'source': source,
  'input': {'private_fixture': 'not visible'},
});

void main() {
  test(
    'plain function, braces, string, regex, template, comment and division',
    () {
      const body = r'''  const nested = { value: "}" };
  const pattern = /[{}]/g;
  const template = `line
    ${nested.value + `inner ${2}`}
  `;
  // } comment
  /* { */ return {text: template, count: 12 / 3};''';
      final input = _input(
        'javascript',
        'export function main(input) {\n$body\n}',
      );
      final code = codeHistoryDisplay(input, 'javascript');
      expect(code.language, 'javascript');
      expect(code.source, body);
      expect(jsonDecode(input)['input']['private_fixture'], 'not visible');
    },
  );

  test('async and simple TypeScript annotations retain body indentation', () {
    const source =
        '''export async function main(input: { count: number }): Promise<number> {
  if (input.count) {
    return input.count;
  }
  return 0;
};''';
    final code = codeHistoryDisplay(_input('typescript', source), null);
    expect(code.language, 'typescript');
    expect(code.source, '''  if (input.count) {
    return input.count;
  }
  return 0;''');
  });

  test('Python simple wrapper and meaningful multiline content', () {
    const body = '''    if input:
        return {"key": input}
    return None''';
    expect(
      codeHistoryDisplay(
        _input('python', 'def main(input: dict) -> dict:\n$body\n'),
        'python',
      ).source,
      body,
    );
    const helper =
        'def main(input):\n    return helper(input)\n\ndef helper(input):\n    return input';
    expect(codeHistoryDisplay(_input('python', helper), null).source, helper);
    const multiline =
        'def main(input):\n    return """first\nmeaningful zero-indent space\n"""';
    expect(
      codeHistoryDisplay(_input('python', multiline), null).source,
      multiline,
    );
  });

  test('keep complete source if wrapper cannot safely be isolated', () {
    for (final source in [
      'const helper = () => 3;\nexport function main() { return helper(); }',
      'export function main() { return helper(); }\nfunction helper() { return 3; }',
      'export function main(): {count: number} { return {count: 3}; }',
      'export function main() { if (true) /}/.test("}"); return 3; }',
      'export function main() { return "unterminated; }',
    ]) {
      expect(
        codeHistoryDisplay(_input('typescript', source), null).source,
        source,
      );
    }
    expect(
      codeHistoryDisplay(
        '{"language":"javascript","input":"hidden"',
        'javascript',
      ).source,
      '코드 소스를 표시할 수 없어요.',
    );
    expect(
      codeHistoryDisplay({
        'language': 'ruby',
        'source': 'puts "ok"',
        'input': 'hidden',
      }, null).source,
      'puts "ok"',
    );
  });

  test('single return exposes only the exact expression', () {
    for (final language in ['javascript', 'typescript']) {
      for (final expression in [
        '42',
        'Array.from({length: 9}, (_, i) => Array.from({length: 9}, (_, j) => (i + 1) * (j + 1)))',
        r'"return ; {}"',
        r'/[;{}]/g.test("}")',
        '42 / 2',
      ]) {
        final source = 'export function main(input) { return $expression; }';
        expect(
          codeHistoryDisplay(_input(language, source), language).source,
          expression,
        );
      }
    }
    const multiLine =
        'Array.from(\n  {length: 9},\n  (_, i) => { return i + 1; }\n)';
    expect(
      codeHistoryDisplay(
        _input('javascript', 'export function main() { return $multiLine; }'),
        null,
      ).source,
      multiLine,
    );
    const template = r'''`line
  ${1 + 2}`''';
    expect(
      codeHistoryDisplay(
        _input('javascript', 'export function main() { return $template; }'),
        null,
      ).source,
      template,
    );
    expect(
      codeHistoryDisplay(
        _input('javascript', 'export function main() { return(42); }'),
        null,
      ).source,
      '(42)',
    );
    expect(
      codeHistoryDisplay(
        _input('python', 'def main(input):\n    return 42\n'),
        null,
      ).source,
      '42',
    );
    expect(
      codeHistoryDisplay(
        _input('python', 'def main(input):\n    return {"name": "return ;"}\n'),
        null,
      ).source,
      '{"name": "return ;"}',
    );
  });

  test(
    'retain returns if there is another statement, ASI, or ambiguous comment',
    () {
      for (final body in [
        '  const x=42; return x;',
        '  if (input) return 42; return 0;',
        '  return 42; sideEffect();',
        '  return 42\n  sideEffect()',
        '  return\n  42;',
        '  return /* meaning */ 42;',
        '  return 42; // keep this comment',
        '  // note\n  return 42;',
        '  return;',
        '  return 42;;',
      ]) {
        expect(
          codeHistoryDisplay(
            _input('javascript', 'export function main(input) {\n$body\n}'),
            null,
          ).source,
          body,
        );
      }
      for (final body in [
        '    return 42; another()',
        '    return 42 # note',
        '    return 42\n    another()',
        '    if input: return 42',
      ]) {
        expect(
          codeHistoryDisplay(
            _input('python', 'def main(input):\n$body\n'),
            null,
          ).source,
          body,
        );
      }
      const source =
          'export function main(input) { return helper(input); }\nfunction helper(x) { return x; }';
      expect(
        codeHistoryDisplay(_input('javascript', source), null).source,
        source,
      );
    },
  );

  testWidgets(
    'job history shows exact 42 as collapsed preview and expanded source',
    (t) async {
      const source = 'export function main(input) { return 42; }';
      final event = <String, dynamic>{
        'kind': 'tool',
        'tool': 'code',
        'language': 'javascript',
        'summary': '계산',
        'input': _input('javascript', source),
        'message': '',
      };
      await t.pumpWidget(
        MaterialApp(home: JobDetails(_HistoryApi(event), 'fixture')),
      );
      await t.pumpAndSettle();
      expect(find.text('42'), findsOneWidget);
      expect(find.textContaining('return 42'), findsNothing);
      expect(find.textContaining('private_fixture'), findsNothing);
      await t.tap(find.textContaining('코드 실행 · javascript'));
      await t.pumpAndSettle();
      expect(find.text('42'), findsNWidgets(2));
      expect(find.text('fixture result'), findsOneWidget);
      expect(find.textContaining('return 42'), findsNothing);
      expect(event['input'], _input('javascript', source));
    },
  );

  testWidgets(
    'job history renders body in collapsed and expanded views with result and raw input intact',
    (t) async {
      const code = 'export function main(input) {\n  return {answer: 42};\n}';
      final event = <String, dynamic>{
        'kind': 'tool',
        'tool': 'code',
        'language': 'javascript',
        'summary': '계산',
        'input': _input('javascript', code),
        'message': '',
      };
      final api = _HistoryApi(event);
      await t.pumpWidget(MaterialApp(home: JobDetails(api, 'fixture')));
      await t.pumpAndSettle();
      expect(find.textContaining('코드 실행 · javascript'), findsOneWidget);
      expect(find.text('{answer: 42}'), findsOneWidget);
      expect(find.textContaining('export function main'), findsNothing);
      expect(find.textContaining('private_fixture'), findsNothing);
      expect(find.textContaining('fixture result'), findsNothing);
      await t.tap(find.textContaining('코드 실행 · javascript'));
      await t.pumpAndSettle();
      expect(find.text('{answer: 42}'), findsNWidgets(2));
      expect(find.text('fixture result'), findsOneWidget);
      expect(find.textContaining('export function main'), findsNothing);
      expect(find.textContaining('private_fixture'), findsNothing);
      expect(event['input'], _input('javascript', code));
      await t.tap(find.textContaining('코드 실행 · javascript'));
      await t.pumpAndSettle();
      expect(find.text('fixture result'), findsNothing);
    },
  );
}

class _HistoryApi extends Fake implements Api {
  _HistoryApi(this.event);
  final Json event;
  @override
  Future<Json> post(String path, Json body) async => {
    'id': 'fixture',
    'status': 'complete',
    'time': 12345,
    'count': 1,
    'entries': [
      {'kind': 'user', 'message': '계산해줘'},
      event,
      {'kind': 'result', 'tool': 'code', 'output': 'fixture result'},
    ],
  };
}
