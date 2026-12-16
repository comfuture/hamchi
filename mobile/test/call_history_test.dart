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
      s.record({'type': 'session.created'});
      s.record({'type': 'input_audio_buffer.speech_started', 'item_id': 'one'});
      s.record({
        'type': 'response.output_audio_transcript.delta',
        'item_id': 'two',
        'delta': '안',
      });
      s.record({
        'type': 'response.output_audio_transcript.done',
        'item_id': 'two',
        'transcript': '안녕하세요',
      });
      s.record({
        'type': 'conversation.item.input_audio_transcription.completed',
        'item_id': 'one',
        'transcript': '반가워',
      });
      s.record({
        'type': 'response.output_audio_transcript.delta',
        'item_id': 'three',
        'delta': '일부',
      });
      s.finish();
      s.record({
        'type': 'response.output_audio_transcript.delta',
        'item_id': 'three',
        'delta': '늦은 전사',
      });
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
