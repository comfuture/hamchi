import 'dart:typed_data' show Endian;
import 'dart:async';
import 'dart:math';
import 'package:flutter/services.dart';

// Local mono PCM, sent to the platform separately from the microphone track.
Uint8List callSound({required bool ringing}) {
  const rate = 16000;
  final count = ringing ? rate * 2 : rate * 3 ~/ 10;
  final data = ByteData(44 + count * 2);
  void word(int offset, int value) =>
      data.setUint16(offset, value, Endian.little);
  void number(int offset, int value) =>
      data.setUint32(offset, value, Endian.little);
  void label(int offset, String text) =>
      data.buffer.asUint8List().setAll(offset, text.codeUnits);
  label(0, 'RIFF');
  number(4, data.lengthInBytes - 8);
  label(8, 'WAVEfmt ');
  number(16, 16);
  word(20, 1);
  word(22, 1);
  number(24, rate);
  number(28, rate * 2);
  word(32, 2);
  word(34, 16);
  label(36, 'data');
  number(40, count * 2);
  for (int i = 0; i < count; i++) {
    final t = i / rate;
    double note(double hz, double start, double duration) {
      final x = t - start;
      if (x < 0 || x >= duration) return 0;
      final fade = min(1.0, min(x / 0.016, (duration - x) / 0.045));
      return sin(2 * pi * hz * x) * fade;
    }

    final sample = ringing
        ? .075 * (note(440, 0, .88) + note(480, 0, .88))
        : .14 * (note(659.25, 0, .13) + note(987.77, .115, .18));
    data.setInt16(44 + i * 2, (sample * 32767).round(), Endian.little);
  }
  return data.buffer.asUint8List();
}

class CallCues {
  static const _audio = MethodChannel('hamchi/tones');
  bool _closed = false, _ready = false, _startedSpeaking = false;
  void speechStarted() => _startedSpeaking = true;

  Future<void> _play(String name) async {
    try {
      await _audio.invokeMethod<void>(
        name,
        name == 'stop' ? null : callSound(ringing: name == 'ring'),
      );
    } on PlatformException {
      // A local cue must never prevent the actual call.
    } on MissingPluginException {
      return;
    }
  }

  void start() {
    if (!_closed && !_ready) unawaited(_play('ring'));
  }

  Future<void> connected(Future<void> Function() greet) async {
    if (_closed || _ready) return;
    _ready = true;
    await _play('connected');
    await Future<void>.delayed(const Duration(milliseconds: 320));
    if (!_closed && !_startedSpeaking) await greet();
  }

  void stop() {
    if (_closed) return;
    _closed = true;
    unawaited(_play('stop'));
  }
}
