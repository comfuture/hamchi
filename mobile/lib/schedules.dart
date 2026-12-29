import 'package:flutter/material.dart';
import 'api.dart';

class SchedulesPage extends StatefulWidget {
  const SchedulesPage(this.api, {super.key});
  final Api api;
  @override
  State<SchedulesPage> createState() => _SchedulesPageState();
}

class _SchedulesPageState extends State<SchedulesPage> {
  List<Json> _items = [];
  bool _loading = true;
  bool _submitting = false;
  String? _retryValue;
  String? _operationId;
  String? _error;
  final _request = TextEditingController();
  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final result = await widget.api.post('/schedule', {'op': 'list'});
      if (!mounted) return;
      setState(() {
        _items = (result['items'] as List).cast<Json>();
        _error = null;
        _loading = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _error = '예약 작업을 불러오지 못했어요.';
          _loading = false;
        });
      }
    }
  }

  Future<void> _change(Json item, String op) async {
    try {
      await widget.api.post('/schedule', {
        'op': op,
        'id': item['id'],
        'revision': item['revision'],
        'operationId': 'ui-${DateTime.now().microsecondsSinceEpoch}',
      });
      await _load();
    } catch (_) {
      await _load();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('변경하지 못했어요. 최신 상태를 확인해 주세요.')),
        );
      }
    }
  }

  Future<void> _natural() async {
    final value = _request.text.trim();
    if (value.isEmpty || _submitting) return;
    if (_retryValue != value) {
      _retryValue = value;
      _operationId = 'ui-${DateTime.now().microsecondsSinceEpoch}';
    }
    setState(() => _submitting = true);
    try {
      final result = await widget.api.post('/schedule', {
        'op': 'natural',
        'request': value,
        'operationId': _operationId,
        'zone': 'Asia/Seoul',
      });
      _retryValue = null;
      _operationId = null;
      if (mounted) {
        if (_request.text.trim() == value) _request.clear();
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(result['text'] ?? '예약을 확인해 주세요.')),
        );
      }
      await _load();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text('예약 요청을 처리하지 못했어요.')));
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  String _time(dynamic millis) => millis is int
      ? DateTime.fromMillisecondsSinceEpoch(
          millis,
        ).toLocal().toString().substring(0, 16)
      : '다음 실행 없음';

  @override
  void dispose() {
    _request.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('예약 작업'),
      actions: [IconButton(onPressed: _load, icon: const Icon(Icons.refresh))],
    ),
    body: Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _request,
                  decoration: const InputDecoration(
                    hintText: '매일 오전 8시 알림을 예약해 줘',
                  ),
                  onSubmitted: (_) => _natural(),
                ),
              ),
              IconButton(
                onPressed: _submitting ? null : _natural,
                icon: const Icon(Icons.send),
              ),
            ],
          ),
        ),
        Expanded(
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : _error != null
              ? Center(child: Text(_error!))
              : _items.isEmpty
              ? const Center(child: Text('예약된 작업이 없어요.'))
              : ListView(
                  children: [
                    for (final item in _items)
                      ListTile(
                        title: Text(item['spec']['name']),
                        subtitle: Text(
                          '${item['status']} · ${_time(item['nextAt'])} (기기 시간)\n${item['spec']['zone']} · ${item['last']?['status'] ?? ''}',
                        ),
                        onTap: () {
                          final name = item['spec']['name'];
                          _request.text = '$name 예약을 ';
                        },
                        trailing: PopupMenuButton<String>(
                          onSelected: (op) => _change(item, op),
                          itemBuilder: (_) => [
                            if (item['status'] == 'active')
                              const PopupMenuItem(
                                value: 'pause',
                                child: Text('일시정지'),
                              ),
                            if (item['status'] == 'paused')
                              const PopupMenuItem(
                                value: 'resume',
                                child: Text('재개'),
                              ),
                            const PopupMenuItem(
                              value: 'delete',
                              child: Text('삭제'),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
        ),
      ],
    ),
  );
}
