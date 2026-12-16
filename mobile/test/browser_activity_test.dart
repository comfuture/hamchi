import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/browser.dart';

class _Socket extends Fake implements WebSocket {
  final events = StreamController<dynamic>();
  final sent = <dynamic>[];
  @override
  StreamSubscription<dynamic> listen(
    void Function(dynamic)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => events.stream.listen(
    onData,
    onDone: onDone,
    onError: onError,
    cancelOnError: cancelOnError,
  );
  @override
  void add(dynamic data) => sent.add(data);
  @override
  Future<void> close([int? closeCode, String? closeReason]) => events.close();
}

class _Api extends Fake implements Api {
  final socket = _Socket();
  int connections = 0;
  @override
  Future<WebSocket> browser() async {
    connections++;
    return socket;
  }
}

void main() {
  testWidgets(
    'a single compact row opens the original live session and keeps it on back',
    (t) async {
      final api = _Api();
      final remote = Remote(api);
      await remote.start({'site': 'wiki', 'query': '토성'});
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SizedBox(width: 280, child: BrowserActivity(remote)),
          ),
        ),
      );
      final row = find.byType(BrowserActivity);
      expect(find.textContaining('위키백과'), findsOneWidget);
      expect(find.byType(Screen), findsNothing);
      final height = t.getSize(row).height;
      expect(height, lessThanOrEqualTo(60));
      api.socket.events.add(jsonEncode({'status': '검색어 입력 중'}));
      await t.pump();
      expect(find.textContaining('검색어 입력 중'), findsOneWidget);
      await t.tap(row);
      await t.pump();
      await t.pump(const Duration(milliseconds: 450));
      expect(
        t.widget<BrowserView>(find.byType(BrowserView)).remote,
        same(remote),
      );
      expect(t.widget<Screen>(find.byType(Screen)).remote, same(remote));
      api.socket.events.add(
        jsonEncode({
          'status': '검색 완료',
          'observation': 'ok',
          'frame':
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'url':
              'https://really-long-host-for-a-small-screen.example.org/path?secret=test',
        }),
      );
      await t.pump();
      await t.pageBack();
      await t.pumpAndSettle();
      expect(remote.ended, isFalse);
      expect(find.byType(Screen), findsNothing);
      final thumbnail = find.descendant(
        of: find.byType(ClipOval),
        matching: find.byType(Image),
      );
      expect(thumbnail, findsOneWidget);
      expect(t.getSize(thumbnail), const Size.square(34));
      expect(find.textContaining('검색 완료'), findsOneWidget);
      expect(find.textContaining('really-long-host'), findsOneWidget);
      expect(find.textContaining('secret=test'), findsNothing);
      expect(t.getSize(row).height, height);
      await t.tap(row);
      await t.pump();
      await t.pump(const Duration(milliseconds: 450));
      expect(api.connections, 1);
      expect(api.socket.sent, hasLength(1));
      await t.pageBack();
      await t.pumpAndSettle();
      remote.stop();
      await t.pump();
      expect(find.textContaining('세션 종료'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
      remote.dispose();
    },
  );
  testWidgets('a failed session never silently starts a new browser', (
    t,
  ) async {
    final api = _Api();
    final remote = Remote(api);
    await remote.start();
    remote.stop();
    await t.pumpWidget(
      MaterialApp(home: Scaffold(body: BrowserActivity(remote))),
    );
    final row = find.byType(BrowserActivity);
    expect(find.textContaining('브라우저 연결 실패'), findsOneWidget);
    await t.tap(row);
    await t.pump();
    expect(find.byType(BrowserView), findsNothing);
    expect(api.connections, 1);
    await t.pumpWidget(const SizedBox());
    remote.dispose();
  });
}
