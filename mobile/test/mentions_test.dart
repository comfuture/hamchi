import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/mentions.dart';

class _Api extends Fake implements Api {
  final calls = <Json>[];
  bool failSave = false;
  @override
  Future<Json> post(String path, Json data) async {
    expect(path, '/connections');
    calls.add(data);
    if (failSave && data['op'] == 'save') throw StateError('offline');
    return {
      'companies': [
        {
          'mention': 'poppy:shop.example:mcp',
          'label': '테스트상점',
          'domain': 'shop.example',
          'channel': 'mcp',
        },
        {
          'mention': 'poppy:shop.example:web',
          'label': '테스트상점',
          'domain': 'shop.example',
          'channel': 'web',
        },
      ],
      'items': [
        {'provider': 'naver', 'kind': 'login', 'label': '네이버 · 아이디'},
      ],
      'skills': [
        {'name': 'travel-summary'},
      ],
      'providers': [
        {
          'id': 'trip',
          'label': 'Trip.com',
          'detail': '트립닷컴',
          'methods': [],
          'mcp': 'https://ext-agent-api.trip.com/mcp',
        },
        {'id': 'naver', 'label': '네이버', 'methods': []},
        {
          'id': 'korail',
          'label': '코레일',
          'web': 'https://www.korail.com/',
          'methods': [
            {
              'id': 'member',
              'format': 'number',
              'label': '회원번호',
              'password': true,
            },
          ],
        },
      ],
    };
  }
}

void main() {
  testWidgets('Trip.com connects inline without a token prompt', (t) async {
    final api = _Api(), text = TextEditingController(), focus = FocusNode();
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              MentionSuggestions(api, text, focus),
              TextField(controller: text, focusNode: focus),
            ],
          ),
        ),
      ),
    );
    await t.enterText(find.byType(TextField), '@트립');
    await t.pump(const Duration(milliseconds: 200));
    await t.pumpAndSettle();
    api.failSave = true;
    await t.tap(find.text('연결'));
    await t.pumpAndSettle();
    expect(text.text, '@트립');
    expect(find.textContaining('서비스에 연결하지 못했어요'), findsOneWidget);
    api.failSave = false;
    await t.tap(find.text('연결'));
    await t.pumpAndSettle();
    expect(api.calls.where((call) => call['op'] == 'save'), hasLength(2));
    expect(api.calls.last, {'op': 'save', 'provider': 'trip', 'kind': 'mcp'});
    expect(text.text, '@Trip.com ');
    expect(find.byType(BottomSheet), findsNothing);
    await t.pumpWidget(const SizedBox());
    text.dispose();
    focus.dispose();
  });
  testWidgets(
    'inline mentions replace only the active token, keep focus and never upload drafts',
    (t) async {
      final api = _Api(), text = TextEditingController(), focus = FocusNode();
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                MentionSuggestions(api, text, focus),
                TextField(controller: text, focusNode: focus),
              ],
            ),
          ),
        ),
      );
      Future<void> type(String s) async {
        await t.enterText(find.byType(TextField), s);
        await t.pump(const Duration(milliseconds: 200));
        await t.pumpAndSettle();
      }

      await type('test@naver');
      expect(api.calls, isEmpty);
      await type('@테스트');
      expect(find.text('기업 조회'), findsOneWidget);
      await t.tap(find.text('poppy:shop.example:mcp'));
      await t.pumpAndSettle();
      expect(text.text, '@poppy:shop.example:mcp ');
      await type('@테스트');
      await t.tap(find.text('기업 웹 조회'));
      await t.pumpAndSettle();
      expect(text.text, '@poppy:shop.example:web ');
      await type('오늘 @');
      expect(find.text('네이버'), findsOneWidget);
      expect(find.text('travel-summary'), findsOneWidget);
      await type('오늘 @tra 조사');
      text.selection = const TextSelection.collapsed(offset: 7);
      await t.pumpAndSettle();
      await t.tap(find.text('travel-summary'));
      await t.pumpAndSettle();
      expect(text.text, '오늘 @travel-summary 조사');
      expect(focus.hasFocus, true);
      await type('네이');
      await t.tap(find.text('네이버'));
      await t.pumpAndSettle();
      expect(text.text, '@네이버 ');
      await type('/tr');
      expect(find.text('네이버'), findsNothing);
      await t.tap(find.text('travel-summary'));
      await t.pumpAndSettle();
      expect(text.text, '/travel-summary ');
      expect(api.calls, [
        {'op': 'suggest'},
      ]);
      await type('@kor');
      await t.tap(find.text('연결'));
      await t.pumpAndSettle();
      expect(find.text('Cloud Vault에 저장'), findsOneWidget);
      expect(text.text, '@kor');
      await t.enterText(find.byType(TextField).last, 'test-only');
      await t.tapAt(const Offset(8, 12));
      await t.pumpAndSettle();
      expect(text.text, '@kor');
      expect(api.calls.every((r) => r['op'] == 'suggest'), isTrue);
      await t.pumpWidget(const SizedBox());
      text.dispose();
      focus.dispose();
    },
  );
}
