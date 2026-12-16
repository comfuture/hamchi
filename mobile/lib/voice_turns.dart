// Only discard standalone hesitations. Keep short answers and commands, and
// never match a filler at the beginning of a real sentence.
final _filler = RegExp(r'^(?:[음으흠어아엄움]|uh|um|hm+|mm)+$');
bool isHesitation(String text) {
  final words = text.toLowerCase().replaceAll(
    RegExp(r'[\s\p{P}~…]+', unicode: true),
    '',
  );
  return words.isEmpty || _filler.hasMatch(words);
}

// Live sends overlapping speech on a shared millisecond timeline. Delayed
// fragments must not move a caller's words after the assistant's reply.
class VoiceTurns {
  final _seen = <String>{};
  final _parts =
      <({int start, int end, String text, bool caller, int index})>[];

  void add(Map<String, dynamic> event) {
    final type = event['type'];
    final caller = type == 'session.input_transcript.delta';
    if (!caller && type != 'session.output_transcript.delta') return;
    final start = event['start_ms'],
        end = event['end_ms'],
        text = event['delta'],
        id = event['event_id'];
    if (start is! int || end is! int || text is! String || text.isEmpty) return;
    if (id is String && !_seen.add(id)) return;
    _parts.add((
      start: start,
      end: end,
      text: text,
      caller: caller,
      index: _parts.length,
    ));
  }

  List<Map<String, dynamic>> get messages {
    final ordered = [..._parts]
      ..sort(
        (a, b) => a.start == b.start
            ? a.index.compareTo(b.index)
            : a.start.compareTo(b.start),
      );
    final turns = <(bool, StringBuffer)>[];
    final lastEnd = <bool, int>{};
    final current = <bool, StringBuffer>{};
    for (final part in ordered) {
      final who = part.caller;
      if (!current.containsKey(who) || part.start - lastEnd[who]! >= 1500) {
        final buffer = StringBuffer();
        turns.add((who, buffer));
        current[who] = buffer;
      }
      current[who]!.write(part.text);
      lastEnd[who] = part.end;
    }
    return [
      for (final (caller, buffer) in turns)
        if (buffer.toString().trim().isNotEmpty &&
            !(caller && isHesitation(buffer.toString())))
          {
            'role': caller ? 'user' : 'assistant',
            'content': buffer.toString().trim(),
          },
    ];
  }
}
