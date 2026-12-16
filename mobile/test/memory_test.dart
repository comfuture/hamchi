import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hamchi/agent_memory.dart';
import 'package:hamchi/settings.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/call_history.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  late SharedPreferences prefs;
  late AgentMemory memory;
  final requests = <Json>[];
  final now = DateTime.now().millisecondsSinceEpoch;
  List<Json> log(int count) => [
    for (int i = 0; i < count; i++) ...[
      {'turn': now + i, 'role': 'user', 'content': '질문 $i'},
      {'turn': now + i, 'role': 'assistant', 'content': '답 $i'},
    ],
  ];
  Future<Json> extract(Json input) async {
    requests.add(input);
    return {
      'summary': '짧은 답을 선호해요',
      'threads': [
        {'topic': '캠핑', 'decision': '설악산', 'open': '예약'},
      ],
    };
  }

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    requests.clear();
    memory = AgentMemory(prefs, 'first', extract);
  });
  tearDown(() => memory.dispose());
  test('compact, recall and isolate preferences per app', () async {
    final messages = <Json>[
      {'call': 'private'},
      {'role': 'user', 'content': 'old voice'},
      ...log(7),
    ];
    memory.schedule(messages);
    await Future<void>.delayed(Duration.zero);
    expect(requests, isNotEmpty);
    expect(jsonEncode(requests), isNot(contains('old voice')));
    expect(memory.request(messages)['messages'].length, lessThan(14));
    expect(memory.recall('어디'), contains('설악산'));
    final later = DateTime.now().add(const Duration(days: 10));
    expect(memory.recall('안녕', now: later), isNot(contains('설악산')));
    expect(memory.recall('캠핑', now: later), contains('설악산'));
    await memory.setVoice('cedar');
    await memory.setInstructions('짧게');
    final same = AgentMemory(prefs, 'first', extract);
    expect(same.summary, memory.summary);
    expect(same.request(messages)['instructions'], '짧게');
    expect(same.voice, 'cedar');
    expect(AgentMemory(prefs, 'second', extract).summary, isEmpty);
    await same.setSummary('수정했어요');
    expect(same.recall('캠핑'), '요약 · 수정했어요');
  });
  testWidgets('idle flush and sensitive data exclusion', (tester) async {
    final messages = log(2);
    messages.first['content'] = '비밀번호: hidden';
    messages.last['external'] = true;
    memory.schedule(messages);
    expect(requests, isEmpty);
    await tester.pump(const Duration(minutes: 6));
    // Simulated timer and DateTime do not advance together.
    memory.dispose();
    memory = AgentMemory(prefs, 'next', extract);
    for (final m in messages) {
      m['turn'] -= 3600000;
    }
    memory.schedule(messages);
    await tester.pump();
    expect(jsonEncode(requests), isNot(contains('hidden')));
    expect(requests.last['exchanges'].single['answer'], '');
  });
  testWidgets(
    'edit summary, change voice, open archived call after chat expires',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      final archive = CallArchive(prefs, 'first');
      final session = CallSession()
        ..record({'type': 'session.created'})
        ..record({
          'type': 'response.output_audio_transcript.done',
          'item_id': 'r',
          'transcript': '안녕하세요!',
        })
        ..finish();
      await archive.save(session);
      expect(CallArchive(prefs, 'second').entries, isEmpty);
      await tester.pumpWidget(MaterialApp(home: SettingsPage(memory, archive)));
      Future<void> tap(String name) async {
        await tester.tap(find.text(name));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 500));
        await tester.pump();
      }

      await tap('메모리 요약');
      await tester.enterText(find.byType(TextField), '바꾼 요약');
      await tap('저장');
      expect(memory.summary, '바꾼 요약');
      await tap('통화 음성');
      await tap('Marin');
      expect(memory.voice, 'marin');
      await tester.pageBack();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      await tap('통화기록');
      await tap('00:00  ·  대화 1개');
      expect(find.text('안녕하세요!'), findsOneWidget);
    },
  );
}
