import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:xterm/xterm.dart';
import 'api.dart';
import 'style.dart';

class ShellSession {
  final terminal = Terminal(maxLines: 1500);
  final int number;
  final VoidCallback changed;
  String status = '연결 중…';
  WebSocket? _socket;
  bool ended = false, ready = false;
  ShellSession(this.number, this.changed);

  void send(Json body) {
    if (!ended && ready && _socket?.readyState == WebSocket.open) {
      _socket!.add(jsonEncode(body));
    }
  }

  Future<void> connect(Api api) async {
    terminal.onOutput = (data) => send({'input': data});
    terminal.onResize = (cols, rows, _, _) =>
        send({'cols': cols, 'rows': rows});
    try {
      final ws = await api.shell();
      if (ended) {
        await ws.close();
        return;
      }
      _socket = ws;
      await for (final data in ws) {
        if (ended) return;
        final msg = jsonDecode(data);
        if (msg['ready'] == true) {
          ready = true;
          send({'cols': terminal.viewWidth, 'rows': terminal.viewHeight});
          status = '연결됨';
          changed();
        } else if (msg['output'] is String) {
          terminal.write(msg['output']);
        } else if (msg['error'] != null) {
          close(msg['error'] == 'busy' ? '사용 중 · 잠시 후 다시 시도해 주세요' : '셸 시작 실패');
        }
      }
      close(switch (ws.closeReason) {
        'timeout' => '시간 만료',
        'limit' => '출력 한도 도달',
        _ => '종료됨',
      });
    } catch (e) {
      close(e.toString().contains('409') ? '동시 셸 2개 사용 중' : '연결할 수 없어요');
    }
  }

  void close([String reason = '종료됨']) {
    if (ended) return;
    ended = true;
    ready = false;
    status = reason;
    _socket?.close();
    changed();
  }
}

class ShellHub extends ChangeNotifier {
  final sessions = <ShellSession>[];
  int selected = 0;
  void start(Api api) {
    if (sessions.length >= 2) return;
    final item = ShellSession(
      sessions.any((s) => s.number == 1) ? 2 : 1,
      notifyListeners,
    );
    sessions.add(item);
    selected = sessions.length - 1;
    notifyListeners();
    unawaited(item.connect(api));
  }

  void select(int i) {
    selected = i;
    notifyListeners();
  }

  void remove() {
    final session = sessions.removeAt(selected);
    selected = 0;
    session.close();
    notifyListeners();
  }

  @override
  void dispose() {
    for (final s in sessions) {
      s.close();
    }
    super.dispose();
  }
}

class ShellPage extends StatefulWidget {
  const ShellPage(this.api, this.hub, {super.key});
  final Api api;
  final ShellHub hub;
  @override
  State<ShellPage> createState() => _ShellPageState();
}

class _ShellPageState extends State<ShellPage> {
  ShellHub get hub => widget.hub;
  @override
  void initState() {
    super.initState();
    if (hub.sessions.isEmpty) hub.start(widget.api);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: hub,
    builder: (_, _) {
      final s = hub.sessions.isEmpty ? null : hub.sessions[hub.selected];
      return Scaffold(
        appBar: AppBar(
          title: const Text('인스턴트 셸'),
          actions: [
            IconButton(
              tooltip: '새 셸',
              onPressed: hub.sessions.length >= 2
                  ? null
                  : () => hub.start(widget.api),
              icon: const Icon(Icons.add),
            ),
          ],
        ),
        body: SafeArea(
          child: s == null
              ? Center(
                  child: FilledButton(
                    onPressed: () => hub.start(widget.api),
                    child: const Text('새 셸 열기'),
                  ),
                )
              : Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 14),
                      child: Row(
                        children: [
                          for (final (i, tab) in hub.sessions.indexed)
                            Padding(
                              padding: const EdgeInsets.only(right: 6),
                              child: ChoiceChip(
                                showCheckmark: false,
                                selectedColor: purple,
                                label: Text('셸 ${tab.number}'),
                                selected: hub.selected == i,
                                onSelected: (_) => hub.select(i),
                              ),
                            ),
                          const Spacer(),
                          IconButton(
                            tooltip: '명령 입력',
                            icon: const Icon(Icons.keyboard_outlined),
                            onPressed: s.ready
                                ? () async {
                                    final cmd =
                                        await showModalBottomSheet<String>(
                                          context: context,
                                          isScrollControlled: true,
                                          builder: (ctx) => Padding(
                                            padding: EdgeInsets.fromLTRB(
                                              22,
                                              20,
                                              22,
                                              MediaQuery.viewInsetsOf(
                                                    ctx,
                                                  ).bottom +
                                                  30,
                                            ),
                                            child: TextField(
                                              autofocus: true,
                                              autocorrect: false,
                                              enableSuggestions: false,
                                              smartDashesType:
                                                  SmartDashesType.disabled,
                                              smartQuotesType:
                                                  SmartQuotesType.disabled,
                                              decoration: const InputDecoration(
                                                hintText: '명령 입력',
                                                prefixIcon: Icon(
                                                  Icons.terminal,
                                                ),
                                              ),
                                              textInputAction:
                                                  TextInputAction.send,
                                              onSubmitted: (v) =>
                                                  Navigator.pop(ctx, v),
                                            ),
                                          ),
                                        );
                                    if (cmd != null && cmd.isNotEmpty) {
                                      s.send({'input': '$cmd\r'});
                                    }
                                  }
                                : null,
                          ),
                          IconButton(
                            tooltip: '셸 닫기',
                            onPressed: hub.remove,
                            icon: const Icon(Icons.close, size: 21),
                          ),
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(18, 10, 18, 14),
                      child: Row(
                        children: [
                          Icon(
                            Icons.circle,
                            size: 8,
                            color: s.ready ? const Color(0xff88e3bc) : lilac,
                          ),
                          const SizedBox(width: 9),
                          Expanded(
                            child: Text(
                              'Alpine Linux  ·  ${s.status}',
                              style: const TextStyle(
                                fontSize: 13,
                                color: muted,
                              ),
                            ),
                          ),
                          if (s.ended)
                            TextButton(
                              onPressed: () {
                                hub.remove();
                                hub.start(widget.api);
                              },
                              child: const Text('다시 열기'),
                            ),
                        ],
                      ),
                    ),
                    Expanded(
                      child: Container(
                        margin: const EdgeInsets.symmetric(horizontal: 12),
                        padding: const EdgeInsets.all(10),
                        decoration: pill(const Color(0xff08090b), 16),
                        child: TerminalView(
                          s.terminal,
                          key: ObjectKey(s),
                          autofocus: true,
                          backgroundOpacity: 0,
                          readOnly: s.ended,
                          textStyle: const TerminalStyle(fontSize: 13),
                        ),
                      ),
                    ),
                    SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: Row(
                        children: [
                          for (final k in [
                            ('Esc', '\x1b'),
                            ('Tab', '\t'),
                            ('Ctrl C', '\x03'),
                            ('↑', '\x1b[A'),
                            ('↓', '\x1b[B'),
                            ('←', '\x1b[D'),
                            ('→', '\x1b[C'),
                          ])
                            TextButton(
                              onPressed: s.ready
                                  ? () => s.send({'input': k.$2})
                                  : null,
                              child: Text(
                                k.$1,
                                style: const TextStyle(color: lilac),
                              ),
                            ),
                        ],
                      ),
                    ),
                    if (MediaQuery.viewInsetsOf(context).bottom == 0)
                      const Padding(
                        padding: EdgeInsets.fromLTRB(18, 0, 18, 10),
                        child: Text(
                          '두 셸은 파일을 공유해요. 마지막 셸을 닫으면 파일이 사라져요.',
                          style: TextStyle(fontSize: 12, color: muted),
                        ),
                      ),
                  ],
                ),
        ),
      );
    },
  );
}
