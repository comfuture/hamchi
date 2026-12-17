import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/connections.dart';

const company = {
  'name': '햄치 상점',
  'domain': 'shop.example',
  'identifier': 'https://auth.example',
  'direct': true,
  'device': false,
  'channels': ['conversation', 'mcp'],
  'hosts': ['agent.example', 'api.example'],
};

class _Api extends Fake implements Api {
  final requests = <Json>[];
  final replies = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    expect(path, '/connections');
    requests.add(body);
    return replies.removeAt(0);
  }
}

Future<void> tap(WidgetTester tester, String title) async {
  final target = find.text(title);
  await tester.ensureVisible(target);
  await tester.pumpAndSettle();
  await tester.tap(target);
  await tester.pumpAndSettle();
}

Future<void> _openEditor(WidgetTester tester, _Api api) async {
  await tester.pumpWidget(MaterialApp(home: Connectors(api, (_) async {})));
  await tester.pumpAndSettle();
  await tap(tester, '직접 추가');
  await tap(tester, 'Poppy');
  expect(find.byType(TextField), findsOneWidget);
  expect(find.text('비밀번호'), findsNothing);
  await tester.enterText(find.byType(TextField), 'www.example');
  await tap(tester, '기업 정보 확인');
}

void main() {
  const empty = {'items': []};
  const preview = {
    'status': 'preview',
    'company': company,
    'confirmation': 'first',
  };
  final saved = {...company, 'id': 'rev1', 'source': 'www.example'};
  final list = {
    'items': [],
    'companies': [saved],
  };

  testWidgets('preview only sends a domain, cancel leaves no saved Company', (
    tester,
  ) async {
    final api = _Api()..replies.addAll([empty, preview]);
    await _openEditor(tester, api);
    expect(find.text('shop.example'), findsOneWidget);
    expect(find.text('직접 로그인'), findsOneWidget);
    expect(find.textContaining('기업 에이전트 대화'), findsOneWidget);
    expect(find.textContaining('기업 정보만 저장'), findsOneWidget);
    await tap(tester, '취소');
    expect(api.requests, [
      {'op': 'list'},
      {'op': 'poppy-preview', 'source': 'www.example'},
    ]);
    expect(find.text('햄치 상점'), findsNothing);
  });

  testWidgets(
    'reconfirm changes on save, reopen from list, recheck and remove',
    (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final api = _Api()
        ..replies.addAll([
          empty,
          {
            ...preview,
            'company': {...company, 'identifier': 'https://old.example'},
          },
          {'status': 'changed', 'confirmation': 'second', 'company': company},
          {'status': 'saved'},
          list,
          {'status': 'current', 'company': company},
          list,
          {'status': 'deleted'},
          empty,
        ]);
      await _openEditor(tester, api);
      await tap(tester, '기업 정보 저장');
      expect(find.textContaining('연결 주소가 바뀌었어요'), findsOneWidget);
      expect(api.requests.last, {
        'op': 'poppy-save',
        'source': 'www.example',
        'confirmation': 'first',
      });
      await tap(tester, '변경된 정보 저장');
      expect(api.requests[3]['confirmation'], 'second');
      expect(find.textContaining('정보만 저장됨'), findsOneWidget);
      await tap(tester, '햄치 상점');
      await tap(tester, '다시 확인');
      expect(api.requests.last, {
        'op': 'poppy-preview',
        'source': 'www.example',
        'id': 'rev1',
      });
      expect(find.text('저장한 정보와 같아요.'), findsOneWidget);
      await tap(tester, '목록으로');
      await tester.tap(find.byTooltip('기업 삭제'));
      await tester.pumpAndSettle();
      await tap(tester, '삭제');
      expect(find.text('햄치 상점'), findsNothing);
      expect(api.requests[7], {'op': 'poppy-delete', 'id': 'rev1'});
    },
  );

  testWidgets(
    'changing the domain discards confirmation and errors explain recovery',
    (tester) async {
      final api = _Api()
        ..replies.addAll([
          empty,
          preview,
          {'status': 'invalid'},
          {'status': 'unsupported'},
          {'status': 'unavailable'},
        ]);
      await _openEditor(tester, api);
      await tester.enterText(find.byType(TextField), 'other.example');
      await tester.pump();
      expect(find.text('기업 정보 저장'), findsNothing);
      for (final text in ['공식 도메인', '지원하는 Poppy 채널', '잠시 후']) {
        await tap(tester, '기업 정보 확인');
        expect(find.textContaining(text), findsOneWidget);
      }
      expect(api.requests.last, {
        'op': 'poppy-preview',
        'source': 'other.example',
      });
    },
  );
}
