import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'api.dart';
import 'connections.dart';
import 'style.dart';
part 'browser_tabs.dart';
part 'credential_card.dart';

class Remote extends ChangeNotifier {
  final Api api;
  Remote(this.api, {this.tabs});
  final BrowserTabs? tabs;
  Json? credential;
  bool privatePage = false, applying = false;
  String outcome = '';
  int _request = 0;
  bool get loading =>
      !ended &&
      (!result.isCompleted && (_request > 0 || _target.isNotEmpty) ||
          frame == null);
  final _connected = Completer<void>();
  Future<void> _tail = Future.value();

  Future<String> navigate(Json task) {
    final action = _tail.then((_) async {
      await _connected.future;
      if (ended) return '';
      result = Completer<String>();
      _request++;
      status = '페이지 여는 중';
      send({
        'op': 'search',
        'site': task['site'],
        'query': task['query'],
        'request': _request,
      });
      notifyListeners();
      return result.future.timeout(
        const Duration(seconds: 45),
        onTimeout: () => '',
      );
    });
    _tail = action.then<void>((_) {}, onError: (_) {});
    return action;
  }

  void answer(Json prompt, Json answer) {
    if (ended || applying || prompt['id'] != credential?['id']) return;
    applying = true;
    outcome = '';
    send({
      'op': 'credential',
      'id': prompt['id'],
      'origin': prompt['origin'],
      ...answer,
    });
    notifyListeners();
  }

  String url = '', status = '연결 중', notice = '';
  Uint8List? frame;
  Offset? pointer;
  int clicks = 0;
  bool ended = false;
  WebSocket? ws;
  var result = Completer<String>();
  String get origin => url.startsWith('https://') ? Uri.parse(url).origin : '';
  String get host => origin.isEmpty ? '새 탭' : Uri.parse(origin).host;
  String get tabName => switch (host) {
    'search.naver.com' => '네이버 검색',
    'www.naver.com' => '네이버',
    _ => host.replaceFirst(RegExp(r'^www\.'), ''),
  };
  String _target = '';
  String get activitySite => origin.isEmpty ? _target : host;
  Future<void> start([Json? task, String? initialUrl]) async {
    if (task != null) {
      final target = Uri.tryParse(task['query'] as String);
      _target = target?.scheme == 'https'
          ? target!.host
          : switch (task['site']) {
              'naver' => '네이버',
              'wiki' => '위키백과',
              'github' => 'GitHub',
              'npm' => 'npm',
              _ => '웹 검색',
            };
    }
    try {
      final socket = await api.browser();
      if (ended) {
        socket.close();
        return;
      }
      ws = socket;
      socket.listen(
        (raw) {
          if (ended) return;
          final m = jsonDecode(raw);
          if (m['privatePage'] == true ||
              m['credential'] != null ||
              m['privateResult'] == true) {
            privatePage = true;
          }
          if (m['frame'] != null) {
            final next = m['credential'];
            if (next?['id'] != credential?['id']) {
              applying = false;
              if (next != null) outcome = '';
            }
            credential = next;

            frame = base64Decode(m['frame']);
            if (url != m['url']) pointer = null;
            url = m['url'];
          }
          if (m['x'] != null) {
            pointer = Offset(m['x'].toDouble(), m['y'].toDouble());
            if (m['click'] == true) clicks++;
          }
          if (m['status'] != null) status = m['status'];
          if ((m['observation'] != null || m['privateResult'] == true) &&
              !result.isCompleted &&
              (m['request'] == _request ||
                  (_request == 0 && m['request'] == null))) {
            result.complete(
              privatePage || m['privateResult'] == true ? '' : m['observation'],
            );
          }
          if (m['credentialResult'] != null && m['id'] == credential?['id']) {
            applying = false;
            outcome = switch (m['credentialResult']) {
              'submitted' => '인증을 요청했어요. 브라우저에서 결과를 확인해 주세요.',
              'filled' => '보안 입력을 마쳤어요. 브라우저에서 이어가세요.',
              'dismissed' => '',
              _ => '폼이나 연결이 변경됐어요. 사이트를 다시 확인해 주세요.',
            };
            if (m['credentialResult'] != 'failed') credential = null;
            status = credential == null ? '보호된 브라우저' : '보안 입력 대기 중';
            notice = outcome;
          }
          if (m['notice'] != null) notice = m['notice'];
          if (m['error'] != null) {
            notice = m['error'];
            status = '실행 오류';
            if (!result.isCompleted) result.complete('');
          }
          notifyListeners();
        },
        onDone: stop,
        onError: (_) => stop(),
      );
      send(
        initialUrl != null
            ? {'op': 'go', 'url': initialUrl}
            : task == null
            ? {'op': 'start'}
            : {'op': 'search', ...task},
      );
      if (tabs != null && tabs!.active != this) {
        send({'op': 'background', 'hidden': true});
      }
      _connected.complete();
    } catch (_) {
      stop();
    }
  }

  void send(Json data) {
    if (ended) return;
    notice = '';
    ws?.add(jsonEncode(data));
  }

  void stop() {
    if (ended) return;
    ended = true;
    if (!_connected.isCompleted) _connected.complete();
    credential = null;
    applying = false;
    outcome = '';
    if (privatePage) frame = null;
    ws?.close();
    status = '세션 종료';
    if (!result.isCompleted) result.complete('');
    notifyListeners();
  }

  @override
  void dispose() {
    stop();
    super.dispose();
  }
}

/// The chat owns this session. Opening its live view must not start a new one.
class BrowserActivity extends StatelessWidget {
  const BrowserActivity(this.remote, {super.key});
  final Remote remote;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: remote,
    builder: (context, _) {
      final canOpen = !remote.ended || remote.frame != null;
      final running = remote.loading;
      final label = switch (remote.status) {
        '브라우저 시작 중' || '연결 중' => '브라우저 시작 중',
        '연결됨' => '브라우저 사용 중',
        '세션 종료' when !canOpen => '브라우저 연결 실패',
        _ => '브라우저 · ${remote.status}',
      };
      final color = remote.ended ? muted : lilac;
      return Padding(
        padding: const EdgeInsets.only(top: 10),
        child: Material(
          color: surface,
          borderRadius: BorderRadius.circular(16),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: canOpen
                ? () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => BrowserView(remote.api, remote: remote),
                    ),
                  )
                : null,
            child: Container(
              constraints: const BoxConstraints(minHeight: 46),
              padding: const EdgeInsets.fromLTRB(9, 6, 12, 6),
              child: Row(
                children: [
                  SizedBox.square(
                    dimension: 38,
                    child: Stack(
                      alignment: Alignment.center,
                      children: [
                        if (running)
                          const Positioned.fill(
                            child: CircularProgressIndicator(
                              strokeWidth: 1.5,
                              color: lilac,
                            ),
                          ),
                        if (remote.frame case final bytes?
                            when !remote.privatePage)
                          ClipOval(
                            child: Image.memory(
                              bytes,
                              width: 34,
                              height: 34,
                              fit: BoxFit.cover,
                              cacheWidth:
                                  (34 * MediaQuery.devicePixelRatioOf(context))
                                      .ceil(),
                              gaplessPlayback: true,
                              excludeFromSemantics: true,
                            ),
                          )
                        else
                          Icon(Icons.public_rounded, size: 21, color: color),
                      ],
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text.rich(
                      TextSpan(
                        text: label,
                        style: TextStyle(
                          color: color,
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                        children: [
                          if (remote.activitySite.isNotEmpty)
                            TextSpan(
                              text: '   ${remote.activitySite}',
                              style: const TextStyle(
                                color: muted,
                                fontWeight: FontWeight.normal,
                              ),
                            ),
                        ],
                      ),
                      maxLines: 1,
                      softWrap: false,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  if (canOpen)
                    const Padding(
                      padding: EdgeInsets.only(left: 6),
                      child: Icon(
                        Icons.chevron_right_rounded,
                        size: 19,
                        color: muted,
                      ),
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

class Screen extends StatelessWidget {
  const Screen(this.remote, {this.manual = false, super.key});
  final Remote remote;
  final bool manual;
  @override
  Widget build(BuildContext context) => AspectRatio(
    aspectRatio: 420 / 600,
    child: LayoutBuilder(
      builder: (_, box) {
        final p = remote.pointer;
        Json coords(String op, Offset at) => {
          'op': op,
          'x': at.dx * 420 / box.maxWidth,
          'y': at.dy * 600 / box.maxHeight,
        };
        return GestureDetector(
          onTapUp: manual
              ? (d) => remote.send(coords('tap', d.localPosition))
              : null,
          onLongPressMoveUpdate: manual
              ? (d) => remote.send(coords('move', d.localPosition))
              : null,
          onVerticalDragEnd: manual
              ? (d) => remote.send({
                  'op': 'scroll',
                  'dy': (d.primaryVelocity ?? 0) > 0 ? -320 : 320,
                })
              : null,
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (remote.frame == null)
                const Center(child: CircularProgressIndicator(color: lilac))
              else
                Image.memory(
                  remote.frame!,
                  gaplessPlayback: true,
                  fit: BoxFit.fill,
                ),
              if (p != null)
                AnimatedPositioned(
                  duration: const Duration(milliseconds: 200),
                  curve: Curves.easeOut,
                  left: p.dx * box.maxWidth / 420 - 22,
                  top: p.dy * box.maxHeight / 600 - 4,
                  child: const Stack(
                    children: [
                      Icon(
                        Icons.near_me,
                        shadows: [Shadow(color: Colors.black38, blurRadius: 5)],
                        size: 27,
                        color: Colors.white,
                      ),
                      Positioned(
                        left: 3,
                        top: 3,
                        child: Icon(Icons.near_me, color: purple, size: 21),
                      ),
                    ],
                  ),
                ),
              if (p != null && remote.clicks > 0)
                Positioned(
                  left: p.dx * box.maxWidth / 420 - 24,
                  top: p.dy * box.maxHeight / 600 - 24,
                  child: TweenAnimationBuilder<double>(
                    key: ValueKey(remote.clicks),
                    tween: Tween(begin: 0, end: 1),
                    duration: const Duration(milliseconds: 620),
                    builder: (_, v, _) => Transform.scale(
                      scale: v,
                      child: Container(
                        width: 48,
                        height: 48,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          border: Border.all(
                            color: purple.withValues(alpha: 1 - v),
                            width: 4,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    ),
  );
}

class BrowserView extends StatefulWidget {
  const BrowserView(this.api, {this.remote, this.initialUrl, super.key});
  final String? initialUrl;
  final Api api;
  final Remote? remote;
  @override
  State<BrowserView> createState() => _BrowserViewState();
}

class _BrowserViewState extends State<BrowserView> {
  late final Remote original = widget.remote ?? Remote(widget.api);
  Remote get r => original.tabs?.active ?? original;
  void switched() {
    input.clear();
    private = true;
    if (mounted) setState(() {});
  }

  final input = TextEditingController();
  bool private = true;
  @override
  void initState() {
    super.initState();
    original.tabs?.addListener(switched);
    if (widget.remote == null) {
      r.start(null, widget.initialUrl);
    }
  }

  @override
  void dispose() {
    input.dispose();
    original.tabs?.removeListener(switched);
    if (widget.remote == null) original.dispose();
    super.dispose();
  }

  void type() {
    if (input.text.isEmpty) return;
    r.send({'op': 'type', 'text': input.text});
    input.clear();
  }

  Future<void> address() async {
    final next = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('사이트 열기'),
        content: TextField(
          autofocus: true,
          keyboardType: TextInputType.url,
          decoration: const InputDecoration(hintText: 'example.com'),
          onSubmitted: (s) => Navigator.pop(ctx, s.trim()),
        ),
      ),
    );
    if (next != null && next.isNotEmpty) {
      r.send({
        'op': 'go',
        'url': next.startsWith('https://') ? next : 'https://$next',
      });
    }
  }

  void vault() {
    if (r.origin.isEmpty) {
      toast(context, '먼저 HTTPS 사이트를 열어 주세요.');
      return;
    }
    Navigator.push(
      context,
      MaterialPageRoute(builder: (_) => VaultView(widget.api, remote: r)),
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: r,
    builder: (_, _) => Scaffold(
      appBar: AppBar(
        title: const Text('클라우드 브라우저'),
        actions: [
          IconButton(
            onPressed: vault,
            icon: const Icon(Icons.lock_outline_rounded),
            tooltip: 'Cloud Vault',
          ),
        ],
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 0, 14, 10),
          child: Column(
            children: [
              if (original.tabs case final tabs?) _TabStrip(tabs),
              Container(
                decoration: pill(),
                child: Row(
                  children: [
                    IconButton(
                      onPressed: () => r.send({'op': 'back'}),
                      icon: const Icon(Icons.chevron_left),
                    ),
                    Expanded(
                      child: InkWell(
                        onTap: address,
                        child: Center(
                          child: Text(
                            r.origin.isEmpty ? '주소 입력' : r.host,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ),
                    ),
                    IconButton(
                      onPressed: () => r.send({'op': 'reload'}),
                      icon: const Icon(Icons.refresh, size: 20),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 10),
              Expanded(
                child: Center(
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(16),
                    child: Screen(r, key: ObjectKey(r), manual: !r.ended),
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Text(
                  r.notice.isEmpty ? r.status : r.notice,
                  style: const TextStyle(fontSize: 13, color: lilac),
                ),
              ),
              if (r.credential != null)
                FilledButton.tonalIcon(
                  onPressed: () {
                    final tab = r;
                    showModalBottomSheet<void>(
                      context: context,
                      isScrollControlled: true,
                      useSafeArea: true,
                      builder: (ctx) => ListenableBuilder(
                        listenable: tab,
                        builder: (_, _) => SingleChildScrollView(
                          padding: EdgeInsets.fromLTRB(
                            14,
                            12,
                            14,
                            MediaQuery.viewInsetsOf(ctx).bottom + 20,
                          ),
                          child: tab.credential == null
                              ? TextButton(
                                  onPressed: () => Navigator.pop(ctx),
                                  child: Text(
                                    tab.outcome.isEmpty ? '닫기' : tab.outcome,
                                  ),
                                )
                              : CredentialCard(
                                  tab,
                                  key: ValueKey(tab.credential!['id']),
                                ),
                        ),
                      ),
                    );
                  },
                  icon: const Icon(Icons.lock_outline),
                  label: const Text('금고로 안전하게 입력'),
                )
              else if (r.ended)
                TextButton(
                  onPressed: () => original.tabs != null
                      ? original.tabs!.open()
                      : Navigator.pushReplacement(
                          context,
                          MaterialPageRoute(
                            builder: (_) => BrowserView(widget.api),
                          ),
                        ),
                  child: const Text('새 브라우저 열기'),
                )
              else
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: input,
                        obscureText: private,
                        enableSuggestions: false,
                        autocorrect: false,
                        onSubmitted: (_) => type(),
                        decoration: InputDecoration(
                          isDense: true,
                          hintText: '선택한 칸에 입력',
                          prefixIcon: IconButton(
                            onPressed: () => setState(() => private = !private),
                            icon: Icon(
                              private
                                  ? Icons.visibility_off_outlined
                                  : Icons.visibility_outlined,
                              size: 18,
                            ),
                          ),
                          suffixIcon: IconButton(
                            onPressed: type,
                            icon: const Icon(
                              Icons.arrow_circle_up_rounded,
                              color: lilac,
                            ),
                          ),
                        ),
                      ),
                    ),
                    for (final k in ['Tab', 'Backspace', 'Enter'])
                      IconButton(
                        tooltip: k,
                        onPressed: () => r.send({'op': 'key', 'key': k}),
                        icon: Icon(
                          k == 'Tab'
                              ? Icons.keyboard_tab
                              : k == 'Enter'
                              ? Icons.keyboard_return
                              : Icons.backspace_outlined,
                          size: 20,
                        ),
                      ),
                  ],
                ),
            ],
          ),
        ),
      ),
    ),
  );
}

class VaultView extends StatefulWidget {
  const VaultView(this.api, {this.remote, super.key});
  final Api api;
  final Remote? remote;
  @override
  State<VaultView> createState() => _VaultViewState();
}

class _VaultViewState extends State<VaultView> {
  late final String origin = widget.remote?.origin ?? '';
  List? items;
  bool failed = false;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([Json body = const {'op': 'list'}]) async {
    try {
      final res = await widget.api.post('/vault', body);
      if (mounted) {
        setState(() {
          items = (res['items'] as List)
              .where((i) => origin.isEmpty || i['origin'] == origin)
              .toList();
          failed = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  Future<void> add() async {
    final site = TextEditingController(text: origin),
        label = TextEditingController(),
        value = TextEditingController();
    final body = await showDialog<Json>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('값 저장'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: site,
              enabled: origin.isEmpty,
              decoration: const InputDecoration(hintText: '사이트 주소'),
            ),
            TextField(
              controller: label,
              decoration: const InputDecoration(hintText: '이름 · 예) 이메일'),
            ),
            TextField(
              controller: value,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              decoration: const InputDecoration(hintText: '저장할 값'),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('취소'),
          ),
          TextButton(
            onPressed: () {
              final s = site.text.trim();
              final u = Uri.tryParse(s.contains('://') ? s : 'https://$s');
              if (u == null ||
                  u.scheme != 'https' ||
                  u.host.isEmpty ||
                  label.text.trim().isEmpty ||
                  value.text.isEmpty) {
                return;
              }
              Navigator.pop(ctx, {
                'op': 'save',
                'origin': u.origin,
                'label': label.text.trim(),
                'value': value.text,
              });
            },
            child: const Text('저장'),
          ),
        ],
      ),
    );
    if (body != null) await load(body);
  }

  Future<void> fill(Json item) async {
    if (item['purpose'] != null) {
      toast(context, '사이트의 보안 입력 카드에서 이 값을 선택해 주세요.');
      return;
    }
    String? field;
    if (item['kind'] == 'login') {
      field = await showModalBottomSheet<String>(
        context: context,
        showDragHandle: true,
        builder: (ctx) => SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                title: const Text('아이디 입력'),
                onTap: () => Navigator.pop(ctx, 'username'),
              ),
              if (item['identifierOnly'] != true)
                ListTile(
                  title: const Text('비밀번호 입력'),
                  subtitle: const Text('비밀번호 칸에서만 입력돼요.'),
                  onTap: () => Navigator.pop(ctx, 'password'),
                ),
            ],
          ),
        ),
      );
      if (!mounted || field == null) return;
    }
    widget.remote!.send({
      'op': 'fill',
      'origin': origin,
      'id': item['id'],
      'field': field,
    });
    Navigator.pop(context);
  }

  Future<void> remove(Json item) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('${item['label']} 삭제할까요?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('취소'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('삭제'),
          ),
        ],
      ),
    );
    if (ok == true) load({'op': 'delete', 'id': item['id']});
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Cloud Vault'),
      actions: [IconButton(onPressed: add, icon: const Icon(Icons.add))],
    ),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        const Icon(Icons.lock_outline_rounded, color: lilac, size: 42),
        const SizedBox(height: 14),
        Text(
          origin.isEmpty
              ? '사이트별로 로그인 세션과 값을 암호화해 보관해요.\n앱을 삭제하면 다시 찾을 수 없어요.'
              : '$origin\n이 사이트에만 저장한 정보를 사용할 수 있어요.',
          textAlign: TextAlign.center,
          style: const TextStyle(color: muted, height: 1.6),
        ),
        const SizedBox(height: 24),
        if (origin.isNotEmpty)
          FilledButton.tonalIcon(
            onPressed: () {
              widget.remote!.send({'op': 'saveSession', 'origin': origin});
              Navigator.pop(context);
            },
            icon: const Icon(Icons.key),
            label: const Text('현재 로그인 세션 저장'),
          ),
        const SizedBox(height: 12),
        if (failed)
          TextButton(
            onPressed: () => load(),
            child: const Text('오류가 발생했어요. 다시 불러오기'),
          )
        else if (items == null)
          const Center(child: CircularProgressIndicator())
        else if (items!.isEmpty)
          const Padding(
            padding: EdgeInsets.all(32),
            child: Center(
              child: Text('저장된 항목이 없어요.', style: TextStyle(color: muted)),
            ),
          )
        else
          for (final i in items!)
            Card(
              color: surface,
              child: ListTile(
                leading: Icon(
                  i['kind'] == 'login'
                      ? Icons.key
                      : i['kind'] == 'value'
                      ? Icons.password
                      : Icons.public,
                ),
                title: Text(i['label']),
                subtitle: Text(
                  origin.isEmpty
                      ? i['origin']
                      : i['purpose'] != null
                      ? '보안 입력 카드에서 사용'
                      : i['kind'] == 'login'
                      ? i['identifierOnly'] == true
                            ? '계정 입력'
                            : '아이디 또는 비밀번호 입력'
                      : i['kind'] == 'value'
                      ? '선택한 칸에 입력'
                      : '세션 복원',
                ),
                onTap: origin.isEmpty ? null : () => fill(i),
                trailing: IconButton(
                  onPressed: () => remove(i),
                  icon: const Icon(Icons.delete_outline),
                ),
              ),
            ),
        OutlinedButton.icon(
          onPressed: () async {
            if (await addConnection(
                  context,
                  widget.api,
                  origin: origin.isEmpty ? null : origin,
                ) &&
                mounted) {
              await load();
            }
          },
          icon: const Icon(Icons.key),
          label: const Text('로그인 정보 저장'),
        ),
        OutlinedButton.icon(
          onPressed: add,
          icon: const Icon(Icons.add),
          label: const Text('값 추가'),
        ),
      ],
    ),
  );
}
