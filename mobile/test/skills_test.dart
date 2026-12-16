import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/skills.dart';

class _Api extends Fake implements Api {
  final calls = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/skills');
    calls.add(body);
    const info = {
      'name': 'example',
      'description': 'Public example',
      'enabled': 0,
      'connector': 1,
      'revision': 2,
    };
    const doc =
        '---\nname: example\ndescription: Public example\n---\nCheck sources';
    return switch (body['op']) {
      'list' => {
        'items': [info],
      },
      'search' => {
        'items': [
          {'name': 'example', 'repo': 'test/skills'},
        ],
      },
      'preview' => {
        'name': 'example',
        'source':
            'https://raw.githubusercontent.com/test/skills/main/skills/example/SKILL.md',
        'document': doc,
      },
      'get' => {
        ...info,
        'document': body['revision'] == 1 ? 'old' : doc,
        'stats': {'runs': 2, 'failures': 1, 'errors': 1, 'tools': 3},
        'history': [
          {'revision': 1},
        ],
      },
      'draft' => {
        'name': 'example',
        'changes': '새 검증 단계',
        'revision': 2,
        'document': '$doc again',
      },
      _ => {'ok': true},
    };
  }
}

void main() {
  testWidgets(
    'external search and preview from chat only install after approval',
    (t) async {
      final api = _Api();
      await t.pumpWidget(
        MaterialApp(
          home: SkillsPage(
            api,
            action: const {'op': 'search', 'query': 'example'},
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.text('test/skills'));
      await t.pumpAndSettle();
      expect(api.calls.map((r) => r['op']), ['search', 'preview']);
      expect(find.textContaining('Check sources'), findsOneWidget);
      await t.tap(find.text('커넥터로 표시'));
      await t.pumpAndSettle();
      await t.tap(find.text('자동 적용'));
      await t.pumpAndSettle();
      expect(api.calls.length, 2);
      final save = find.text('검토한 스킬 설치');
      await t.scrollUntilVisible(
        save,
        160,
        scrollable: find.byType(Scrollable).first,
      );
      await t.pumpAndSettle();
      await t.tap(save);
      await t.pumpAndSettle();
      expect(api.calls[2]['op'], 'save');
      expect(api.calls[2]['connector'], true);
      expect(api.calls[2]['enabled'], false);
      expect(api.calls[2]['source'], contains('test/skills'));
    },
  );
  testWidgets(
    'proposes revisions and uses current revision for stale-write protection',
    (t) async {
      final api = _Api();
      await t.pumpWidget(
        MaterialApp(
          home: SkillsPage(
            api,
            action: const {'op': 'manage', 'name': 'example'},
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('실패 1회'), findsOneWidget);
      await t.tap(find.text('자동 적용'));
      await t.pumpAndSettle();
      expect(api.calls.last, {
        'op': 'toggle',
        'name': 'example',
        'enabled': true,
        'connector': true,
        'revision': 2,
      });
      await t.tap(find.text('실행 기록으로 개선안 작성'));
      await t.pumpAndSettle();
      await t.tap(find.text('작성'));
      await t.pumpAndSettle();
      expect(find.text('새 검증 단계'), findsOneWidget);
      expect(api.calls.last['op'], 'draft');
      final save = find.text('새 버전 저장');
      await t.ensureVisible(save);
      await t.pumpAndSettle();
      await t.tap(save);
      await t.pumpAndSettle();
      expect(api.calls[3]['revision'], 2);
      expect(api.calls[3]['document'], endsWith('again'));
    },
  );
}
