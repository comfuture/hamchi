import 'dart:async';
import 'package:flutter/material.dart';
import 'api.dart';
import 'browser.dart';
import 'jobs.dart';
import 'shell.dart';
import 'style.dart';

/// The chat owns the browser tabs. Calls only borrow the active session.
class CallTools extends ChangeNotifier {
  CallTools(
    this.api,
    this.shells,
    this.jobs,
    this.onJob, {
    BrowserTabs? tabs,
    this.tableColumns = 3,
  }) : tabs = tabs ?? BrowserTabs(api),
       ownsTabs = tabs == null {
    this.tabs.addListener(changedTab);
  }
  final int tableColumns;
  final BrowserTabs tabs;
  final bool ownsTabs;
  void changedTab() {
    if (browser != null && !_closed) {
      browser = tabs.active;
      notifyListeners();
    }
  }

  final Api api;
  final ShellHub shells;
  final JobBoard jobs;
  final ValueChanged<String> onJob;
  Remote? browser;
  ShellSession? shell;
  String? job;
  String goal = '';
  String? active;
  bool _closed = false;

  void show(String? name) {
    if (_closed) return;
    active = name;
    notifyListeners();
  }

  Future<Json> execute(String name, Json args) async {
    if (_closed) throw StateError('closed');
    String field(String key, int limit) {
      final value = (args[key] as String).trim();
      if (value.isEmpty || value.length > limit) throw const FormatException();
      return value;
    }

    switch (name) {
      case 'browse':
        final site = field('site', 10);
        final query = field('query', 400);
        final url = Uri.tryParse(query);
        if (!const {'web', 'wiki', 'github', 'npm', 'naver'}.contains(site) ||
            (site == 'web' &&
                !(query.startsWith('https://') &&
                    url != null &&
                    url.host.isNotEmpty &&
                    url.userInfo.isEmpty))) {
          return {'error': '공개 HTTPS 주소를 확인해 주세요.'};
        }
        final task = {'site': site, 'query': query};
        final remote = browser = tabs.open(
          task: task,
          newTab: args['newTab'] == true,
        );
        show(name);
        final page = await remote.navigate(task);
        if (remote.privatePage) {
          return {
            'status': remote.credential != null
                ? '보안 입력 카드에서 직접 승인해 주세요.'
                : '보호된 탭을 열었어요. 화면을 직접 확인해 주세요.',
          };
        }
        if (page.isEmpty) {
          return {'error': '페이지를 확인하지 못했어요.'};
        }
        return {'host': remote.host, 'page': page};
      case 'open_shell':
        if (shells.sessions.length >= 2) {
          return {'error': '셸은 최대 두 개까지 열 수 있어요.'};
        }
        shells.start(api);
        final item = shell = shells.sessions.last;
        show(name);
        await item.connected.future.timeout(const Duration(seconds: 22));
        return {
          if (item.ready)
            'status': '셸 ${item.number} 연결됨'
          else
            'error': item.status,
        };
      case 'schedule_task':
        return api.post('/schedule', {
          'op': 'natural',
          'request': field('request', 2800),
          'operationId': 'voice-${DateTime.now().microsecondsSinceEpoch}',
          'zone': 'Asia/Seoul',
        });
      case 'start_task':
        final request = field('goal', 2800);
        final response = await api.post('/tasks', {
          'op': 'start',
          'tableColumns': tableColumns,
          'instructions': api.memory.instructions,
          'messages': [
            {'role': 'user', 'content': request},
          ],
        });
        if (response['text'] case final String text) return {'text': text};
        final id = response['job'] as String;
        onJob(id);
        job = id;
        goal = request;
        show(name);
        return {'status': '작업이 접수됐어요. 진행 상황은 작업 기록에서 확인할 수 있어요.'};
      case 'public_search':
        final result = await api.post('/chat', {
          'tool': name,
          'query': field('query', 800),
          if (args['lang'] != null) 'lang': field('lang', 8),
          'instructions': api.memory.instructions,
        });
        return {'text': result['text'], 'sources': result['sources']};
      default:
        throw const FormatException();
    }
  }

  @override
  void dispose() {
    _closed = true;
    tabs.removeListener(changedTab);
    if (ownsTabs) tabs.dispose();
    super.dispose();
  }
}

class CallToolPanel extends StatelessWidget {
  const CallToolPanel(this.tools, {super.key});
  final CallTools tools;
  @override
  Widget build(BuildContext context) {
    final remote = tools.browser;
    final shells = tools.shells;
    final jobs = tools.jobs;
    return ListenableBuilder(
      listenable: Listenable.merge([remote, shells, jobs]),
      builder: (context, _) {
        final job = tools.job;
        final terminal = tools.shell;
        final tabs = <String, IconData>{
          if (remote != null) 'browse': Icons.public,
          if (terminal != null && shells.sessions.contains(terminal))
            'open_shell': Icons.terminal,
          if (job != null) 'start_task': Icons.layers_outlined,
        };
        final active = tools.active;
        if (active == null || !tabs.containsKey(active)) {
          return const SizedBox.shrink();
        }
        final data = jobs.items[job] ?? {};
        final (title, detail) = switch (active) {
          'browse' => (
            '클라우드 브라우저',
            '${remote!.activitySite} · ${remote.status}',
          ),
          'open_shell' => ('인스턴트 셸 ${terminal!.number}', terminal.status),
          _ => (jobStatus(data), tools.goal),
        };
        void open() {
          switch (active) {
            case 'browse':
              Navigator.push(
                context,
                MaterialPageRoute(
                  builder: (_) => BrowserView(tools.api, remote: remote!),
                ),
              );
            case 'open_shell':
              shells.select(shells.sessions.indexOf(terminal!));
              Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => ShellPage(tools.api, shells)),
              );
            default:
              jobs.open(context, job!);
          }
        }

        final frame = active == 'browse' && remote?.privatePage != true
            ? remote?.frame
            : null;
        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 4),
          child: Material(
            color: const Color(0xee332f46),
            clipBehavior: Clip.antiAlias,
            shape: RoundedRectangleBorder(
              side: const BorderSide(color: Colors.white12),
              borderRadius: BorderRadius.circular(22),
            ),
            elevation: 8,
            shadowColor: Colors.black38,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    const SizedBox(width: 8),
                    for (final entry in tabs.entries)
                      IconButton(
                        onPressed: () => tools.show(entry.key),
                        icon: Icon(
                          entry.value,
                          size: 20,
                          color: active == entry.key ? lilac : muted,
                        ),
                        tooltip: switch (entry.key) {
                          'browse' => '브라우저',
                          'open_shell' => '셸',
                          _ => '작업 기록',
                        },
                      ),
                    Expanded(
                      child: Text(
                        title,
                        style: bold,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    IconButton(
                      onPressed: () => tools.show(null),
                      icon: const Icon(Icons.close, size: 20),
                      tooltip: '미리보기 닫기',
                    ),
                  ],
                ),
                InkWell(
                  onTap: open,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(14, 0, 14, 12),
                    child: Row(
                      children: [
                        if (frame != null) ...[
                          ClipRRect(
                            borderRadius: BorderRadius.circular(10),
                            child: Image.memory(
                              frame,
                              fit: BoxFit.cover,
                              alignment: Alignment.topCenter,
                              width: 96,
                              height: 60,
                              gaplessPlayback: true,
                            ),
                          ),
                          const SizedBox(width: 12),
                        ],
                        Expanded(
                          child: Text(
                            detail,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 14,
                              color: Colors.white,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        const Icon(Icons.open_in_full, size: 18, color: lilac),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}
