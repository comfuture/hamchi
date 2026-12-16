import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/task_notifications.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Device implements Api {
  _Device(this.prefs);
  @override
  final SharedPreferences prefs;
  @override
  String get owner => 'one';
  final ids = <String>[];
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/messaging');
    ids.add(body['fid']);
    return {'enabled': true};
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  const channel = MethodChannel('hamchi/notifications');
  testWidgets(
    'FCM prompts at the first job only, updates on rotation, revokes on denial',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final api = _Device(await SharedPreferences.getInstance());
      final opened = <String>[];
      final asks = <bool>[];
      String? current;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
        call,
      ) async {
        if (call.method == 'initial') return 'job';
        asks.add(call.arguments as bool);
        return current;
      });
      final notices = TaskNotifications(api, opened.add);
      addTearDown(notices.dispose);
      await notices.start();
      expect(opened, ['job']);
      expect(asks, isEmpty);
      await notices.sync(newTask: true);
      expect(api.ids, isEmpty);
      current = 'first';
      await notices.sync(newTask: true);
      await notices.sync();
      current = 'next';
      await notices.sync();
      current = '';
      await notices.sync(newTask: true);
      expect(asks, [true, true, false, false, false]);
      expect(api.ids, ['first', 'next', '']);
    },
  );
}
