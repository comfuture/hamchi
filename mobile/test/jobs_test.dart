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
