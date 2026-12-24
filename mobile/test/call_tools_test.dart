import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/agent_memory.dart';
import 'package:hamchi/browser.dart';
import 'package:hamchi/call_screen.dart';
import 'package:hamchi/call_tools.dart';
import 'package:hamchi/jobs.dart';
import 'package:hamchi/shell.dart';
import 'package:hamchi/voice_functions.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Api implements Api {
  @override
  final AgentMemory memory;
  _Api(this.memory);
  final requests = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    requests.add(body);
    if (path == '/chat') return {'text': '검색 결과'};
    if (body['op'] == 'start') {
      if (body['messages'].single['content'] == '여러 계정') {
        return {'mode': 'answer', 'text': '사용할 연결을 골라 주세요.'};
      }
      return {'job': 'example'};
    }
    return {'items': []};
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  test(
    'nested Live calls run once on completion and resume the right delegation',
    () async {
      final names = <String>[];
      final f = VoiceFunctions((name, args) async {
        names.add(name);
        return {'host': args['query']};
      });
      List<Json> event(String id, Json event) => f.receive({
        'type': 'response.event',
        'delegation_id': id,
        'event': event,
      });
      Json item(String id) => {
        'type': 'response.output_item.done',
        'item': {
          'type': 'function_call',
          'name': 'browse',
          'call_id': id,
          'arguments': '{"query":"https://www.naver.com/"}',
        },
      };
      final done = {
        'type': 'response.completed',
        'response': {'status': 'completed', 'output': []},
      };
      expect(event('a', item('one')), isEmpty);
      expect(event('b', item('two')), isEmpty);
      event('b', {'type': 'response.failed'});
      expect(event('b', done), isEmpty);
      expect(names, isEmpty);
      final calls = event('a', done);
      final outputs = await f.run(calls);
      expect(await f.run(calls), isEmpty);
      expect(names, ['browse']);
      expect(outputs.first['item']['call_id'], 'one');
      expect(outputs.first['item']['output'], contains('naver.com'));
      expect(outputs.map((e) => e['type']), [
        'response.item.create',
        'response.create',
      ]);
    },
  );
  testWidgets(
    'overlay follows task, terminal and browser and preserves call controls',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final api = _Api(
        AgentMemory(
          await SharedPreferences.getInstance(),
          'test',
          (_) async => {},
        ),
      );
      final hub = ShellHub();
      final jobs = JobBoard(api);
      final calls = <String>[];
      final tools = CallTools(api, hub, jobs, (id) {
        calls.add(id);
        jobs.track(id);
      });
      expect(
        (await tools.execute('browse', {
          'query': 'http://localhost',
          'site': 'web',
        }))['error'],
        isNotNull,
      );
      expect(tools.browser, isNull);
      expect(
        (await tools.execute('public_search', {
          'query': 'Flutter',
          'lang': 'ko,ja,en',
        }))['text'],
        '검색 결과',
      );
      expect(api.requests.single['lang'], 'ko,ja,en');
      expect(api.requests.single['query'], 'Flutter');
      await tools.execute('start_task', {'goal': '세 가지 비교'});
      expect(calls, ['example']);
      expect(api.requests[1]['messages'].single['content'], '세 가지 비교');
      expect(
        (await tools.execute('start_task', {'goal': '여러 계정'}))['text'],
        '사용할 연결을 골라 주세요.',
      );
      expect(calls, ['example']);
      final remote = tools.browser = Remote(api)
        ..url = 'https://www.naver.com/'
        ..status = '연결됨';
      tools.tabs.tabs.add(remote);
      final terminal = tools.shell = ShellSession(1, () {})..status = '연결됨';
      hub.sessions.add(terminal);
      var ended = false;
      for (final height in [590.0, 720.0]) {
        tester.view.physicalSize = Size(340, height);
        tester.view.devicePixelRatio = 1;
        tools.show('start_task');
        await tester.pumpWidget(
          MaterialApp(
            home: ListenableBuilder(
              listenable: tools,
              builder: (_, _) => CallScreen(
                seconds: 2,
                status: '연결됨',
                muted: false,
                output: Output.phone,
                onEnd: () {
                  ended = true;
                },
                onMute: () {},
                onRoute: (_) {},
                overlay: tools.active == null ? null : CallToolPanel(tools),
              ),
            ),
          ),
        );
        expect(find.text('세 가지 비교'), findsOneWidget);
        await tester.tap(find.byTooltip('셸'));
        await tester.pump();
        expect(find.text('인스턴트 셸 1'), findsOneWidget);
        await tester.tap(find.byTooltip('브라우저'));
        await tester.pump();
        expect(find.textContaining('www.naver.com'), findsOneWidget);
        await tester.tap(find.textContaining('www.naver.com'));
        await tester.pump();
        await tester.pump(const Duration(seconds: 1));
        expect(
          tester.widget<BrowserView>(find.byType(BrowserView)).remote,
          same(remote),
        );
        Navigator.of(tester.element(find.byType(BrowserView))).pop();
        await tester.pump();
        await tester.pump(const Duration(seconds: 1));
        expect(remote.ended, isFalse);
        await tester.tap(find.byTooltip('미리보기 닫기'));
        await tester.pump();
        expect(find.byType(CallToolPanel), findsNothing);
        expect(find.byIcon(Icons.call_end_rounded), findsOneWidget);
        expect(ended, isFalse);
      }
      await tester.pumpWidget(const SizedBox());
      tools.dispose();
      jobs.dispose();
      hub.dispose();
      api.memory.dispose();
      expect(remote.ended, isTrue);
    },
  );
}
