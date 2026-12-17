import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/agent_memory.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/chat_attachments.dart';
import 'package:hamchi/main.dart' show Chat;
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Api extends Fake implements Api {
  _Api(this.prefs);
  @override
  final SharedPreferences prefs;
  @override
  late final memory = AgentMemory(prefs, 'attachments', (_) async => {});
  final requests = <Json>[];
  final catalog = <Json>[];
  bool offline = false;

  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/connections');
    catalog.add(body);
    if (offline) throw Exception();
    return {
      'items': [
        {'mention': 'GitHub:api', 'kind': 'api', 'label': 'GitHub'},
      ],
      'companies': [
        {'mention': 'poppy:shop.example:mcp', 'channel': 'mcp'},
      ],
      'providers': [],
      'skills': [
        {'name': 'my-skill'},
      ],
    };
  }

  @override
  Future<Json> chat(Json body, ValueChanged<String> onDelta) async {
    requests.add(body);
    return {'mode': 'answer', 'text': '답변'};
  }
}

final photo = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
);

Future<void> tap(WidgetTester t, Finder finder) async {
  await t.tap(finder);
  await t.pump();
  await t.pump(const Duration(milliseconds: 450));
  await t.pump(const Duration(milliseconds: 300));
}

void main() {
  final plus = find.byTooltip('사진 또는 커넥터 추가');
  final field = find.byType(TextField);
  late _Api api;
  final sources = <ImageSource>[];
  Uint8List? result;
  Future<void> start(WidgetTester t) async {
    SharedPreferences.setMockInitialValues({});
    api = _Api(await SharedPreferences.getInstance());
    t.view.physicalSize = const Size(390, 844);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    sources.clear();
    result = photo;
    await t.pumpWidget(
      MaterialApp(
        home: Chat(
          api,
          pickPhoto: (source) async {
            sources.add(source);
            return result;
          },
        ),
      ),
    );
  }

  testWidgets(
    'plus only offers attachments and inserts a connected mention without sending the draft',
    (t) async {
      await start(t);
      await t.enterText(field, '이슈 보여 줘');
      await tap(t, plus);
      expect(find.text('사진 찍기'), findsOneWidget);
      expect(find.text('앨범에서 선택'), findsOneWidget);
      expect(find.text('인스턴트 셸'), findsNothing);
      expect(find.text('설정'), findsNothing);
      await tap(t, find.text('커넥터 추가'));
      expect(find.text('my-skill'), findsNothing);
      expect(find.text('poppy:shop.example:mcp'), findsOneWidget);
      await tap(t, find.text('GitHub:api'));
      expect(
        t.widget<TextField>(field).controller!.text,
        '@GitHub:api 이슈 보여 줘',
      );
      expect(api.requests, isEmpty);
      expect(api.catalog, everyElement({'op': 'suggest'}));
      await tap(t, find.byTooltip('보내기'));
      expect(
        api.requests.single['messages'].last['content'],
        '@GitHub:api 이슈 보여 줘',
      );
      await tap(t, find.byTooltip('메뉴'));
      expect(find.text('인스턴트 셸'), findsOneWidget);
      expect(find.text('설정'), findsOneWidget);
      api.memory.dispose();
    },
  );

  testWidgets(
    'catalog errors can be retried and company channel IDs are preserved',
    (t) async {
      await start(t);
      api.offline = true;
      await tap(t, plus);
      await tap(t, find.text('커넥터 추가'));
      api.offline = false;
      await tap(t, find.text('다시 불러오기'));
      await tap(t, find.text('poppy:shop.example:mcp'));
      expect(
        t.widget<TextField>(field).controller!.text,
        '@poppy:shop.example:mcp ',
      );
      expect(api.requests, isEmpty);
    },
  );

  testWidgets(
    'camera, cancelled replacement, removal and gallery preserve the draft',
    (t) async {
      await start(t);
      await t.enterText(field, '어디인가요?');
      await tap(t, plus);
      await tap(t, find.text('사진 찍기'));
      expect(find.byType(PhotoPreview), findsOneWidget);
      result = null;
      await tap(t, plus);
      await tap(t, find.text('앨범에서 선택'));
      await tap(t, find.byTooltip('사진 삭제'));
      expect(find.byType(PhotoPreview), findsNothing);
      expect(t.widget<TextField>(field).controller!.text, '어디인가요?');
      expect(api.requests, isEmpty);
      result = photo;
      await tap(t, plus);
      await tap(t, find.text('앨범에서 선택'));
      expect(sources, [
        ImageSource.camera,
        ImageSource.gallery,
        ImageSource.gallery,
      ]);
      await tap(t, find.byTooltip('보내기'));
      expect(
        api.requests.single['messages'].last['content'],
        contains('어디인가요?'),
      );
      expect(api.requests.single['photo'], base64Encode(photo));
      expect(find.byType(PhotoPreview), findsNothing);
      expect(api.prefs.getString('chat'), isNot(contains(base64Encode(photo))));
      expect(
        jsonEncode(api.memory.request([])),
        isNot(contains(base64Encode(photo))),
      );
      await t.enterText(field, '다음');
      await t.testTextInput.receiveAction(TextInputAction.send);
      await t.pump();
      expect(api.requests.last.containsKey('photo'), isFalse);
      api.memory.dispose();
    },
  );

  testWidgets('a photo alone can be sent but cannot be sent to a connector', (
    t,
  ) async {
    await start(t);
    await tap(t, plus);
    await tap(t, find.text('사진 찍기'));
    expect(find.byTooltip('보내기'), findsOneWidget);
    await t.enterText(field, '@GitHub:api');
    await t.testTextInput.receiveAction(TextInputAction.send);
    await t.pump();
    expect(api.requests, isEmpty);
    expect(find.byType(PhotoPreview), findsOneWidget);
    await t.enterText(field, '');
    await tap(t, find.byTooltip('보내기'));
    expect(api.requests.single['photo'], base64Encode(photo));
    expect(find.byTooltip('음성 대화'), findsOneWidget);
    api.memory.dispose();
  });

  testWidgets('photo encoding drops data outside the image', (t) async {
    final file = XFile.fromData(
      Uint8List.fromList([...photo, ...utf8.encode('metadata')]),
    );
    final encoded = await t.runAsync(() => preparePhoto(file));
    expect(encoded!.take(8), photo.take(8));
    expect(latin1.decode(encoded), isNot(contains('metadata')));
  });
}
