import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/schedules.dart';

class _ScheduleApi extends Fake implements Api {
  final requests = <Json>[];
  @override
  Future<Json> post(String path, Json body) async {
    if (body['op'] == 'natural') {
      requests.add(body);
      if (requests.length == 1) throw StateError('network unavailable');
      return {'text': '예약 완료'};
    }
    return {'items': []};
  }
}

void main() {
  testWidgets('keeps a failed draft and retries with the same operation ID', (
    tester,
  ) async {
    final api = _ScheduleApi();
    await tester.pumpWidget(MaterialApp(home: SchedulesPage(api)));
    await tester.pumpAndSettle();
    final field = find.byType(TextField);
    await tester.enterText(field, '10분 뒤에 알려줘');
    await tester.tap(find.byIcon(Icons.send));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(field).controller!.text, '10분 뒤에 알려줘');
    await tester.tap(find.byIcon(Icons.send));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(field).controller!.text, isEmpty);
    expect(api.requests.length, 2);
    expect(api.requests.first['operationId'], api.requests.last['operationId']);
  });
}
