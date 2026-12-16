import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/voice_turns.dart';

void main() {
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
    'interleaved Live speech ignores filler, duplicate events and backend text',
    () {
      final t = VoiceTurns();
      void part(String id, String who, int ms, String delta) => t.add({
        'type': 'session.${who}_transcript.delta',
        'start_ms': ms,
        'end_ms': ms + 200,
        'event_id': id,
        'delta': delta,
      });
      part('a', 'output', 200, '안녕');
      part('b', 'input', 400, '음…');
      part('c', 'output', 600, '하세요.');
      part('c', 'output', 600, '하세요.');
      part('d', 'input', 2400, '음');
      part('e', 'input', 2600, '악 틀어 주세요');
      t.add({'type': 'response.output_text.delta', 'delta': 'private'});
      expect(t.messages, [
        {'role': 'assistant', 'content': '안녕하세요.'},
        {'role': 'user', 'content': '음악 틀어 주세요'},
      ]);
    },
  );
}
