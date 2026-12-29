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
      'model': 'gpt-6.3-astra',
      'effort': 'xhigh',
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
  for (final unscoped in [true, false]) {
    testWidgets(
      'confirm the reviewed website read separately (unscoped $unscoped)',
      (t) async {
        t.view.physicalSize = const Size(390, 844);
        t.view.devicePixelRatio = 1;
        addTearDown(t.view.resetPhysicalSize);
        addTearDown(t.view.resetDevicePixelRatio);
        final api = _PausedApi({
          'browser': true,
          'unscoped': unscoped,
          'scopes': ['poppy:browser-sign-in', 'orders:read'],
          'confirmation': 'once',
        });
        await t.pumpWidget(MaterialApp(home: JobDetails(api, 'paused')));
        await t.pumpAndSettle();
        expect(find.text('shop.example'), findsOneWidget);
        expect(find.text('poppy:browser-sign-in'), findsOneWidget);
        expect(find.text('orders:read'), findsOneWidget);
        expect(
          find.textContaining('계정 전체 권한'),
          unscoped ? findsOneWidget : findsNothing,
        );
        expect(
          find.textContaining('별도 브라우저에서 미리 검토한 페이지만 읽어요'),
          findsOneWidget,
        );
        expect(find.textContaining('저장된 로그인 정보나 직접 연 탭'), findsOneWidget);
        expect(api.calls, [_getPaused]);
        final button = find.text('연결된 계정으로 계속');
        await t.ensureVisible(button);
        await t.tap(button);
        await t.pumpAndSettle();
        expect(api.calls, [
          _getPaused,
          {'op': 'poppy-resume', 'id': 'paused', 'confirmation': 'once'},
          {'op': 'get', 'id': 'next'},
        ]);
        expect(find.text('다음 작업 결과'), findsOneWidget);
      },
    );
  }

  testWidgets(
    'account review reloads a paused conversation without resuming it',
    (t) async {
      t.view.physicalSize = const Size(390, 844);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final api = _PausedApi({'company': _company}, conversation: true);
      await t.pumpWidget(MaterialApp(home: JobDetails(api, 'paused')));
      await t.pumpAndSettle();
      expect(find.text('작업 보류'), findsOneWidget);
      expect(find.text('shop.example'), findsOneWidget);
      expect(find.text('orders:read'), findsOneWidget);
      expect(find.text('이어서 묻기'), findsNothing);
      expect(find.text('연결된 계정으로 계속'), findsNothing);
      await t.tap(find.text('계정 권한 확인'));
      await t.pumpAndSettle();
      expect(find.text('기업 계정 연결'), findsOneWidget);
      expect(find.text('권한 선택'), findsOneWidget);
      expect(api.calls, [_getPaused]);
      api.authorization = {'confirmation': 'new-confirmation'};
      await t.pageBack();
      await t.pumpAndSettle();
      expect(find.text('연결된 계정으로 계속'), findsOneWidget);
      expect(find.textContaining('new-confirmation'), findsNothing);
      expect(find.text('이어서 묻기'), findsNothing);
      expect(api.calls, [_getPaused, _getPaused]);
      await t.tap(find.text('연결된 계정으로 계속'));
      await t.pumpAndSettle();
      expect(api.calls[2], {
        'op': 'poppy-resume',
        'id': 'paused',
        'confirmation': 'new-confirmation',
      });
      expect(find.text('다음 작업 결과'), findsOneWidget);
    },
  );

  testWidgets('a confirmed MCP read resumes once even on a double tap', (
    t,
  ) async {
    final api = _PausedApi({'confirmation': 'one-use'});
    await t.pumpWidget(MaterialApp(home: JobDetails(api, 'paused')));
    await t.pumpAndSettle();
    expect(find.text('shop.example'), findsOneWidget);
    expect(find.text('orders:read'), findsOneWidget);
    expect(find.text('계정 권한 확인'), findsNothing);
    expect(api.calls, [_getPaused]);
    final button = find.text('연결된 계정으로 계속');
    await t.tap(button);
    await t.tap(button);
    await t.pumpAndSettle();
    expect(api.calls, [
      _getPaused,
      {'op': 'poppy-resume', 'id': 'paused', 'confirmation': 'one-use'},
      {'op': 'get', 'id': 'next'},
    ]);
    expect(find.text('다음 작업 결과'), findsOneWidget);
    expect(button, findsNothing);
  });

  testWidgets('account mismatch blocks all resume and conversation actions', (
    t,
  ) async {
    final api = _PausedApi({
      'blocked': true,
      'company': _company,
      'confirmation': 'old',
    }, conversation: true);
    await t.pumpWidget(MaterialApp(home: JobDetails(api, 'paused')));
    await t.pumpAndSettle();
    expect(find.textContaining('채팅에서 새로 요청'), findsOneWidget);
    expect(find.text('계정 권한 확인'), findsNothing);
    expect(find.text('연결된 계정으로 계속'), findsNothing);
    expect(find.text('이어서 묻기'), findsNothing);
    expect(api.calls, [_getPaused]);
  });

  testWidgets(
    'rejected confirmation only refreshes details and never retries',
    (t) async {
      final api = _PausedApi({'confirmation': 'old'})..reject = true;
      await t.pumpWidget(MaterialApp(home: JobDetails(api, 'paused')));
      await t.pumpAndSettle();
      api.authorization = {'company': _company};
      await t.tap(find.text('연결된 계정으로 계속'));
      await t.pumpAndSettle();
      expect(api.calls, [
        _getPaused,
        {'op': 'poppy-resume', 'id': 'paused', 'confirmation': 'old'},
        _getPaused,
      ]);
      expect(find.text('계정 권한 확인'), findsOneWidget);
      expect(find.text('연결된 계정으로 계속'), findsNothing);
      expect(find.textContaining('private'), findsNothing);
    },
  );

  for (final mode in ['ask', 'close', 'refresh']) {
    testWidgets(
      'restore the selected Company conversation and $mode from history',
      (t) async {
        final api = _ConversationApi(mode);
        await t.pumpWidget(MaterialApp(home: JobDetails(api, 'first')));
        await t.pumpAndSettle();
        expect(find.text("shop.example"), findsOneWidget);
        Future<void> tap(String text) async {
          final button = find.text(text);
          await t.ensureVisible(button);
          await t.tap(button);
          await t.pumpAndSettle();
        }

        if (mode == 'ask') {
          await tap('이어서 묻기');
          expect(api.sent, isEmpty);
          await tap('배송비');
        } else if (mode == 'close') {
          await tap('대화 종료');
          await tap('취소');
          expect(api.sent, isEmpty);
          await tap('대화 종료');
          await tap('종료');
        } else {
          expect(find.text('대화 종료'), findsNothing);
          await tap('기업 답변 다시 확인');
        }
        expect(api.sent, [
          {
            'op': 'conversation',
            'id': 'first',
            'mode': mode,
            if (mode == 'ask') 'topic': '배송비',
          },
        ]);
        expect(find.text('다음 작업 결과'), findsOneWidget);
        expect(find.text('이어서 묻기'), findsNothing);
        expect(t.takeException(), isNull);
      },
    );
  }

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
      expect(find.textContaining('Astra 6.3 · 추론 xhigh'), findsOneWidget);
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

class _ConversationApi extends Fake implements Api {
  _ConversationApi(this.mode);
  final String mode;
  final sent = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/tasks');
    if (body['op'] == 'conversation') {
      sent.add(body);
      return {'job': 'next'};
    }
    final first = body['id'] == 'first';
    return {
      'id': body['id'],
      'status': 'complete',
      'time': 12345,
      'entries': <Json>[
        {'kind': 'user', 'message': '영업시간'},
        {'kind': 'answer', 'message': first ? '기업 AI · 9시부터 열어요.' : '다음 작업 결과'},
      ],
      if (first)
        'conversation': <String, dynamic>{
          'domain': 'shop.example',
          'topics': mode == 'refresh' ? [] : ['영업시간', '배송비'],
        },
    };
  }
}

const _getPaused = {'op': 'get', 'id': 'paused'};
const _company = <String, dynamic>{
  'id': 'record',
  'domain': 'shop.example',
  'identifier': 'https://login.example',
  'direct': true,
  'oauthEnabled': true,
};

class _PausedApi extends Fake implements Api {
  _PausedApi(this.authorization, {this.conversation = false});
  Json authorization;
  final bool conversation;
  bool reject = false;
  final calls = <Json>[];

  @override
  Future<Json> post(String path, Json body) async {
    calls.add(body);
    expect(path, '/tasks');
    if (body['op'] == 'poppy-resume') {
      await Future<void>.delayed(const Duration(milliseconds: 100));
      if (reject) throw StateError('private');
      return {'job': 'next'};
    }
    final paused = body['id'] == 'paused';
    return {
      'status': 'complete',
      'time': 12345,
      'entries': <Json>[
        {'kind': 'user', 'message': '주문 내역'},
        {'kind': 'answer', 'message': paused ? '로그인이 필요해요.' : '다음 작업 결과'},
      ],
      if (paused)
        'authorization': {
          'domain': 'shop.example',
          'scopes': ['orders:read'],
          ...authorization,
        },
      if (paused && conversation)
        'conversation': <String, dynamic>{
          'domain': 'shop.example',
          'topics': ['배송비'],
        },
    };
  }
}
