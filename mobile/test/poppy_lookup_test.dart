import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/agent_memory.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/main.dart' show Chat;
import 'package:shared_preferences/shared_preferences.dart';

const _mention = 'poppy:shop.example:mcp';

class _Lookup extends Fake implements Api {
  _Lookup(this.prefs);
  @override
  final SharedPreferences prefs;
  @override
  late final memory = AgentMemory(prefs, 'lookup', (_) async => {});
  final sent = <String>[];

  @override
  Future<Json> chat(Json body, ValueChanged<String> onDelta) async {
    sent.add(body['messages'].last['content']);
    return {'job': '${sent.length}', 'mode': 'job'};
  }

  @override
  Future<Json> post(String path, Json body) async {
    if (path == '/connections' && body['op'] == 'suggest') {
      return {
        'items': [],
        'providers': [],
        'skills': [],
        'companies': [
          {
            'mention': _mention,
            'label': '상점',
            'domain': 'shop.example',
            'channel': 'mcp',
          },
        ],
      };
    }
    return {
      'items': [
        for (var i = 1; i <= sent.length; i++)
          {
            'id': '$i',
            'time': 1,
            'count': 1,
            'status': 'complete',
            'answer': i == 1
                ? '사과 500원 [보호됨]'
                : '사전에 확인한 공개 조회만 지원해요. 변경 요청은 실행하지 않았어요.',
          },
      ],
    };
  }
}

void main() {
  testWidgets(
    'select a Poppy lookup and show each result or refusal only once',
    (t) async {
      SharedPreferences.setMockInitialValues({});
      final api = _Lookup(await SharedPreferences.getInstance());
      await t.pumpWidget(MaterialApp(home: Chat(api)));
      final field = find.byType(TextField);
      for (final request in ['사과 가격 조회', '주문 삭제']) {
        await t.enterText(field, '@상점');
        await t.pump();
        await t.pump(const Duration(milliseconds: 400));
        await t.tap(find.text('기업 조회'));
        await t.pump();
        final selected = t.widget<TextField>(field).controller!.text;
        expect(selected, '@$_mention ');
        await t.enterText(field, '$selected$request');
        await t.testTextInput.receiveAction(TextInputAction.send);
        await t.pump();
        await t.pump(const Duration(milliseconds: 500));
        expect(api.sent.last, '$selected$request');
      }
      for (final i in [1, 2]) {
        expect(find.byKey(ValueKey('answer-$i')), findsOneWidget);
      }
      final rows = jsonDecode(api.prefs.getString('chat')!) as List;
      final answers = rows
          .where((m) => m['job'] != null)
          .map((m) => m['answer']);
      expect(answers, ['사과 500원 [보호됨]', contains('변경 요청은 실행하지 않았어요')]);
      await t.pumpWidget(const SizedBox());
      api.memory.dispose();
    },
  );
}
