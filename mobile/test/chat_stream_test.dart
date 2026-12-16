import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/agent_memory.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/main.dart' show Chat;
import 'package:hamchi/style.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Api extends Fake implements Api {
  _Api(this.prefs);
  @override
  final SharedPreferences prefs;
  @override
  late final memory = AgentMemory(prefs, 'stream', (_) async => {});
  final reply = Completer<Json>();
  final actions = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    if (path == '/skills') {
      actions.add(body);
      return {
        'items': [
          {'name': 'example', 'repo': 'test/skills'},
        ],
      };
    }
    return {};
  }

  late ValueChanged<String> append;
  @override
  Future<Json> chat(Json body, ValueChanged<String> onDelta) {
    append = onDelta;
    return reply.future;
  }
}

void main() {
  test('decode split UTF-8 and require the final frame', () async {
    final bytes = utf8.encode(
      '{"delta":"햄🐹"}\n{"result":{"text":"햄🐹","contextTokens":12}}\n',
    );
    final parts = <String>[];
    final result = await decodeChatStream(
      Stream.fromIterable(bytes.map((b) => <int>[b])),
      parts.add,
    );
    expect(parts, ['햄🐹']);
    expect(result['contextTokens'], 12);
    await expectLater(
      decodeChatStream(Stream.value(utf8.encode('{"delta":"a"}\n')), parts.add),
      throwsFormatException,
    );
  });
  testWidgets(
    'draft replaces dots and only the final turn reaches chat and memory',
    (t) async {
      SharedPreferences.setMockInitialValues({});
      final api = _Api(await SharedPreferences.getInstance());
      await t.pumpWidget(MaterialApp(home: Chat(api)));
      await t.enterText(find.byType(TextField), '안녕');
      await t.testTextInput.receiveAction(TextInputAction.send);
      await t.pump();
      await t.pump(const Duration(milliseconds: 400));
      expect(find.byType(Dots), findsOneWidget);
      api.append('반가');
      await t.pump();
      expect(find.byType(Dots), findsNothing);
      expect(find.text('반가', findRichText: true), findsOneWidget);
      api.append('워요!');
      await t.pump(const Duration(milliseconds: 70));
      expect(find.text('반가워요!', findRichText: true), findsOneWidget);
      expect(api.prefs.getString('chat'), isNot(contains('반가')));
      api.reply.complete({
        'text': '반가워요!',
        'mode': 'answer',
        'contextTokens': 10,
      });
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      final log = jsonDecode(api.prefs.getString('chat')!) as List;
      expect(log, hasLength(2));
      expect(log.last['content'], '반가워요!');
      expect(api.memory.request([])['messages'].length, 2);
      expect(find.text('반가워요!', findRichText: true), findsOneWidget);
      await t.pumpWidget(const SizedBox());
      api.memory.dispose();
    },
  );
  testWidgets(
    'skill management opens a review from a real chat turn and can be reopened',
    (t) async {
      SharedPreferences.setMockInitialValues({});
      final api = _Api(await SharedPreferences.getInstance());
      await t.pumpWidget(MaterialApp(home: Chat(api)));
      await t.enterText(find.byType(TextField), 'PDF 스킬 찾아줘');
      await t.testTextInput.receiveAction(TextInputAction.send);
      await t.pump();
      api.reply.complete({
        'mode': 'skill',
        'text': '검토해 주세요.',
        'action': {'op': 'search', 'query': 'pdf'},
      });
      await t.pumpAndSettle();
      expect(find.text('test/skills'), findsOneWidget);
      expect(api.actions.single['op'], 'search');
      await t.pageBack();
      await t.pump();
      await t.pump(const Duration(milliseconds: 600));
      await t.pump();
      expect(find.text('스킬 찾기'), findsOneWidget);
      await t.tap(find.text('스킬 찾기'));
      await t.pumpAndSettle();
      expect(api.actions.length, 2);
      expect(api.prefs.getString('chat'), isNot(contains('test/skills')));
      await t.pumpWidget(const SizedBox());
      api.memory.dispose();
    },
  );
}
