import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/jobs.dart';

class _JobApi implements Api {
  bool stopped = false;
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/tasks');
    if (body['op'] == 'cancel') stopped = true;
    final row = {
      'status': stopped ? 'cancelled' : 'running',
      'time': 12345,
      'tool': 'shell',
      'kind': 'tool',
      'id': 'task',
      'count': 1,
    };
    if (body['op'] == 'list') {
      return {
        'items': [row],
      };
    }
    return {
      ...row,
      'entries': <Json>[
        {'kind': 'user', 'message': '글자를 세어 줘'},
        {
          'kind': 'tool',
          'summary': '문자 수 계산',
          'message': '계산할게요.',
          'tool': 'shell',
          'input': 'wc -m',
        },
        {'kind': 'result', 'output': '13', 'tool': 'shell'},
        if (stopped) {'kind': 'stop', 'message': '중단됨'},
      ],
    };
  }

  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

void main() {
  for (final allow in [true, false]) {
    testWidgets(
      'approve or reject only the displayed connector action ($allow)',
      (t) async {
        final api = _ApprovalApi();
        await t.pumpWidget(MaterialApp(home: JobDetails(api, 'test')));
        await t.pump();
        expect(find.text('실행 확인 필요'), findsOneWidget);
        expect(find.textContaining('https://example.org/mcp'), findsOneWidget);
        expect(api.approvals, isEmpty);
        final button = find.text(allow ? '한 번 실행' : '거절');
        await t.ensureVisible(button);
        await t.pump();
        await t.tap(button);
        await t.pumpAndSettle();
        expect(api.approvals, [
          {'op': 'approval', 'id': 'test', 'seq': 3, 'allow': allow},
        ]);
        expect(find.text('처리 결과'), findsOneWidget);
        expect(find.text('커넥터 실행 확인'), findsNothing);
      },
    );
  }

  testWidgets(
    'tap a compact job, expand shell output, cancel and refresh status',
    (tester) async {
      final board = JobBoard(_JobApi());
      addTearDown(board.dispose);
      await board.refresh();
      await tester.pumpWidget(
        MaterialApp(home: Scaffold(body: JobRow(board, 'task'))),
      );
      Future<void> tap(String label) async {
        await tester.tap(find.text(label));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 450));
        await tester.pump();
      }

      expect(find.text('13'), findsNothing);
      await tap('셸 사용 중');
      expect(find.text('문자 수 계산'), findsOneWidget);
      await tap('셸  ·  결과');
      expect(find.text('13'), findsOneWidget);
      await tap('중단');
      expect(find.text('중단됨'), findsOneWidget);
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(find.text('작업 중단'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );
}

class _ApprovalApi extends Fake implements Api {
  final approvals = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/tasks');
    if (body['op'] == 'approval') {
      approvals.add(body);
      return {'ok': true};
    }
    return {
      'status': approvals.isEmpty ? 'running' : 'complete',
      'seq': 3,
      'time': 12345,
      'approval': approvals.isEmpty,
      'entries': <Json>[
        {'kind': 'user', 'message': '@notes 메모 등록'},
        {
          'kind': 'tool',
          'tool': 'mcp',
          'approval': true,
          'summary': 'notes · add_note',
          'input': 'https://example.org/mcp\nadd_note\n{"title":"test"}',
        },
        if (approvals.isNotEmpty)
          {'kind': 'result', 'output': 'ok', 'tool': 'mcp'},
        if (approvals.isNotEmpty) {'kind': 'answer', 'message': '처리 결과'},
      ],
    };
  }
}
