import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/call_cues.dart';

void main() {
  const channel = MethodChannel('hamchi/tones');
  final calls = <String>[];
  setUp(() {
    calls.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          calls.add(call.method);
          if (call.method != 'stop') {
            expect(
              (call.arguments as Uint8List).length,
              call.method == 'ring' ? 64044 : 9644,
            );
          }
          return null;
        });
  });
  testWidgets('play one connection cue and suppress it after close', (
    tester,
  ) async {
    final cues = CallCues()..start();
    await cues.connected();
    await cues.connected();
    cues.stop();
    await tester.pump();
    expect(calls, ['ring', 'connected', 'stop']);
    calls.clear();
    final failed = CallCues()
      ..start()
      ..stop();
    await failed.connected();
    await tester.pump();
    expect(calls, ['ring', 'stop']);
  });
}
