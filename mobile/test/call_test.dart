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

  testWidgets(
    'video controls stay reachable alongside a tool on a small phone',
    (tester) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      var sharing = false, flipped = false, ended = false;
      await tester.pumpWidget(
        MaterialApp(
          home: StatefulBuilder(
            builder: (_, update) => CallScreen(
              seconds: 42,
              status: '듣고 있어요',
              muted: false,
              output: Output.phone,
              overlay: const SizedBox(height: 140),
              preview: sharing ? const Text('preview') : null,
              onCamera: () => update(() => sharing = !sharing),
              onFlip: () => flipped = true,
              onMute: () {},
              onRoute: (_) {},
              onEnd: () => ended = true,
            ),
          ),
        ),
      );
      expect(find.byTooltip('카메라 전환'), findsNothing);
      await tester.tap(find.byIcon(Icons.videocam_rounded));
      await tester.pump();
      expect(find.text('preview'), findsOneWidget);
      await tester.tap(find.byTooltip('카메라 전환'));
      expect(flipped, isTrue);
      await tester.tap(find.text('카메라'));
      await tester.pump();
      expect(find.text('preview'), findsNothing);
      expect(find.text('00:42'), findsOneWidget);
      expect(ended, isFalse);
      await tester.tap(find.byTooltip('통화 종료'));
      expect(ended, isTrue);
    },
  );
}
