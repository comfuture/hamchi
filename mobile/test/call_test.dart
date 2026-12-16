import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/call_screen.dart';

void main() {
  testWidgets(
    'call actions, selected speaker and elapsed time on a small phone',
    (tester) async {
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      bool muted = false, ended = false;
      final routes = <Output>[];
      await tester.pumpWidget(
        MaterialApp(
          home: CallScreen(
            seconds: 87,
            status: '듣고 있어요',
            muted: false,
            output: Output.speaker,
            onMute: () {
              muted = true;
            },
            onRoute: routes.add,
            onEnd: () {
              ended = true;
            },
          ),
        ),
      );
      expect(find.text('01:27'), findsOneWidget);
      await tester.tap(find.text('음소거'));
      await tester.tap(find.text('스피커'));
      await tester.tap(find.text('Bluetooth'));
      await tester.tap(find.byTooltip('통화 종료'));
      expect(muted, isTrue);
      expect(ended, isTrue);
      expect(routes, [Output.phone, Output.bluetooth]);
      expect(tester.takeException(), isNull);
    },
  );
}
