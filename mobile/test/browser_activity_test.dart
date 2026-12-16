import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/browser.dart';
import 'package:hamchi/call_tools.dart';
import 'package:hamchi/jobs.dart';
import 'package:hamchi/shell.dart';
import 'package:hamchi/agent_memory.dart';
import 'package:hamchi/main.dart' show Chat;
import 'package:shared_preferences/shared_preferences.dart';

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
    return connections == 1 ? socket : _Socket();
  }
}

class _ChatApi extends _Api {
  _ChatApi(this._prefs);
  final SharedPreferences _prefs;
  late final _memory = AgentMemory(prefs, 'test', (_) async => {});
  @override
  SharedPreferences get prefs => _prefs;
  @override
  AgentMemory get memory => _memory;
  final requests = <Json>[];
  @override
  Future<Json> chat(Json body, ValueChanged<String> onDelta) =>
      post('/chat', body);
  @override
  Future<Json> post(String path, Json body) async {
    requests.add(body);
    return requests.length == 1
        ? {
            'task': {'site': 'web', 'query': 'https://vault.test/'},
          }
        : {'mode': 'answer', 'text': '두 번째 답변'};
  }
}

void main() {
  testWidgets(
    'private input stays out of chat storage, model requests and memory',
    (t) async {
      SharedPreferences.setMockInitialValues({});
      final api = _ChatApi(await SharedPreferences.getInstance());
      await t.pumpWidget(MaterialApp(home: Chat(api)));
      Future<void> send(String text) async {
        await t.enterText(find.byType(TextField), text);
        await t.testTextInput.receiveAction(TextInputAction.send);
        await t.pump();
        await t.pump(const Duration(milliseconds: 450));
      }

      await send('로그인 페이지를 열어 주세요');
      api.socket.events.add(
        jsonEncode({
          'privatePage': true,
          'url': 'https://vault.test',
          'credential': {
            'id': 'qa',
            'origin': 'https://vault.test',
            'kind': 'login',
            'submit': true,
            'choices': [],
          },
          'frame':
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        }),
      );
      api.socket.events.add(jsonEncode({'request': 1, 'privateResult': true}));
      await t.pump();
      expect(find.byType(TextField), findsNWidgets(2));
      expect(find.text('메시지 보내기'), findsNothing);
      await t.enterText(find.byType(TextField).first, 'qa-account');
      await t.enterText(find.byType(TextField).last, 'qa-password');
      await t.tap(find.text('금고에 저장 후 로그인 요청'));
      await t.pump();
      expect(api.socket.sent.last, contains('qa-password'));
      api.socket.events.add(
        jsonEncode({'credentialResult': 'submitted', 'id': 'qa'}),
      );
      await t.pump();
      await send('다음 질문');
      expect(api.requests, hasLength(2));
      final log = jsonDecode(api.prefs.getString('chat')!);
      final data = jsonEncode([
        api.requests,
        api.memory.request(List<Json>.from(log)),
        for (final k in api.prefs.getKeys()) api.prefs.get(k),
      ]);
      expect(data, isNot(contains('qa-password')));
      expect(data, isNot(contains('qa-account')));
      await t.pumpWidget(const SizedBox());
      api.memory.dispose();
    },
  );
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
  testWidgets('voice, chat and live view reuse a tab until explicitly closed', (
    t,
  ) async {
    final api = _Api(),
        tabs = BrowserTabs(api),
        shells = ShellHub(),
        jobs = JobBoard(api);
    final call = CallTools(api, shells, jobs, (_) {}, tabs: tabs);
    final first = call.execute('browse', {
      'site': 'web',
      'query': 'https://www.naver.com/',
    });
    await t.pump();
    final naver = tabs.active!..url = 'https://www.naver.com';
    api.socket.events.add(jsonEncode({'request': 1, 'observation': '홈'}));
    await t.pump();
    expect((await first)['page'], '홈');
    final next = call.execute('browse', {'site': 'naver', 'query': '뉴스'});
    await t.pump();
    expect(tabs.active, same(naver));
    expect(api.connections, 1);
    api.socket.events.add(jsonEncode({'request': 1, 'observation': 'stale'}));
    api.socket.events.add(jsonEncode({'request': 2, 'observation': '뉴스 검색'}));
    await t.pump();
    expect((await next)['page'], '뉴스 검색');
    call.dispose();
    expect(naver.ended, isFalse);
    expect(tabs.open(), same(naver));
    await t.pumpWidget(MaterialApp(home: BrowserView(api, remote: naver)));
    await t.tap(find.byTooltip('새 탭'));
    await t.pump();
    expect(api.connections, 2);
    final second = tabs.active!;
    expect(second, same(tabs.tabs.last));
    await t.tap(find.text('네이버'));
    await t.pump();
    expect(tabs.active, same(naver));
    expect(t.widget<Screen>(find.byType(Screen)).remote, same(naver));
    await t.tap(find.byTooltip('탭 닫기').last);
    await t.pump();
    expect(second.ended, isTrue);
    expect(naver.ended, isFalse);
    await t.pumpWidget(const SizedBox());
    tabs.dispose();
    shells.dispose();
    jobs.dispose();
    expect(naver.ended, isTrue);
  });

  testWidgets('secure form sends only consented values on its own socket', (
    t,
  ) async {
    final api = _Api(), tabs = BrowserTabs(api);
    final remote = tabs.open();
    await t.pump();
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(child: BrowserHistory(tabs)),
        ),
      ),
    );
    final form = {
      'id': 'first',
      'origin': 'https://vault.test',
      'kind': 'login',
      'submit': true,
      'choices': [],
    };
    void offer(Json? p) => api.socket.events.add(
      jsonEncode({
        'url': 'https://vault.test',
        'frame':
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'privatePage': true,
        'credential': p,
      }),
    );
    offer(form);
    await t.pump();
    expect(find.text('https://vault.test'), findsOneWidget);
    final fields = find.byType(TextField);
    expect(t.widget<TextField>(fields.last).obscureText, isTrue);
    await t.enterText(fields.first, 'demo-account');
    await t.enterText(fields.last, 'secret-A');
    await t.pump();
    expect(api.socket.sent.toString(), isNot(contains('secret-A')));
    await t.tap(find.text('금고에 저장 후 로그인 요청'));
    await t.pump();
    expect(jsonDecode(api.socket.sent.last), {
      'op': 'credential',
      'id': 'first',
      'origin': 'https://vault.test',
      'username': 'demo-account',
      'secret': 'secret-A',
    });
    expect(t.widget<TextField>(fields.last).controller!.text, isEmpty);
    api.socket.events.add(
      jsonEncode({'credentialResult': 'submitted', 'id': 'first'}),
    );
    await t.pump();
    expect(fields, findsNothing);
    expect(find.byType(Image), findsNothing);
    offer({...form, 'kind': 'token', 'id': 'second', 'submit': false});
    await t.pump();
    expect(t.widget<TextField>(fields).obscureText, isTrue);
    await t.enterText(fields, 'secret-B');
    await t.tap(find.text('취소'));
    await t.pump();
    expect(jsonDecode(api.socket.sent.last)['op'], 'dismissCredential');
    expect(api.socket.sent.toString(), isNot(contains('secret-B')));
    offer({
      ...form,
      'id': 'third',
      'choices': [
        {'id': 'ref', 'label': '저장한 로그인'},
      ],
    });
    await t.pump();
    await t.tap(find.text('저장한 로그인'));
    await t.pump();
    expect(fields, findsNothing);
    await t.tap(find.text('저장한 값으로 로그인 요청'));
    expect(jsonDecode(api.socket.sent.last), {
      'op': 'credential',
      'id': 'third',
      'origin': 'https://vault.test',
      'saved': 'ref',
    });
    remote.stop();
    await t.pump();
    expect(find.byType(CredentialCard), findsNothing);
    await t.pumpWidget(const SizedBox());
    tabs.dispose();
  });
}
