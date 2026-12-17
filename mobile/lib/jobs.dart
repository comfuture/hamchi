import 'dart:async';
import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'package:flutter/material.dart';
import 'api.dart';
import 'style.dart';

const toolLabels = {
  'login': '사이트 로그인',
  'api': 'API',
  'mcp': 'MCP',
  'poppy': '기업 연결',
  'browser': '브라우저',
  'shell': '셸',
  'search': '검색',
};
String jobStatus(Json data) => switch (data['status']) {
  'complete' => '작업 완료',
  'failed' => '작업 실패',
  'cancelled' => '작업 중단',
  'running' when data['approval'] == true => '실행 확인 필요',
  'running' =>
    data['kind'] == 'tool'
        ? '${toolLabels[data['tool']] ?? '도구'} 사용 중'
        : '작업 중',
  _ => '상태 확인 중',
};
String _clock(int time) {
  final t = DateTime.fromMillisecondsSinceEpoch(time);
  return '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
}

// One shared status poll for the chat and archive, regardless of the row count.
class JobBoard extends ChangeNotifier {
  JobBoard(this.api, {this.awaiting, this.onAnswers, this.onLink});
  final ValueChanged<String>? onLink;
  final List<String> Function()? awaiting;
  final ValueChanged<Map<String, String>>? onAnswers;
  final Api api;
  final items = <String, Json>{};
  Timer? _timer;
  bool _loading = false, _disposed = false, offline = false;
  bool _refreshAgain = false;
  bool get loading => _loading;
  Future<void> refresh() async {
    if (_disposed) return;
    if (_loading) {
      _refreshAgain = true;
      return;
    }
    _timer?.cancel();
    _loading = true;
    try {
      final pending = awaiting?.call() ?? const <String>[];
      final r = await api.post('/tasks', {
        'op': 'list',
        if (pending.isNotEmpty) 'awaiting': pending,
      });
      if (_disposed) return;
      final answers = <String, String>{};
      for (final row in r['items']) {
        final id = row['id'] as String;
        items[id] = row;
        if (row['status'] == 'complete' &&
            pending.contains(id) &&
            row['answer'] is String) {
          answers[id] = row['answer'];
        }
      }
      if (answers.isNotEmpty) onAnswers?.call(answers);
      offline = false;
    } catch (_) {
      offline = true;
    } finally {
      _loading = false;
      if (!_disposed) {
        notifyListeners();
        if (_refreshAgain) {
          _refreshAgain = false;
          unawaited(refresh());
        } else if (offline ||
            items.values.any((v) => v['status'] == 'running')) {
          _timer = Timer(Duration(seconds: offline ? 25 : 5), refresh);
        }
      }
    }
  }

  void track(String id) {
    items[id] = {
      'id': id,
      'time': DateTime.now().millisecondsSinceEpoch,
      'status': 'running',
    };
    refresh();
  }

  void open(BuildContext context, String id) {
    Navigator.push(
      context,
      MaterialPageRoute(builder: (_) => JobDetails(api, id, onLink: onLink)),
    ).then((_) {
      refresh();
    });
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    super.dispose();
  }
}

class JobRow extends StatelessWidget {
  const JobRow(this.board, this.id, {super.key});
  final JobBoard board;
  final String id;
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: board,
    builder: (_, _) {
      final data = board.items[id] ?? {};
      final complete = data['status'] == 'complete';
      final active = data['status'] == 'running';
      final color = complete ? const Color(0xff88e3bc) : lilac;
      return Padding(
        padding: const EdgeInsets.only(top: 12),
        child: Material(
          color: surface,
          borderRadius: BorderRadius.circular(26),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: () => board.open(context, id),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(10, 10, 16, 10),
              child: Row(
                children: [
                  CircleAvatar(
                    radius: 17,
                    backgroundColor: color.withValues(alpha: .12),
                    child: active
                        ? SizedBox.square(
                            dimension: 17,
                            child: CircularProgressIndicator(
                              color: color,
                              strokeWidth: 2,
                            ),
                          )
                        : Icon(
                            complete
                                ? CupertinoIcons.check_mark
                                : CupertinoIcons.layers,
                            color: color,
                            size: 17,
                          ),
                  ),
                  const SizedBox(width: 10),
                  Text(jobStatus(data), style: bold),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      board.offline && active
                          ? '다시 연결 중'
                          : '도구 ${data['count'] ?? 0}회',
                      style: const TextStyle(color: muted, fontSize: 13),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  const Icon(
                    CupertinoIcons.chevron_right,
                    color: muted,
                    size: 14,
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    },
  );
}

class JobArchive extends StatefulWidget {
  const JobArchive(this.board, {super.key});
  final JobBoard board;
  @override
  State<JobArchive> createState() => _JobArchiveState();
}

class _JobArchiveState extends State<JobArchive> {
  @override
  void initState() {
    super.initState();
    widget.board.refresh();
  }

  @override
  Widget build(BuildContext context) {
    final board = widget.board;
    return Scaffold(
      appBar: AppBar(title: const Text('작업 기록')),
      body: ListenableBuilder(
        listenable: board,
        builder: (_, _) {
          final items = board.items.values.toList()
            ..sort((a, b) => b['time'].compareTo(a['time']));
          return RefreshIndicator(
            onRefresh: board.refresh,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.all(18),
              children: [
                const Text(
                  '여러 단계가 필요한 일을 채팅에서 맡기면 앱을 닫아도 햄치가 계속 진행해요.',
                  style: TextStyle(color: muted, height: 1.5),
                ),
                if (board.offline)
                  TextButton(
                    onPressed: board.refresh,
                    child: const Text('다시 연결'),
                  ),
                if (items.isEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 50),
                    child: Center(
                      child: board.loading
                          ? const CircularProgressIndicator()
                          : const Text('아직 작업 기록이 없어요.'),
                    ),
                  ),
                for (final item in items) ...[
                  Padding(
                    padding: const EdgeInsets.only(top: 20, left: 10),
                    child: Text(
                      '${MaterialLocalizations.of(context).formatShortDate(DateTime.fromMillisecondsSinceEpoch(item['time']))}  ${_clock(item['time'])}',
                      style: const TextStyle(color: muted, fontSize: 12),
                    ),
                  ),
                  JobRow(board, item['id']),
                ],
              ],
            ),
          );
        },
      ),
    );
  }
}

class JobDetails extends StatefulWidget {
  const JobDetails(this.api, this.id, {super.key, this.onLink});
  final ValueChanged<String>? onLink;
  final Api api;
  final String id;
  @override
  State<JobDetails> createState() => _JobDetailsState();
}

class _JobDetailsState extends State<JobDetails> {
  Timer? timer;
  Json? data;
  bool error = false;
  int generation = 0;
  bool sending = false;
  int? responded;

  Future<void> continueConversation(String mode, [String? topic]) async {
    if (sending) return;
    setState(() => sending = true);
    try {
      final next = await widget.api.post('/tasks', {
        'op': 'conversation',
        'id': widget.id,
        'mode': mode,
        'topic': ?topic,
      });
      if (!mounted) return;
      final id = next['job'] as String;
      Navigator.of(context).pushReplacement(
        MaterialPageRoute<void>(
          builder: (_) => JobDetails(widget.api, id, onLink: widget.onLink),
        ),
      );
    } catch (_) {
      if (!mounted) return;
      setState(() => sending = false);
      toast(context, '대화 상태가 바뀌었어요. 작업 기록을 다시 확인해 주세요.');
      await load();
    }
  }

  Widget conversation(Json info) {
    final topics = (info['topics'] as List).cast<String>();
    return Padding(
      padding: const EdgeInsets.only(top: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(info['domain'], style: const TextStyle(color: muted)),
          const SizedBox(height: 8),
          if (sending)
            const LinearProgressIndicator()
          else if (topics.isEmpty)
            FilledButton(
              onPressed: () => continueConversation('refresh'),
              child: const Text('기업 답변 다시 확인'),
            )
          else
            Row(
              children: [
                Expanded(
                  child: FilledButton(
                    onPressed: () async {
                      final topic = await showModalBottomSheet<String>(
                        context: context,
                        isScrollControlled: true,
                        useSafeArea: true,
                        builder: (context) => SafeArea(
                          child: ListView(
                            shrinkWrap: true,
                            children: [
                              const ListTile(
                                title: Text(
                                  '기업에 이어서 물어볼 내용을 선택하세요.',
                                  style: bold,
                                ),
                              ),
                              for (final item in topics)
                                ListTile(
                                  title: Text(item),
                                  onTap: () => Navigator.pop(context, item),
                                ),
                            ],
                          ),
                        ),
                      );
                      if (mounted && topic != null) {
                        await continueConversation('ask', topic);
                      }
                    },
                    child: const Text('이어서 묻기'),
                  ),
                ),
                const SizedBox(width: 8),
                OutlinedButton(
                  onPressed: () async {
                    final close = await showDialog<bool>(
                      context: context,
                      builder: (context) => AlertDialog(
                        title: const Text('기업과의 대화를 종료할까요?'),
                        content: const Text(
                          '종료하면 이 대화에 이어서 물어볼 수 없어요. 작업 기록은 남아요.',
                        ),
                        actions: [
                          TextButton(
                            onPressed: () => Navigator.pop(context, false),
                            child: const Text('취소'),
                          ),
                          FilledButton(
                            onPressed: () => Navigator.pop(context, true),
                            child: const Text('종료'),
                          ),
                        ],
                      ),
                    );
                    if (mounted && close == true) {
                      await continueConversation('close');
                    }
                  },
                  child: const Text('대화 종료'),
                ),
              ],
            ),
        ],
      ),
    );
  }

  Future<void> decide(int seq, bool allow) async {
    if (sending || responded == seq || data?['seq'] != seq) return;
    timer?.cancel();
    generation++;
    setState(() => sending = true);
    try {
      await widget.api.post('/tasks', {
        'id': widget.id,
        'op': 'approval',
        'seq': seq,
        'allow': allow,
      });
      if (!mounted) return;
      responded = seq;
    } catch (_) {
      if (!mounted) return;
      toast(context, '응답을 확인하지 못했어요. 최신 작업 상태를 확인해 주세요.');
    }
    setState(() => sending = false);
    await load();
  }

  Widget confirmation(Json event, int seq) => Container(
    decoration: pill(surface, 20),
    padding: const EdgeInsets.all(16),
    margin: const EdgeInsets.symmetric(vertical: 12),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Row(
          children: [
            Icon(Icons.shield_outlined, color: lilac, size: 20),
            SizedBox(width: 8),
            Text('커넥터 실행 확인', style: bold),
          ],
        ),
        const SizedBox(height: 12),
        Text(event['summary'], style: bold),
        const SizedBox(height: 8),
        const Text(
          '연결된 계정으로 아래 요청을 보내요. 변경이나 전송이 일어날 수 있으니 대상과 내용을 확인해 주세요.',
          style: TextStyle(color: muted, height: 1.5),
        ),
        const SizedBox(height: 12),
        Container(
          decoration: pill(bg, 12),
          padding: const EdgeInsets.all(12),
          child: SelectableText(
            event['input'],
            style: const TextStyle(fontFamily: 'monospace', fontSize: 13),
          ),
        ),
        const SizedBox(height: 14),
        if (sending || responded == seq)
          const LinearProgressIndicator()
        else ...[
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: () => decide(seq, false),
                  child: const Text('거절'),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: FilledButton(
                  onPressed: () => decide(seq, true),
                  child: const Text('한 번 실행'),
                ),
              ),
            ],
          ),
          const Text(
            '15분 안에 승인하지 않으면 실행하지 않아요.',
            style: TextStyle(fontSize: 12, color: muted),
          ),
        ],
      ],
    ),
  );

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Future<void> load({bool cancel = false}) async {
    timer?.cancel();
    final current = ++generation;
    try {
      final next = await widget.api.post('/tasks', {
        'op': cancel ? 'cancel' : 'get',
        'id': widget.id,
      });
      if (!mounted || current != generation) return;
      setState(() {
        data = next;
        error = false;
      });
      if (next['status'] == 'running') {
        timer = Timer(const Duration(seconds: 3), load);
      }
    } catch (_) {
      if (mounted && current == generation) setState(() => error = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final entries = (data?['entries'] as List? ?? []).cast<Json>();
    final active = data?['status'] == 'running';
    return Scaffold(
      appBar: AppBar(
        title: Text(data == null ? '작업 기록' : jobStatus(data!)),
        actions: [
          if (active)
            TextButton(
              onPressed: () => load(cancel: true),
              child: const Text(
                '중단',
                style: TextStyle(color: Colors.redAccent),
              ),
            ),
        ],
      ),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: load,
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(18, 10, 18, 32),
            children: [
              if (error)
                TextButton(onPressed: load, child: const Text('기록을 다시 불러오기')),
              if (!error && data == null)
                const Center(child: CircularProgressIndicator()),
              if (data != null)
                Center(
                  child: Text(
                    '${_clock(data!['time'])} 시작  ·  도구 ${data!['count'] ?? 0}회',
                    style: const TextStyle(color: muted, fontSize: 13),
                  ),
                ),
              if (active &&
                  data?['approval'] == true &&
                  entries.isNotEmpty &&
                  entries.last['approval'] == true)
                confirmation(entries.last, data!['seq']),
              for (final (i, e) in entries.indexed) ...[
                if (e['kind'] == 'user') message(context, e['message'], true),
                if (e['kind'] == 'tool' &&
                    !(active &&
                        data?['approval'] == true &&
                        i == entries.length - 1))
                  JobStep(
                    e,
                    i + 1 < entries.length && entries[i + 1]['kind'] == 'result'
                        ? entries[i + 1]
                        : null,
                    active: active,
                  ),
                if (e['kind'] == 'answer' ||
                    e['kind'] == 'error' ||
                    e['kind'] == 'stop') ...[
                  if ((e['summary'] ?? '').isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 18),
                      child: Text(
                        e['summary'],
                        style: const TextStyle(color: muted, fontSize: 13),
                      ),
                    ),
                  message(context, e['message'], false, onLink: widget.onLink),
                ],
              ],
              if (data?['conversation'] case final Json info)
                conversation(info),
              if (active)
                const Padding(
                  padding: EdgeInsets.only(top: 20),
                  child: LinearProgressIndicator(minHeight: 2, color: lilac),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class JobStep extends StatelessWidget {
  const JobStep(this.event, this.result, {required this.active, super.key});
  final Json event;
  final Json? result;
  final bool active;
  @override
  Widget build(BuildContext context) {
    final extra = event['parallel'] as List? ?? const [];
    final name = extra.isNotEmpty
        ? '병렬 검색 ${extra.length + 1}건'
        : toolLabels[event['tool']] ?? '도구';
    final waiting = result == null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 22, 4, 10),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Icon(CupertinoIcons.sparkles, color: lilac, size: 17),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  event['summary'] ?? '',
                  style: const TextStyle(
                    color: lilac,
                    fontSize: 14,
                    height: 1.4,
                  ),
                ),
              ),
            ],
          ),
        ),
        Material(
          color: surface,
          borderRadius: BorderRadius.circular(18),
          clipBehavior: Clip.antiAlias,
          child: ExpansionTile(
            shape: const Border(),
            collapsedShape: const Border(),
            enabled: !waiting,
            leading: Icon(
              ['login', 'api', 'mcp', 'poppy'].contains(event['tool'])
                  ? Icons.link
                  : event['tool'] == 'shell'
                  ? Icons.terminal
                  : event['tool'] == 'browser'
                  ? CupertinoIcons.globe
                  : CupertinoIcons.search,
              color: Colors.white,
              size: 20,
            ),
            title: Text(
              '$name  ·  ${waiting
                  ? (active ? '진행 중' : '중단')
                  : result?['failed'] == true
                  ? '오류'
                  : '결과'}',
              style: bold,
            ),
            subtitle: Text(
              event['input'],
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: muted, fontSize: 12),
            ),
            childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Divider(color: Colors.white12),
              SelectableText(
                [event['input'], for (final q in extra) q['input']].join('\n'),
                style: const TextStyle(color: lilac, fontSize: 13),
              ),
              const SizedBox(height: 8),
              SelectableText(
                result?['output'] ?? '',
                style: const TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 13,
                  height: 1.45,
                ),
              ),
            ],
          ),
        ),
        if ((event['message'] ?? '').isNotEmpty)
          message(context, event['message'], false),
      ],
    );
  }
}
