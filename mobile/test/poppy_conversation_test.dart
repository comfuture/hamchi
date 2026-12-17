import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/jobs.dart';

const _parent = <String, dynamic>{
  'domain': 'shop.example',
  'topics': ['영업시간', '배송비'],
  'actions': ['speak', 'ask', 'direct', 'handoff', 'refresh', 'close'],
  'direct': false,
  'responder': 'agent',
  'handoff': 'none',
  'messages': <Json>[
    {'author': 'agent', 'text': '배송비에 관한 일반적인 정보를 알려 주세요.'},
    {'author': 'company', 'text': '기본 배송비는 3,000원이에요.'},
  ],
};

final _invitation = <String, dynamic>{
  ..._parent,
  'actions': ['accept', 'decline', 'refresh'],
  'invitation': '도서 지역 배송비를 안내하려면 직접 확인이 필요해요.',
};

final _direct = <String, dynamic>{
  ..._parent,
  'direct': true,
  'actions': ['speak', 'cancel-handoff', 'refresh', 'close'],
  'handoff': 'pending',
  'messages': <Json>[
    {'author': 'company', 'text': '어느 지역으로 보내시나요?'},
    {'author': 'user', 'text': '제주도로 보내려고 해요.'},
  ],
};

final _connected = <String, dynamic>{
  ..._direct,
  'responder': 'human',
  'handoff': 'accepted',
  'actions': ['speak', 'refresh', 'close'],
  'messages': <Json>[
    {'author': 'company', 'text': '어느 지역으로 보내시나요?'},
    {'author': 'user', 'text': '제주도로 보내려고 해요.'},
    {'author': 'human', 'text': '제주도는 추가 배송비가 2,000원이에요.'},
  ],
};

class _Exchange extends Fake implements Api {
  _Exchange(this.pages);
  final List<Json> pages;
  final sent = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/tasks');
    if (body['op'] == 'conversation') {
      sent.add(body);
      return {'job': sent.length.toString()};
    }
    expect(body['op'], 'get');
    return {
      'status': 'complete',
      'time': 12345,
      'entries': <Json>[
        {'kind': 'user', 'message': 'private parent request'},
        {'kind': 'answer', 'message': 'private parent summary'},
      ],
      'conversation': pages[int.parse(body['id'])],
    };
  }
}

Future<void> _open(WidgetTester t, _Exchange api) async {
  t.view.physicalSize = const Size(390, 844);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
  await t.pumpWidget(
    MaterialApp(home: JobDetails(api, api.sent.length.toString())),
  );
  await t.pumpAndSettle();
}

Future<void> _tap(WidgetTester t, String text) async {
  final finder = find.text(text);
  await t.ensureVisible(finder);
  await t.pump();
  await t.tap(finder);
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'freeform questions delegate to Hamchi and never impersonate the user',
    (t) async {
      final api = _Exchange([
        {..._parent, 'freeform': true, 'topics': []},
        {..._parent, 'actions': []},
      ]);
      await _open(t, api);
      await _tap(t, '이어서 묻기');
      expect(find.text('그대로 보내기'), findsNothing);
      await t.enterText(find.byType(TextField), '  반려동물과 함께 들어갈 수 있나요? ');
      await t.pumpAndSettle();
      await _tap(t, '햄치에게 맡기기');
      expect(api.sent, [
        {
          'op': 'conversation',
          'id': '0',
          'mode': 'ask',
          'topic': '반려동물과 함께 들어갈 수 있나요?',
        },
      ]);
    },
  );

  for (final accept in [true, false]) {
    testWidgets(
      'invitation requires explicit ${accept ? 'acceptance' : 'decline'}',
      (t) async {
        final api = _Exchange([_invitation, accept ? _direct : _parent]);
        await _open(t, api);
        expect(find.text('햄치'), findsOneWidget);
        expect(find.text('기업 AI'), findsOneWidget);
        expect(find.text('현재 응답 · 기업 AI'), findsOneWidget);
        expect(find.text(_invitation['invitation']), findsOneWidget);
        expect(find.textContaining('햄치도 이 대화를'), findsOneWidget);
        expect(find.textContaining('주문이나 결제'), findsOneWidget);
        expect(find.text('상담원 연결 요청'), findsNothing);
        expect(find.byType(TextField), findsNothing);
        expect(api.sent, isEmpty);
        await _tap(t, accept ? '초대 수락' : '초대 거절');
        expect(api.sent, [
          {
            'id': '0',
            'op': 'conversation',
            'mode': accept ? 'accept' : 'decline',
          },
        ]);
        expect(find.text(accept ? '직접 대화' : '기업과의 대화'), findsOneWidget);
        expect(find.text(_invitation['invitation']), findsNothing);
      },
    );
  }

  testWidgets(
    'handoff, cancellation and refresh reflect the Company rather than the request',
    (t) async {
      final waiting = {
        ..._parent,
        'handoff': 'pending',
        'actions': ['cancel-handoff', 'refresh', 'speak'],
      };
      final api = _Exchange([
        _parent,
        waiting,
        waiting,
        {..._parent, 'handoff': 'unavailable'},
      ]);
      await _open(t, api);
      await _tap(t, '상담원 연결 요청');
      expect(find.text('상담원 연결 대기 중'), findsOneWidget);
      expect(find.text('내 말 보내기'), findsOneWidget);
      await _tap(t, '상담원 요청 취소');
      expect(find.text('상담원 연결 대기 중'), findsOneWidget);
      expect(find.text('현재 응답 · 기업 AI'), findsOneWidget);
      await _tap(t, '기업 답변 다시 확인');
      expect(find.textContaining('상담원 연결이 어려워요'), findsOneWidget);
      expect(api.sent.map((b) => b['mode']), [
        'handoff',
        'cancel-handoff',
        'refresh',
      ]);
      expect(find.text('초대 수락'), findsNothing);
    },
  );

  testWidgets(
    'direct transcript and current responder survive reopening, close only the child',
    (t) async {
      final api = _Exchange([
        _direct,
        _connected,
        {
          ..._connected,
          'ended': true,
          'actions': ['refresh'],
        },
        _parent,
      ]);
      await _open(t, api);
      await _tap(t, '상담원 요청 취소');
      await t.pumpWidget(const SizedBox());
      await _open(t, api);
      expect(api.sent.single['mode'], 'cancel-handoff');
      expect(find.text('상담원 연결됨'), findsOneWidget);
      expect(find.text('현재 응답 · 기업 상담원'), findsOneWidget);
      for (final name in ['나', '기업 AI', '기업 상담원']) {
        expect(find.text(name), findsOneWidget);
      }
      expect(find.text('햄치'), findsNothing);
      expect(find.textContaining('private parent'), findsNothing);
      expect(find.text('직접 대화 시작'), findsNothing);
      expect(find.text('이어서 묻기'), findsNothing);
      await _tap(t, '직접 대화 종료');
      await _tap(t, '취소');
      expect(api.sent, hasLength(1));
      await _tap(t, '직접 대화 종료');
      await _tap(t, '종료');
      expect(find.textContaining('추가 배송비'), findsOneWidget);
      expect(find.text('내 말 보내기'), findsNothing);
      expect(find.text('직접 대화 종료'), findsNothing);
      await _tap(t, '기존 대화로 돌아가기');
      expect(find.text('기업과의 대화'), findsOneWidget);
      expect(find.textContaining('추가 배송비'), findsNothing);
      expect(api.sent.map((b) => b['mode']), [
        'cancel-handoff',
        'close',
        'refresh',
      ]);
    },
  );

  for (final (start, mode) in [
    (_parent, 'direct'),
    (_parent, 'speak'),
    (_direct, 'speak'),
  ]) {
    testWidgets(
      'send verbatim words using $mode through the ${start['direct'] ? 'direct' : 'original'} exchange only',
      (t) async {
        final api = _Exchange([start, mode == 'direct' ? _direct : start]);
        await _open(t, api);
        final startLabel = mode == 'direct' ? '직접 대화 시작' : '내 말 보내기';
        final sendLabel = mode == 'direct' ? '보내고 직접 대화 시작' : '그대로 보내기';
        await _tap(t, startLabel);
        final field = find.byType(TextField);
        await t.enterText(field, '작성 중');
        await t.tapAt(const Offset(8, 32));
        await t.pumpAndSettle();
        expect(api.sent, isEmpty);
        await _tap(t, startLabel);
        expect(find.text('작성 중'), findsNothing);
        for (final invalid in ['  \n  ', '가' * 2001]) {
          await t.enterText(field, invalid);
          await t.pump();
          expect(
            t
                .widget<FilledButton>(
                  find.widgetWithText(FilledButton, sendLabel),
                )
                .onPressed,
            isNull,
          );
        }
        const words = '  제주도예요.\n  -- "2개"도 같나요?  ';
        t.view.viewInsets = const FakeViewPadding(bottom: 320);
        addTearDown(t.view.resetViewInsets);
        await t.enterText(field, words);
        await t.pumpAndSettle();
        expect(api.sent, isEmpty);
        await _tap(t, sendLabel);
        expect(api.sent, [
          {'op': 'conversation', 'id': '0', 'mode': mode, 'text': words},
        ]);
        expect(field, findsNothing);
      },
    );
  }

  testWidgets(
    'suggested questions use the agent path, empty actions never imply permission',
    (t) async {
      final api = _Exchange([
        _parent,
        {..._parent, 'actions': []},
      ]);
      await _open(t, api);
      await _tap(t, '이어서 묻기');
      expect(find.textContaining('햄치가 대신'), findsOneWidget);
      await _tap(t, '배송비');
      expect(api.sent, [
        {'op': 'conversation', 'id': '0', 'mode': 'ask', 'topic': '배송비'},
      ]);
      expect(find.text('이어서 묻기'), findsNothing);
      expect(find.text('직접 대화 시작'), findsNothing);
      expect(find.text('내 말 보내기'), findsNothing);
      expect(find.text('대화 종료'), findsNothing);
    },
  );
}
