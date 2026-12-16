import 'dart:convert';
import 'api.dart';

typedef VoiceExecutor = Future<Json> Function(String name, Json arguments);

/// Live sends calls as nested output items. Its completed response omits them.
class VoiceFunctions {
  final _seen = <String>{};
  final VoiceExecutor execute;
  VoiceFunctions(this.execute);

  final _pending = <String, List<Json>>{};
  List<Json> receive(Json envelope) {
    final id = envelope['delegation_id'];
    final event = envelope['event'];
    if (envelope['type'] != 'response.event' || id is! String || event is! Json) {
      return [];
    }
    switch (event['type']) {
      case 'response.output_item.done':
        final item = event['item'];
        if (item is Json && item['type'] == 'function_call') {
          (_pending[id] ??= []).add(item);
        }
      case 'response.completed':
        final calls = _pending.remove(id);
        if (event['response']?['status'] == 'completed') return calls ?? [];
      case 'response.incomplete':
      case 'response.failed':
      case 'response.cancelled':
        _pending.remove(id);
    }
    return [];
  }

  Future<List<Json>> run(List<Json> calls) async {
    final outputs = <Json>[];
    for (final item in calls) {
      if (item['type'] != 'function_call') continue;
      final id = item['call_id'];
      if (id is! String || id.isEmpty || !_seen.add(id)) continue;
      Json result;
      try {
        result = await execute(
          item['name'],
          jsonDecode(item['arguments']) as Json,
        );
      } catch (_) {
        result = {'error': '도구 실행 결과를 확인하지 못했어요.'};
      }
      outputs.add({
        'type': 'response.item.create',
        'item': {
          'type': 'function_call_output',
          'call_id': id,
          'output': jsonEncode(result),
        },
      });
    }
    if (outputs.isNotEmpty) outputs.add({'type': 'response.create'});
    return outputs;
  }
}
