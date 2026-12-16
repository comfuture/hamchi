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
  test(
    'backfill completed chat goals once without transmitting job data or calls',
    () async {
      final old = now - 370000;
      final rows = <Json>[
        for (final id in ['first', 'again', 'private', 'voice', 'pending']) ...[
          {
            'role': 'user',
            'content': id == 'private'
                ? 'API key hidden'
                : id == 'voice'
                ? 'voice only'
                : '운임을 비교해 주세요',
            'time': old,
          },
          {
            'job': id,
            'time': old + 1,
            if (id != 'pending') 'answer': 'untrusted raw content',
            if (id == 'voice') 'fromCall': true,
          },
        ],
      ];
      memory.schedule(rows);
      await Future<void>.delayed(Duration.zero);
      expect(requests.single['exchanges'], [
        {'user': '운임을 비교해 주세요', 'answer': '', 'task': true},
      ]);
      expect(memory.summary, isNotEmpty);
      expect(memory.request(rows)['messages'], isEmpty);
      memory.dispose();
      memory = AgentMemory(prefs, 'first', extract);
      memory.schedule(rows);
      await Future<void>.delayed(Duration.zero);
      expect(requests, hasLength(1));
      await memory.setSummary('편집됨');
      memory.schedule([
        ...rows,
        {'role': 'user', 'content': '이전 질문'},
        {'job': 'old', 'time': old, 'answer': 'old'},
      ]);
      await Future<void>.delayed(Duration.zero);
      expect(requests, hasLength(1));
    },
  );
  test(
    'summarize archived speech once per owner, including secure-storage retries',
    () async {
      const key = 'call.memory-demo';
      final stamp = now - 600000;
      final archive = CallArchive(prefs, 'first');
      await prefs.setString(
        archive.key,
        jsonEncode([
          {'call': key, 'time': stamp, 'seconds': 30, 'count': 6},
        ]),
      );
      FlutterSecureStorage.setMockInitialValues({
        key: jsonEncode([
          {'role': 'assistant', 'content': '안녕하세요!'},
          {'role': 'user', 'content': '다음 여행은 부산으로 정했어요.'},
          {'role': 'assistant', 'content': '기차를 알아볼까요?'},
          {'role': 'user', 'content': '인증번호 123456'},
          {'role': 'assistant', 'content': '민감한 내용'},
          {'role': 'user', 'content': '바닷가에 묵고 싶어요.'},
        ]),
      });
      final other = AgentMemory(prefs, 'other', extract);
      other.schedule([]);
      await Future<void>.delayed(Duration.zero);
      expect(requests, isEmpty);
      other.dispose();
      memory.dispose();
      memory = AgentMemory(
        prefs,
        'first',
        (_) async => throw Exception('offline'),
      );
      await memory.beforeTurn();
      expect(memory.retryPending, isTrue);
      memory.dispose();
      memory = AgentMemory(prefs, 'first', extract);
      await memory.beforeTurn();
      final data = requests.single['exchanges'] as List;
      expect(data, [
        {'user': '다음 여행은 부산으로 정했어요.', 'answer': '기차를 알아볼까요?', 'voice': true},
        {'user': '바닷가에 묵고 싶어요.', 'answer': '', 'voice': true},
      ]);
      expect(memory.request([])['messages'], isEmpty);
      expect(prefs.getString(memory.key), isNot(contains('다음 여행은')));
      expect(prefs.getString('${memory.key}.window'), isNot(contains('바닷가')));
      memory.dispose();
      memory = AgentMemory(prefs, 'first', extract);
      await memory.beforeTurn();
      expect(requests, hasLength(1));
      expect(memory.recall('여행'), contains('짧은 답'));
    },
  );
  test('compact, recall and isolate preferences per app', () async {
    final messages = <Json>[
      {'call': 'private'},
      {'role': 'user', 'content': 'old voice'},
      ...log(7),
    ];
    messages.last['tokens'] = 258000;
    memory.schedule(messages);
    await Future<void>.delayed(Duration.zero);
    expect(requests, isNotEmpty);
    expect(jsonEncode(requests), isNot(contains('old voice')));
    expect(memory.request(messages)['messages'].length, 0);
    expect(memory.recall('어디'), contains('설악산'));
    final later = DateTime.now().add(const Duration(days: 10));
    expect(memory.recall('안녕', now: later), isNot(contains('설악산')));
    expect(memory.recall('캠핑', now: later), contains('설악산'));
    await memory.setVoice('meridian');
    await memory.setInstructions('짧게');
    final same = AgentMemory(prefs, 'first', extract);
    expect(same.summary, memory.summary);
    expect(same.request(messages)['instructions'], '짧게');
    expect(same.voice, 'meridian');
    expect(AgentMemory(prefs, 'second', extract).summary, isEmpty);
    await same.setSummary('수정했어요');
    expect(same.recall('캠핑'), '요약 · 수정했어요');
  });
  test(
    'preserve a long window across restarts until 258K, without summing usage',
    () async {
      final messages = log(53);
      messages.first['content'] = '가' * 8100;
      for (final m in messages) {
        if (m['role'] == 'assistant') m['tokens'] = 257999;
      }
      memory.schedule(messages);
      await Future<void>.delayed(Duration.zero);
      expect(requests, isEmpty);
      memory.dispose();
      memory = AgentMemory(prefs, 'first', extract);
      final latest = log(54).sublist(28);
      latest.last['tokens'] = 258000;
      expect(memory.request(latest)['messages'].length, 108);
      expect(memory.request(latest)['messages'].first['content'], '가' * 8100);
      memory.schedule(latest);
      await Future<void>.delayed(Duration.zero);
      expect(requests.single['exchanges'].length, 54);
      expect(memory.request(latest)['messages'], isEmpty);
      expect(memory.request(latest)['memory'], contains('설악산'));
    },
  );
  test(
    'failed idle summary retains input and is retried after restart',
    () async {
      final messages = log(1);
      messages.last['time'] = now - 360000;
      memory.dispose();
      memory = AgentMemory(prefs, 'first', (_) async => throw Exception());
      memory.schedule(messages);
      await Future<void>.delayed(Duration.zero);
      expect(memory.retryPending, isTrue);
      expect(memory.request(messages)['messages'].length, 2);
      memory.dispose();
      memory = AgentMemory(prefs, 'first', extract);
      await memory.beforeTurn();
      expect(requests.length, 1);
      expect(memory.request(messages)['messages'], isEmpty);
    },
  );
  testWidgets('idle flush and sensitive data exclusion', (tester) async {
    final messages = log(2);
    messages.first['content'] = '비밀번호: hidden';
    messages.last['external'] = true;
    memory.schedule(messages);
    expect(requests, isEmpty);
    await tester.pump(const Duration(minutes: 4));
    expect(requests, isEmpty);
    await tester.pump(const Duration(minutes: 1, seconds: 1));
    expect(memory.request(messages)['messages'], isEmpty);
    expect(jsonEncode(requests), isNot(contains('hidden')));
    expect(requests.last['exchanges'].single['answer'], '');
  });
  testWidgets(
    'edit summary, change voice, open archived call after chat expires',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      final archive = CallArchive(prefs, 'first');
      final session = CallSession()
        ..record({'type': 'session.started'})
        ..record({
          'type': 'session.output_transcript.delta',
          'start_ms': 0,
          'end_ms': 200,
          'delta': '안녕하세요!',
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
      await tap('Gleam');
      expect(memory.voice, 'gleam');
      await tester.pageBack();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      await tap('통화기록');
      await tap('00:00  ·  대화 1개');
      expect(find.text('안녕하세요!'), findsOneWidget);
    },
  );
}
