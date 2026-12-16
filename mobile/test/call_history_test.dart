import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/call_history.dart';

void main() {
  testWidgets(
    'Each call stores turns in speaking order, separate from the chat row',
    (tester) async {
      final s = CallSession();
      expect(s.connected, isFalse);
      s.record({'type': 'session.started'});
      void part(String role, int start, String text) => s.record({
        'type': 'session.${role}_transcript.delta',
        'start_ms': start,
        'end_ms': start + 200,
        'delta': text,
      });
      part('output', 600, '안');
      part('output', 800, '녕하세요');
      part('input', 200, '반가워');
      part('output', 3000, '일부');
      s.finish();
      part('output', 3200, '늦은 전사');
      expect(s.turns.map((e) => e['content']), ['반가워', '안녕하세요', '일부']);
      expect(s.summary.containsKey('content'), false);
      expect(s.key, isNot(CallSession().key));
      FlutterSecureStorage.setMockInitialValues({s.key: jsonEncode(s.turns)});
      await tester.pumpWidget(
        MaterialApp(home: Scaffold(body: CallRow(s.summary))),
      );
      expect(find.text('반가워'), findsNothing);
      await tester.tap(find.text('통화 기록'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 450));
      expect(
        tester.getTopLeft(find.text('반가워')).dy,
        lessThan(tester.getTopLeft(find.text('안녕하세요')).dy),
      );
      expect(tester.takeException(), isNull);
    },
  );
}
