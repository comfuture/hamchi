import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/play_enrollment.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late SharedPreferences prefs;
  late int tokens;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    prefs = await SharedPreferences.getInstance();
    tokens = 0;
    messenger.setMockMethodCallHandler(PlayEnrollment.channel, (call) async {
      expect(call.method, 'token');
      expect(call.arguments, 'SMqGCP039nXqys1mU5gKNWhgkq4YT5cJXKT_QvEu3so');
      tokens++;
      return 'test';
    });
  });
  tearDown(
    () => messenger.setMockMethodCallHandler(PlayEnrollment.channel, null),
  );
  test(
    'first launch and concurrent calls register once and remember only the key',
    () async {
      final requests = <String>[];
      PlayEnrollment make() =>
          PlayEnrollment('demo.example', 'public-key', prefs, (request) async {
            requests.add(request['op']);
            if (request['op'] == 'challenge') return {'challenge': 'nonce'};
            expect(request, {
              'op': 'register',
              'token': 'test',
              'challenge': 'nonce',
            });
            return {'registered': true};
          });
      final startup = make();
      await Future.wait([startup.ensure(), startup.ensure(), startup.ensure()]);
      await make().ensure();
      expect(requests, ['challenge', 'register']);
      expect(tokens, 1);
      expect(prefs.get(prefs.getKeys().single), 'public-key');
      final other = PlayEnrollment('demo.example', 'another key', prefs, (
        request,
      ) async {
        requests.add(request['op']);
        return {'registered': true};
      });
      await other.ensure();
      expect(requests.length, 3);
      expect(tokens, 1);
    },
  );
  test(
    'retry offline and rejected enrollments and recover lost confirmation',
    () async {
      int count = 0;
      final gate = PlayEnrollment('demo.example', 'public-key', prefs, (
        _,
      ) async {
        count++;
        if (count == 1) throw Exception('offline');
        if (count == 2) return {'challenge': 'nonce'};
        return {'registered': count >= 4};
      });
      await expectLater(gate.ensure(), throwsException);
      await expectLater(gate.ensure(), throwsA(isA<PlayVerificationFailed>()));
      expect(prefs.getKeys(), isEmpty);
      await gate.ensure();
      expect(count, 4);
      await gate.invalidate();
      await gate.ensure();
      expect(count, 5);
      expect(tokens, 1);
    },
  );
}
