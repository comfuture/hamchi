import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/agent_memory.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/connections.dart';
import 'package:hamchi/jobs.dart';
import 'package:hamchi/main.dart' show Chat;
import 'package:shared_preferences/shared_preferences.dart';

// Queue only the I/O boundary. The real Worker dispatches each request and
// runs the workflow before returning to Flutter's simulated clock.
class _Pilot extends Fake implements Api {
  _Pilot(this.prefs);
  @override
  final SharedPreferences prefs;
  @override
  late final memory = AgentMemory(prefs, 'pilot', (_) async => {});
  final pending = <(String, Json, Completer<Json>)>[];
  late Process worker;
  late StreamIterator<String> responses;
  String lastJob = '';

  Future<void> start() async {
    worker = await Process.start('node', ['../worker/pilot/bridge.js']);
    worker.stderr.transform(utf8.decoder).listen(stderr.write);
    responses = StreamIterator(
      worker.stdout.transform(utf8.decoder).transform(const LineSplitter()),
    );
  }

  Future<Json> send(String path, Json body) async {
    worker.stdin.writeln(jsonEncode({'path': path, 'body': body}));
    if (!await responses.moveNext().timeout(const Duration(seconds: 10))) {
      throw StateError('Worker stopped');
    }
    expect(responses.current, isNot(contains('pilot-openapi-secret')));
    return jsonDecode(responses.current);
  }

  @override
  Future<Json> post(String path, Json body) {
    final c = Completer<Json>();
    pending.add((path, body, c));
    return c.future;
  }

  @override
  Future<Json> chat(Json body, ValueChanged<String> onDelta) async {
    final result = await post('/chat', body);
    lastJob = result['job'];
    return result;
  }

  Future<void> sync(WidgetTester t) async {
    var idle = 0;
    for (var i = 0; i < 20; i++) {
      await t.pump(const Duration(milliseconds: 250));
      if (pending.isEmpty) {
        if (++idle == 3) return;
        continue;
      }
      idle = 0;
      final (path, body, reply) = pending.removeAt(0);
      final response = await t.runAsync(() => send(path, body));
      reply.complete(response!);
    }
    fail('Pilot did not settle');
  }
}

void main() {
  testWidgets(
    'add a Company and use MCP, OpenAPI and a conversation via the signed Worker',
    (t) async {
      t.view.physicalSize = const Size(390, 844);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      SharedPreferences.setMockInitialValues({});
      final api = _Pilot(await SharedPreferences.getInstance());
      await t.runAsync(api.start);
      addTearDown(() {
        api.worker.kill();
      });
      Future<void> tap(String label) async {
        final target = find.text(label);
        await t.ensureVisible(target);
        await t.pump();
        await t.tap(target);
        await api.sync(t);
      }

      final field = find.byType(TextField);
      await t.pumpWidget(MaterialApp(home: Connectors(api, (_) async {})));
      await api.sync(t);
      await tap('직접 추가');
      await tap('Poppy');
      await t.enterText(field, 'shop.example');
      await tap('기업 정보 확인');
      expect(find.text('테스트 상점'), findsOneWidget);
      await tap('기업 정보 저장');
      expect(find.textContaining('저장한 Poppy 기업'), findsOneWidget);
      await t.pumpWidget(MaterialApp(home: Chat(api)));
      await api.sync(t);
      Future<void> ask(
        String label,
        String channel,
        String request,
        String result,
      ) async {
        if (channel == 'conversation') {
          await t.tap(find.byTooltip('사진 또는 커넥터 추가'));
          await api.sync(t);
          await tap('커넥터 추가');
        } else {
          await t.enterText(field, '@상점');
          await api.sync(t);
        }
        await tap(label);
        final prefix = t.widget<TextField>(field).controller!.text;
        expect(prefix, '@poppy:shop.example:$channel ');
        await t.enterText(field, '$prefix$request');
        await t.testTextInput.receiveAction(TextInputAction.send);
        await api.sync(t);
        expect(find.byKey(ValueKey('answer-${api.lastJob}')), findsOneWidget);
        final chat = api.prefs.getString('chat')!;
        final row = (jsonDecode(chat) as List).singleWhere(
          (m) => m['job'] == api.lastJob,
        );
        expect(row['answer'], contains(result));
        expect(chat, isNot(contains('pilot-openapi-secret')));
      }

      await ask('기업 조회', 'mcp', '사과 가격', '500원');
      await ask('기업 OpenAPI 조회', 'openapi', '사과 가격', '700원');
      expect(
        find.textContaining('사과 가격 · 700원', findRichText: true),
        findsOneWidget,
      );
      expect(find.textContaining('"token"', findRichText: true), findsNothing);
      await ask('기업 대화', 'conversation', '영업시간', '오전 9시');
      await t.pumpWidget(MaterialApp(home: JobDetails(api, api.lastJob)));
      await api.sync(t);
      await tap('이어서 묻기');
      await t.enterText(field, '배송비');
      await t.pump();
      await tap('햄치에게 맡기기');
      expect(find.textContaining('3000원', findRichText: true), findsOneWidget);
      final report = await t.runAsync(() => api.send('report', {}));
      expect(report, {
        'proofs': 15,
        'descriptions': 1,
        'openapiReads': 1,
        'turns': 2,
        'requests': 2,
        'reads': 5,
        'lookups': 2,
      });
      await t.pumpWidget(const SizedBox());
      api.memory.dispose();
    },
  );
}
