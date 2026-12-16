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
  testWidgets('single greeting follows connection chime', (tester) async {
    final cues = CallCues()..start();
    Future<void> greet() async {
      calls.add('hello');
    }

    cues.connected(greet);
    cues.connected(greet);
    await tester.pump();
    expect(calls, ['ring', 'connected']);
    await tester.pump(const Duration(milliseconds: 320));
    cues.stop();
    expect(calls, ['ring', 'connected', 'hello', 'stop']);
  });
  testWidgets('cancel, failure or user speech suppresses the greeting', (
    tester,
  ) async {
    for (final action in ['cancel', 'fail', 'speech']) {
      calls.clear();
      final cues = CallCues()..start();
      if (action == 'fail') cues.stop();
      cues.connected(() async {
        calls.add('hello');
      });
      if (action == 'speech') {
        cues.speechStarted();
      } else {
        cues.stop();
      }
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      cues.stop();
      expect(calls, ['ring', if (action != 'fail') 'connected', 'stop']);
    }
  });
}
