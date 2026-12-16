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
    expect(find.text('달은 왜 한쪽 면만 보일까요?'), findsNothing);
    await t.tap(find.text('도쿄에서 보내는 하루'));
    await t.pumpAndSettle();
    expect(draft, contains('아사쿠사'));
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
