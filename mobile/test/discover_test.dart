import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/discover.dart';
import 'package:hamchi/style.dart';

void main() {
  testWidgets('travel filter returns a draft for the same chat', (t) async {
    String? draft;
    await t.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () async {
                draft = await Navigator.push<String>(
                  context,
                  MaterialPageRoute(builder: (_) => const Explore()),
                );
              },
              child: const Text('열기'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('열기'));
    await t.pumpAndSettle();
    await t.tap(find.textContaining('🧳'));
    await t.pumpAndSettle();
    expect(find.text(taskIdeas.first.$3), findsOneWidget);
    expect(find.text('달은 왜 한쪽 면만 보일까요?'), findsNothing);
    await t.tap(find.text('도쿄에서 보내는 하루'));
    await t.pumpAndSettle();
    expect(draft, contains('아사쿠사'));
  });
  testWidgets('recommendations mix quick answers and editable task drafts', (
    t,
  ) async {
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    String? draft;
    await t.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () async {
                draft = await Navigator.push<String>(
                  context,
                  MaterialPageRoute(builder: (_) => const Explore()),
                );
              },
              child: const Text('열기'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('열기'));
    await t.pumpAndSettle();
    expect(find.text(ideas.first.$3), findsOneWidget);
    expect(find.text(taskIdeas.first.$3), findsOneWidget);
    await t.tap(find.textContaining('⚡'));
    await t.pumpAndSettle();
    expect(find.text(ideas.first.$3), findsNothing);
    expect(draft, isNull);
    for (final example in taskIdeas) {
      await t.scrollUntilVisible(
        find.text(example.$3),
        160,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text(example.$3), findsOneWidget);
    }
    expect(find.text('백그라운드 작업'), findsWidgets);
    await t.tap(find.text(taskIdeas.last.$3));
    await t.pumpAndSettle();
    expect(draft, '백그라운드 작업으로 ${taskIdeas.last.$5}');
    expect(t.takeException(), isNull);
  });
  testWidgets('Explore keeps its title in the app bar while the list scrolls', (
    t,
  ) async {
    await t.pumpWidget(const MaterialApp(home: Explore()));
    final title = find.descendant(
      of: find.byType(AppBar),
      matching: find.text('둘러보기'),
    );
    expect(title, findsOneWidget);
    final position = t.getTopLeft(title);
    await t.scrollUntilVisible(
      find.text(ideas.last.$3),
      400,
      scrollable: find.byType(Scrollable).first,
    );
    await t.pumpAndSettle();
    expect(find.text(ideas.first.$3), findsNothing);
    expect(title.hitTestable(), findsOneWidget);
    expect(t.getTopLeft(title), position);
    expect(find.text('둘러보기'), findsOneWidget);
  });
  testWidgets('typing animation and floating avatar release their tickers', (
    t,
  ) async {
    await t.pumpWidget(const MaterialApp(home: Row(children: [Ham(), Dots()])));
    await t.pump(const Duration(milliseconds: 320));
    await t.pumpWidget(const SizedBox());
    expect(t.takeException(), isNull);
  });
}
