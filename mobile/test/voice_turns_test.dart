import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/voice_turns.dart';
import 'package:hamchi/call_history.dart';

void main() {
  late VoiceTurns t;
  Json text(String id, String value) => {
    'type': 'conversation.item.input_audio_transcription.completed',
    'item_id': id,
    'transcript': value,
  };
  void start(String id) {
    t.receive({'type': 'input_audio_buffer.speech_started', 'item_id': id});
    t.receive({'type': 'input_audio_buffer.committed', 'item_id': id});
  }

  void playing() {
    t.receive({
      'type': 'response.created',
      'response': {'id': 'a'},
    });
    t.receive({'type': 'output_audio_buffer.started', 'response_id': 'a'});
  }

  setUp(() => t = VoiceTurns());
  test('Korean filler only, never a real response or command', () {
    for (final word in ['음...', '  으음…', '어, 음', '흠~', 'Hmm…', ' … ']) {
      expect(isHesitation(word), isTrue, reason: word);
    }
    for (final word in [
      '네',
      '아니',
      '그만',
      '응',
      '잠깐',
      '음, 서울로 해 줘',
      '음악',
      '아마',
      '3',
      'OK',
    ]) {
      expect(isHesitation(word), isFalse, reason: word);
    }
  });
  test(
    'a hesitation cannot cancel, clear or restart live audio or pollute history',
    () {
      playing();
      final session = CallSession()
        ..record({
          'type': 'conversation.item.input_audio_transcription.delta',
          'item_id': 'u',
          'delta': '음',
        });
      for (final id in ['u', 'v']) {
        start(id);
        expect(t.receive(text(id, '음…')), [
          {'type': 'conversation.item.delete', 'item_id': id},
        ]);
        expect(t.speaking, isTrue);
        expect(t.receive(text(id, '음…')), isEmpty);
        if (t.ignored.contains(id)) session.discard(id);
      }
      expect(session.turns, isEmpty);
      expect(t.receive(text('new', '잠깐만')), [
        {'type': 'response.cancel', 'response_id': 'a'},
        {'type': 'output_audio_buffer.clear'},
        {'type': 'response.create'},
      ]);
      expect(t.receive(text('new', '잠깐만')), isEmpty);
    },
  );
  test('already generated audio can still be playing', () {
    playing();
    t.receive({
      'type': 'response.done',
      'response': {'id': 'a'},
    });
    expect(
      t.receive(text('u', '음…')).single['type'],
      'conversation.item.delete',
    );
    expect(t.receive(text('v', '아니')).map((e) => e['type']), [
      'output_audio_buffer.clear',
      'response.create',
    ]);
  });
  test(
    'overlapping turns, out of order transcripts and late events create one answer',
    () {
      start('1');
      start('2');
      expect(t.receive(text('2', '줘')), isEmpty);
      expect(t.receive(text('1', '알려')), [
        {'type': 'response.create'},
      ]);
      playing();
      t.receive({'type': 'output_audio_buffer.stopped', 'response_id': 'old'});
      expect(t.speaking, isTrue);
      start('3');
      expect(
        t.receive({
          'type': 'conversation.item.input_audio_transcription.failed',
          'item_id': '3',
        }).single['type'],
        'conversation.item.delete',
      );
      expect(t.listening, isFalse);
    },
  );
}
