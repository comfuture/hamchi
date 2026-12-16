import 'dart:async';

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
      expect(asks, [false]);
      await notices.sync(newTask: true);
      expect(api.ids, isEmpty);
      current = 'first';
      await notices.sync(newTask: true);
      await notices.sync();
      current = 'next';
      await notices.sync();
      current = '';
      await notices.sync(newTask: true);
      expect(asks, [false, true, true, false, false, false]);
      expect(api.ids, ['first', 'next', '']);
    },
  );

  testWidgets('Android settings opt-in syncs on resume without a prompt', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final api = _Device(await SharedPreferences.getInstance());
    final notices = TaskNotifications(api, (_) {});
    addTearDown(notices.dispose);
    var value = '';
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
      call,
    ) async {
      if (call.method == 'initial') return null;
      expect(call.arguments, false);
      return value;
    });
    await notices.start();
    expect(api.ids, isEmpty);
    value = 'enabled';
    await notices.sync();
    await notices.sync(newTask: true);
    value = '';
    await notices.sync();
    expect(api.ids, ['enabled', '']);
  });

  testWidgets('first job during launch still requests permission once', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final api = _Device(await SharedPreferences.getInstance());
    final notices = TaskNotifications(api, (_) {});
    addTearDown(notices.dispose);
    final initialCheck = Completer<String>();
    final asks = <bool>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
      call,
    ) async {
      if (call.method == 'initial') return null;
      asks.add(call.arguments as bool);
      return asks.last ? 'enabled' : await initialCheck.future;
    });
    final starting = notices.start();
    await tester.pump();
    expect(asks, [false]);
    await notices.sync(newTask: true);
    await notices.sync(newTask: true);
    initialCheck.complete('');
    await starting;
    expect(asks, [false, true]);
    expect(api.ids, ['enabled']);
  });
}
