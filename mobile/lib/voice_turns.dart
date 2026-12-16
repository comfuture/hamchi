import 'api.dart' show Json;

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

class VoiceTurns {
  final Set<String> _pending = {};
  final Set<String> _finished = {};
  final Set<String> ignored = {};
  String? _response, _playing;
  bool _requested = false;
  bool _needsReply = false;
  int turn = 0;
  bool _report = false;

  // A late tool result may inform the conversation, but must never interrupt
  // a newer question or the audio that is still playing.
  List<Json> report(int started, List<Json> outputs) {
    if (outputs.isEmpty) return [];
    if (turn == started) _report = true;
    return [...outputs, ..._next()];
  }

  bool get speaking => _playing != null || _response != null || _requested;
  bool get listening => _pending.isNotEmpty;

  Json? greet(String instructions) {
    if (speaking || listening || _needsReply) return null;
    _requested = true;
    return {
      'type': 'response.create',
      'response': {'instructions': instructions},
    };
  }

  List<Json> receive(Json event) {
    final id = event['item_id'];
    final commands = <Json>[];
    switch (event['type']) {
      case 'input_audio_buffer.speech_started':
      case 'input_audio_buffer.committed':
        if (id is String && !_finished.contains(id)) _pending.add(id);
      case 'conversation.item.input_audio_transcription.completed':
      case 'conversation.item.input_audio_transcription.failed':
        if (id is! String || !_finished.add(id)) return [];
        _pending.remove(id);
        final text = event['transcript'] as String? ?? '';
        if (isHesitation(text)) {
          ignored.add(id);
          commands.add({'type': 'conversation.item.delete', 'item_id': id});
        } else {
          turn++;
          _report = false;
          _needsReply = true;
        }
      case 'response.created':
        _requested = false;
        _response = event['response']['id'];
      case 'response.done':
        if (_response == event['response']['id']) _response = null;
      case 'output_audio_buffer.started':
        _playing = event['response_id'];
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        if (event['response_id'] == null || _playing == event['response_id']) {
          _playing = null;
        }
      case 'error':
        _requested = false;
        return [];
    }
    return [...commands, ..._next()];
  }

  List<Json> _next() {
    final commands = <Json>[];
    if (_report && !listening && !speaking) {
      _report = false;
      _requested = true;
      return [
        {
          'type': 'response.create',
          'response': {'tool_choice': 'none'},
        },
      ];
    }
    // Transcriptions can arrive out of order. Respond once after every
    // currently committed utterance has been classified.
    if (!_needsReply || listening || _requested) return commands;
    _needsReply = false;
    if (_response != null) {
      commands.add({'type': 'response.cancel', 'response_id': _response});
    }
    if (_playing != null || _response != null) {
      commands.add({'type': 'output_audio_buffer.clear'});
    }
    _response = null;
    _playing = null;
    _requested = true;
    commands.add({'type': 'response.create'});
    return commands;
  }
}
