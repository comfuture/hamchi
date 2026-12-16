import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/agent_memory.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/main.dart' show Chat;
import 'package:shared_preferences/shared_preferences.dart';

class _Tasks extends Fake implements Api {
  _Tasks(this.prefs);
  @override
  final SharedPreferences prefs;
  @override
  late final memory = AgentMemory(prefs, 'test', (_) async => {});
  final requests = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    requests.add(body);
    return {
      'items': [
        for (final id in ['b', 'a', 'unrelated'])
          {
            'id': id,
            'time': 1,
            'count': 1,
            'status': id == 'a' && requests.length == 1
                ? 'running'
                : 'complete',
            'answer': 'result $id',
          },
      ],
    };
  }
}

void main() {
  testWidgets(
    'deliver out-of-order completions once beside the matching job, including after restart',
    (t) async {
      SharedPreferences.setMockInitialValues({
        'chat': jsonEncode([
          {'job': 'a', 'time': 1},
          {'job': 'b', 'time': 2},
          {'role': 'user', 'content': 'later', 'time': 3},
        ]),
      });
      final api = _Tasks(await SharedPreferences.getInstance());
      Future<void> start() async {
        await t.pumpWidget(MaterialApp(home: Chat(api)));
        await t.pump();
        await t.pump(const Duration(milliseconds: 500));
      }

      await start();
      expect(api.requests.single['awaiting'], ['a', 'b']);
      expect(find.byKey(const ValueKey('answer-b')), findsOneWidget);
      expect(find.byKey(const ValueKey('answer-a')), findsNothing);
      await t.pump(const Duration(seconds: 5));
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      expect(api.requests.last['awaiting'], ['a']);
      final rows = jsonDecode(api.prefs.getString('chat')!) as List;
      expect(rows.map((m) => m['answer']), ['result a', 'result b', null]);
      await t.pumpWidget(const SizedBox());
      await start();
      expect(api.requests.last.containsKey('awaiting'), isFalse);
      expect(find.byKey(const ValueKey('answer-a')), findsOneWidget);
      expect(find.byKey(const ValueKey('answer-b')), findsOneWidget);
      expect(find.byKey(const ValueKey('answer-unrelated')), findsNothing);
      await t.pumpWidget(const SizedBox());
    },
  );
}
