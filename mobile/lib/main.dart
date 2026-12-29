import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;

import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:image_picker/image_picker.dart';
import 'chat_attachments.dart';
import 'style.dart';
import 'api.dart';
import 'play_enrollment.dart';
import 'browser.dart';
import 'discover.dart';
import 'connections.dart';
import 'skills.dart';
import 'mentions.dart';
import 'call_screen.dart';
import 'call_tools.dart';
import 'call_history.dart';
import 'settings.dart';
import 'shell.dart';
import 'jobs.dart';
import 'schedules.dart';
import 'task_notifications.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final api = await Api.init();
  runApp(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      title: '햄치',
      theme: ThemeData(
        brightness: Brightness.dark,
        scaffoldBackgroundColor: bg,
        colorScheme: ColorScheme.fromSeed(
          seedColor: purple,
          brightness: Brightness.dark,
          surface: surface,
        ),
        appBarTheme: const AppBarTheme(
          backgroundColor: bg,
          centerTitle: true,
          titleTextStyle: TextStyle(
            color: Colors.white,
            fontWeight: FontWeight.w700,
            fontSize: 17,
          ),
        ),
        inputDecorationTheme: const InputDecorationTheme(
          border: InputBorder.none,
          hintStyle: TextStyle(color: muted),
        ),
      ),
      home: Chat(api),
    ),
  );
}

class Chat extends StatefulWidget {
  const Chat(this.api, {this.pickPhoto = pickChatPhoto, super.key});
  final Future<Uint8List?> Function(ImageSource) pickPhoto;
  final Api api;
  @override
  State<Chat> createState() => ChatState();
}

class ChatState extends State<Chat> {
  Api get api => widget.api;
  final scaffold = GlobalKey<ScaffoldState>();
  final composerFocus = FocusNode();
  final input = TextEditingController(), scroll = ScrollController();
  final messages = <Json>[];
  bool busy = false;
  bool picking = false;
  Uint8List? photo;
  final draft = ValueNotifier('');
  Timer? _paint;
  int? _streamedTurn;

  void _stopDraft() {
    _paint?.cancel();
    _paint = null;
    draft.value = '';
  }

  late final browsers = BrowserTabs(api);
  final shells = ShellHub();
  late final jobs = JobBoard(
    api,
    awaiting: pendingJobs,
    onAnswers: receiveAnswers,
    onLink: openSource,
  );
  late final AppLifecycleListener lifecycle;
  List<String> pendingJobs() => [
    for (final m in messages)
      if (m['job'] is String &&
          m['answer'] == null &&
          !const {
            'failed',
            'cancelled',
          }.contains(jobs.items[m['job']]?['status']))
        m['job'] as String,
  ];

  void receiveAnswers(Map<String, String> answers) {
    if (!mounted) return;
    setState(() {
      for (final m in messages) {
        final answer = answers[m['job']];
        if (answer != null && m['answer'] == null) {
          m['answer'] = answer;
          m['answeredAt'] = DateTime.now().millisecondsSinceEpoch;
        }
      }
    });
    api.prefs.setString('chat', jsonEncode(messages));
    if (!busy) api.memory.schedule(messages);
  }

  Json? _notificationTarget;

  void showTaskResult(String id) {
    if (!mounted) return;
    _notificationTarget = messages.where((m) => m['job'] == id).firstOrNull;
    if (_notificationTarget == null) return;
    // A tap may arrive before the first poll, or while an older poll is in flight.
    _revealResult();
    unawaited(jobs.refresh());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Leave an active call or unfinished edit intact and reveal on return.
    if (ModalRoute.isCurrentOf(context) == true) _revealResult();
  }

  void _revealResult() {
    final target = _notificationTarget;
    if (target == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted ||
          !identical(_notificationTarget, target) ||
          ModalRoute.isCurrentOf(context) != true ||
          !scroll.hasClients) {
        return;
      }
      final status = jobs.items[target['job']]?['status'];
      if (target['answer'] == null &&
          status != 'failed' &&
          status != 'cancelled' &&
          !jobs.offline) {
        return;
      }
      _notificationTarget = null;
      final row = GlobalObjectKey(target).currentContext?.findRenderObject();
      final viewport = _viewport.currentContext?.findRenderObject();
      if (row is! RenderBox || viewport is! RenderBox) return;
      // The chat scrolls in reverse. Keep the task and first line below the floating avatar.
      final top = row.localToGlobal(Offset.zero, ancestor: viewport).dy;
      final position = scroll.position;
      final offset = (scroll.offset + 112 - top).clamp(
        position.minScrollExtent,
        position.maxScrollExtent,
      );
      scroll.animateTo(
        offset,
        duration: const Duration(milliseconds: 330),
        curve: Curves.easeOutCubic,
      );
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  final _viewport = GlobalKey();
  TaskNotifications? notifications;
  @override
  void initState() {
    super.initState();
    if (Platform.isAndroid) {
      unawaited(loadPhoto(recoverChatPhoto));
      unawaited(
        api.ensureRegistered().catchError((_) {
          if (mounted) toast(context, PlayVerificationFailed.message);
        }),
      );
    }
    final history = api.prefs.getString('chat');
    if (history != null) {
      messages.addAll((jsonDecode(history) as List).cast<Json>());
    }
    api.memory.schedule(messages);
    jobs.addListener(_revealResult);
    if (Platform.isAndroid) {
      notifications = TaskNotifications(api, showTaskResult);
      unawaited(notifications!.start());
    }
    lifecycle = AppLifecycleListener(
      onResume: () {
        if (pendingJobs().isNotEmpty) jobs.refresh();
        if (!busy) api.memory.schedule(messages);
      },
    );
    if (messages.any((m) => m['job'] != null)) jobs.refresh();
  }

  @override
  void dispose() {
    lifecycle.dispose();
    _paint?.cancel();
    draft.dispose();
    notifications?.dispose();
    jobs.dispose();
    shells.dispose();
    browsers.dispose();
    composerFocus.dispose();
    input.dispose();
    scroll.dispose();
    super.dispose();
  }

  void bottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (scroll.hasClients) {
        scroll.animateTo(
          0,
          duration: const Duration(milliseconds: 320),
          curve: Curves.easeOut,
        );
      }
    });
  }

  void add(
    bool user,
    String text, {
    List? sources,
    Json? skillAction,
    String? skillName,
    int? turn,
    int? tokens,
    bool external = false,
  }) {
    if (!mounted || text.trim().isEmpty) return;
    append({
      'role': user ? 'user' : 'assistant',
      'content': text,
      'sources': ?sources,
      'skillAction': ?skillAction,
      'skillName': ?skillName,
      'turn': ?turn,
      'tokens': ?tokens,
      if (external) 'external': true,
      'time': DateTime.now().millisecondsSinceEpoch,
    });
  }

  void trackJob(String id, {bool fromCall = false, String? skillName}) {
    if (!mounted) return;
    unawaited(notifications?.sync(newTask: true));
    append({
      'job': id,
      'skillName': ?skillName,
      if (fromCall) 'fromCall': true,
      'time': DateTime.now().millisecondsSinceEpoch,
    });
    jobs.track(id);
  }

  Future<void> openCall() async {
    final session = CallSession();
    await push(
      VoiceView(
        api,
        session,
        CallTools(
          api,
          shells,
          jobs,
          (id) => trackJob(id, fromCall: true),
          tabs: browsers,
          tableColumns: replyColumns(context),
        ),
      ),
    );
    session.finish();
    if (!session.connected || !mounted) return;
    try {
      await CallArchive(api.prefs, api.owner).save(session);
      if (mounted) {
        append(session.summary);
        if (!busy) api.memory.schedule(messages);
      }
    } catch (_) {
      if (mounted) toast(context, '통화 기록을 저장하지 못했어요.');
    }
  }

  void append(Json entry) {
    setState(() {
      messages.add(entry);
      if (messages.length > 80) {
        messages.removeAt(0);
      }
    });
    api.prefs.setString('chat', jsonEncode(messages));
    bottom();
  }

  Future<void> submit(String text) async {
    final attachment = photo;
    if (busy ||
        picking ||
        browsers.active?.credential != null ||
        (text.trim().isEmpty && attachment == null)) {
      return;
    }
    if (attachment != null && RegExp(r'(?:^|\s)@\S').hasMatch(text)) {
      toast(context, '사진과 @멘션은 따로 보내 주세요.');
      return;
    }
    photo = null;
    input.clear();
    FocusScope.of(context).unfocus();
    busy = true;
    HapticFeedback.lightImpact();
    final turn = DateTime.now().millisecondsSinceEpoch;
    final caption = text.trim();
    add(
      true,
      attachment == null
          ? caption
          : caption.isEmpty
          ? '📷 사진'
          : '📷 $caption',
      turn: turn,
    );
    try {
      await api.memory.beforeTurn();
      if (!mounted) return;
      final body = {
        ...api.memory.request(messages),
        'agent': true,
        'operationId': 'chat-$turn',
        'zone': 'Asia/Seoul',
        if (attachment != null) 'photo': base64Encode(attachment),
        'tableColumns': replyColumns(context),
      };
      final partial = StringBuffer();
      void receive(String delta) {
        if (!mounted) return;
        partial.write(delta);
        // Limit Markdown layout to the active bubble, at most once per frame group.
        if (draft.value.isEmpty) {
          draft.value = partial.toString();
        } else {
          _paint ??= Timer(const Duration(milliseconds: 50), () {
            _paint = null;
            if (mounted) draft.value = partial.toString();
          });
        }
      }

      var res = await api.chat(body, receive);
      if (!mounted) return;
      if (res['job'] case final String id) {
        messages.last.remove('turn');
        trackJob(id, skillName: res['skillName']);
        return;
      }
      if (res['task'] != null) {
        final task = res['task'] as Json;
        final r = browsers.open(task: task, newTab: task['newTab'] == true);
        bottom();
        final obs = await r.navigate(task);
        if (!mounted || r.privatePage) return;
        if (obs.isEmpty) {
          add(false, '브라우저에서 결과를 읽지 못했어요. 다른 검색어나 주소로 다시 시도해 주세요.');
          return;
        }
        res = await api.chat({
          ...body,
          'observation': obs,
          'skillName': ?res['skillName'],
        }, receive);
        if (!mounted) return;
      }
      if (res['mode'] == 'skill' && res['action'] is Json) {
        final action = res['action'] as Json;
        messages.last.remove('turn');
        add(false, res['text'], external: true, skillAction: action);
        if (ModalRoute.of(context)?.isCurrent == true) {
          unawaited(openSkills(action));
        }
        return;
      }
      if (partial.isNotEmpty) _streamedTurn = turn;
      add(
        false,
        res['text'],
        sources: res['sources'],
        skillName: res['skillName'],
        turn: res['mode'] == 'error' ? null : turn,
        tokens: res['contextTokens'],
        external: res['mode'] != 'answer',
      );
    } on PlayVerificationFailed {
      add(false, PlayVerificationFailed.message);
    } on DeviceDenied {
      add(false, '등록된 기기만 사용할 수 있어요. 햄치 프로필에서 기기 공개키를 복사해 등록해 주세요.');
    } catch (_) {
      add(false, '연결하지 못했어요. 잠시 후 다시 보내 주세요.');
    } finally {
      if (mounted) {
        _stopDraft();
        api.memory.schedule(messages);
        setState(() => busy = false);
      }
    }
  }

  Future<T?> push<T>(Widget page) =>
      Navigator.push<T>(context, MaterialPageRoute(builder: (_) => page));
  Future<void> explore() async {
    final prompt = await push<String>(const Explore());
    if (prompt != null && mounted) {
      input.text = prompt;
      input.selection = TextSelection.collapsed(offset: prompt.length);
    }
  }

  Future<void> openSource(String link) async {
    final uri = Uri.tryParse(link);
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty) {
      toast(context, '안전한 HTTPS 링크만 열 수 있어요.');
      return;
    }
    try {
      if (await launchUrl(uri, mode: LaunchMode.externalApplication)) return;
    } on PlatformException {
      // The system may have no handler for this link.
    }
    if (mounted) toast(context, '기본 브라우저에서 링크를 열지 못했어요.');
  }

  Future<void> openBrowser([String? url]) async {
    final tab = browsers.open(url: url);
    await push(BrowserView(api, remote: tab));
    if (mounted) bottom();
  }

  void useMention(String name) {
    if (!mounted) return;
    final next = '@$name ${input.text}';
    input.value = TextEditingValue(
      text: next,
      selection: TextSelection.collapsed(offset: next.length),
    );
  }

  Future<void> openSkills([Json? action]) async {
    final selected = await push<String>(SkillsPage(api, action: action));
    if (selected != null) useMention(selected);
  }

  void openConnections() =>
      push(Connectors(api, openBrowser, onSkill: useMention));
  void profile() => showModalBottomSheet(
    context: context,
    showDragHandle: true,
    builder: (_) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Ham(size: 86),
          const SizedBox(height: 12),
          const Text(
            '햄치',
            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 16),
          ListTile(
            leading: const Icon(Icons.extension_outlined),
            title: const Text('커넥터'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () {
              Navigator.pop(context);
              openConnections();
            },
          ),
          ListTile(
            leading: const Icon(CupertinoIcons.lock),
            title: const Text('Cloud Vault'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () {
              Navigator.pop(context);
              push(VaultView(api));
            },
          ),
          ListTile(
            leading: const Icon(Icons.phonelink_lock_rounded),
            title: const Text('기기 공개키 복사'),
            trailing: const Icon(Icons.copy, size: 20),
            onTap: () async {
              await Clipboard.setData(
                ClipboardData(text: api.signer.publicKey),
              );
              if (!mounted) return;
              Navigator.pop(context);
              toast(context, '등록용 공개키를 복사했어요.');
            },
          ),
          const SizedBox(height: 16),
        ],
      ),
    ),
  );
  Future<void> loadPhoto(Future<Uint8List?> Function() load) async {
    setState(() => picking = true);
    try {
      final selected = await load();
      if (selected != null && mounted) setState(() => photo = selected);
    } on PlatformException catch (error) {
      if (!mounted) return;
      toast(
        context,
        error.code.contains('access')
            ? '설정에서 카메라 또는 사진 접근을 허용해 주세요.'
            : '사진을 가져오지 못했어요. 다시 시도해 주세요.',
      );
    } catch (_) {
      if (mounted) toast(context, '사진을 읽지 못했어요. 다른 사진을 선택해 주세요.');
    } finally {
      if (mounted) setState(() => picking = false);
    }
  }

  Future<void> attach() async {
    composerFocus.unfocus();
    final action = await chooseAttachment(context);
    if (!mounted || action == null) return;
    if (action == ChatAttachment.connector) {
      if (photo != null) {
        toast(context, '사진을 보내거나 삭제한 뒤 커넥터를 추가해 주세요.');
        return;
      }
      final name = await pickConnector(context, api);
      if (!mounted || name == null) return;
      useMention(name);
      composerFocus.requestFocus();
      return;
    }
    final source = action == ChatAttachment.camera
        ? ImageSource.camera
        : ImageSource.gallery;
    await loadPhoto(() => widget.pickPhoto(source));
  }

  List<Widget> links() => [
    for (final row in <(IconData, String, VoidCallback)>[
      (CupertinoIcons.compass, '둘러보기', explore),
      (CupertinoIcons.globe, '클라우드 브라우저', () => openBrowser()),
      (
        CupertinoIcons.chevron_left_slash_chevron_right,
        '인스턴트 셸',
        () => push(ShellPage(api, shells)),
      ),
      (CupertinoIcons.layers, '작업 기록', () => push(JobArchive(jobs))),
      (CupertinoIcons.clock, '예약 작업', () => push(SchedulesPage(api))),
      (CupertinoIcons.link, '커넥터', () => openConnections()),
      (CupertinoIcons.sparkles, '스킬', () => openSkills()),
      (CupertinoIcons.lock, 'Cloud Vault', () => push(VaultView(api))),
      (
        CupertinoIcons.settings,
        '설정',
        () => push(
          SettingsPage(
            api.memory,
            CallArchive(api.prefs, api.owner),
            notifications: notifications,
          ),
        ),
      ),
    ])
      ListTile(
        leading: Icon(row.$1),
        title: Text(row.$2, style: bold),
        onTap: () {
          Navigator.pop(context);
          row.$3();
        },
      ),
  ];
  Widget header() => SizedBox(
    height: 104,
    child: Stack(
      alignment: Alignment.topCenter,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 17, vertical: 6),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              PlatformSurface(
                child: Round(
                  isApple(context)
                      ? CupertinoIcons.line_horizontal_3
                      : Icons.menu_rounded,
                  () => scaffold.currentState!.openDrawer(),
                  '메뉴',
                  fill: Colors.transparent,
                ),
              ),
              PlatformSurface(
                child: TextButton(
                  onPressed: explore,
                  style: TextButton.styleFrom(
                    foregroundColor: Colors.white,
                    minimumSize: const Size(72, 42),
                  ),
                  child: const Text('둘러보기', style: bold),
                ),
              ),
            ],
          ),
        ),
        GestureDetector(
          onTap: profile,
          child: Column(
            children: [
              const Ham(),
              Transform.translate(
                offset: const Offset(0, -2),
                child: const PlatformSurface(
                  tint: bubble,
                  child: Padding(
                    padding: EdgeInsets.fromLTRB(13, 5, 13, 6),
                    child: Text('햄치', style: bold),
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    ),
  );
  Widget starters() => Container(
    margin: const EdgeInsets.only(top: 12, right: 27),
    padding: const EdgeInsets.fromLTRB(16, 18, 16, 3),
    decoration: pill(surface, 22),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          '햄치의 추천',
          style: TextStyle(
            color: muted,
            fontWeight: FontWeight.w600,
            fontSize: 13,
          ),
        ),
        const SizedBox(height: 6),
        for (final item in [
          ('🌙', '달의 비밀 검색하기', 0),
          ('🗼', '도쿄 하루 코스 짜기', 1),
          ('🍳', '냉장고 속 재료로 한 끼', 3),
        ])
          InkWell(
            onTap: () => submit(ideas[item.$3].$5),
            child: Container(
              height: 56,
              decoration: BoxDecoration(
                border: item.$3 == 3
                    ? null
                    : const Border(bottom: BorderSide(color: Colors.white10)),
              ),
              child: Row(
                children: [
                  Text(item.$1, style: const TextStyle(fontSize: 22)),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      item.$2,
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  const Icon(
                    CupertinoIcons.arrow_up_right,
                    size: 17,
                    color: muted,
                  ),
                ],
              ),
            ),
          ),
      ],
    ),
  );
  Widget composer() => Padding(
    padding: const EdgeInsets.fromLTRB(16, 8, 16, 10),
    child: PlatformSurface(
      radius: 22,
      child: Padding(
        padding: const EdgeInsets.all(7),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Round(
              isApple(context)
                  ? CupertinoIcons.plus
                  : Icons.add_circle_outline_rounded,
              picking ? null : attach,
              '사진 또는 커넥터 추가',
              size: 40,
              fill: Colors.transparent,
            ),
            Expanded(
              child: TextField(
                controller: input,
                focusNode: composerFocus,
                minLines: 1,
                maxLines: 4,
                textInputAction: TextInputAction.send,
                onSubmitted: submit,
                decoration: const InputDecoration(
                  hintText: '메시지 보내기 · @',
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  isDense: true,
                  contentPadding: EdgeInsets.symmetric(
                    horizontal: 6,
                    vertical: 10,
                  ),
                ),
              ),
            ),
            ValueListenableBuilder(
              valueListenable: input,
              builder: (_, v, _) => AnimatedSwitcher(
                duration: const Duration(milliseconds: 200),
                child: v.text.trim().isEmpty && photo == null
                    ? Round(
                        isApple(context)
                            ? CupertinoIcons.phone
                            : Icons.call_rounded,
                        busy ? null : openCall,
                        '음성 대화',
                        key: const ValueKey('phone'),
                        size: 40,
                        fill: isApple(context) ? Colors.white : lilac,
                        ink: bg,
                      )
                    : Round(
                        isApple(context)
                            ? Icons.arrow_upward_rounded
                            : Icons.send_rounded,
                        busy || picking ? null : () => submit(input.text),
                        '보내기',
                        key: const ValueKey('send'),
                        size: 40,
                        fill: purple,
                      ),
              ),
            ),
          ],
        ),
      ),
    ),
  );
  @override
  Widget build(BuildContext context) => Scaffold(
    key: scaffold,
    drawer: Drawer(
      width: 295,
      backgroundColor: surface,
      child: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(14),
          children: [
            const ListTile(
              leading: Ham(size: 44),
              title: Text(
                '햄치',
                style: TextStyle(fontSize: 21, fontWeight: FontWeight.w700),
              ),
            ),
            const SizedBox(height: 25),
            ListTile(
              shape: const StadiumBorder(),
              tileColor: Colors.white12,
              leading: const Icon(CupertinoIcons.chat_bubble),
              title: const Text('기본 채팅', style: bold),
              onTap: () => Navigator.pop(context),
            ),
            ...links(),
          ],
        ),
      ),
    ),
    body: SafeArea(
      child: Column(
        children: [
          Expanded(
            child: Stack(
              children: [
                Positioned.fill(
                  child: SingleChildScrollView(
                    key: _viewport,
                    controller: scroll,
                    reverse: true,
                    keyboardDismissBehavior:
                        ScrollViewKeyboardDismissBehavior.onDrag,
                    padding: const EdgeInsets.fromLTRB(19, 112, 19, 8),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (messages.length < 6) ...[
                          const Center(
                            child: Text(
                              '대화 시작',
                              style: TextStyle(color: muted, fontSize: 12),
                            ),
                          ),
                          Arrive(
                            message(
                              context,
                              '안녕하세요, 햄치예요! 🐹\n오늘은 어떤 일을 도와드릴까요?',
                              false,
                            ),
                          ),
                        ],
                        if (messages.isEmpty && photo == null)
                          Arrive(starters()),
                        for (final (i, m) in messages.indexed) ...[
                          if (i == 0 ||
                              m['time'] - messages[i - 1]['time'] > 1800000)
                            Padding(
                              padding: const EdgeInsets.only(top: 16),
                              child: Center(
                                child: Text(
                                  TimeOfDay.fromDateTime(
                                    DateTime.fromMillisecondsSinceEpoch(
                                      m['time'],
                                    ),
                                  ).format(context),
                                  style: const TextStyle(
                                    color: muted,
                                    fontSize: 12,
                                  ),
                                ),
                              ),
                            ),
                          Arrive(
                            m['job'] != null
                                ? JobRow(jobs, m['job'])
                                : m['call'] != null
                                ? CallRow(m)
                                : message(
                                    context,
                                    m['content'],
                                    m['role'] == 'user',
                                    onLink: openSource,
                                  ),
                            animate:
                                _streamedTurn == null ||
                                m['role'] != 'assistant' ||
                                m['turn'] != _streamedTurn,
                            key: m['job'] != null
                                ? GlobalObjectKey(m)
                                : ValueKey(i),
                          ),
                          if (m['skillAction'] case final Json action)
                            Align(
                              alignment: Alignment.centerLeft,
                              child: OutlinedButton.icon(
                                onPressed: () => openSkills(action),
                                icon: const Icon(Icons.auto_awesome, size: 16),
                                label: Text(skillActionLabel(action)),
                              ),
                            )
                          else if (m['skillName'] case final String name)
                            Align(
                              alignment: Alignment.centerLeft,
                              child: TextButton.icon(
                                onPressed: () =>
                                    openSkills({'op': 'manage', 'name': name}),
                                icon: const Icon(Icons.auto_awesome, size: 15),
                                label: Text(
                                  '@$name · 관리 및 개선',
                                  style: const TextStyle(fontSize: 13),
                                ),
                              ),
                            ),
                          if (m['job'] != null && m['answer'] == null)
                            ListenableBuilder(
                              listenable: jobs,
                              builder: (_, _) =>
                                  jobs.items[m['job']]?['approval'] == true
                                  ? TextButton.icon(
                                      onPressed: () =>
                                          jobs.open(context, m['job']),
                                      icon: const Icon(
                                        Icons.verified_user_outlined,
                                        size: 18,
                                      ),
                                      label: const Text('커넥터 요청 확인하기'),
                                    )
                                  : jobs.items[m['job']]?['status'] == 'running'
                                  ? const Padding(
                                      padding: EdgeInsets.fromLTRB(
                                        12,
                                        7,
                                        12,
                                        2,
                                      ),
                                      child: Text(
                                        '작업하는 동안 다른 이야기를 나누셔도 돼요.',
                                        style: TextStyle(
                                          color: muted,
                                          fontSize: 13,
                                          height: 1.4,
                                        ),
                                      ),
                                    )
                                  : const SizedBox.shrink(),
                            ),
                          if (m['job'] != null && m['answer'] is String)
                            Arrive(
                              message(
                                context,
                                m['answer'],
                                false,
                                onLink: openSource,
                              ),
                              key: ValueKey('answer-${m['job']}'),
                            ),
                          if (m['sources'] != null)
                            Padding(
                              padding: const EdgeInsets.only(top: 9),
                              child: Wrap(
                                spacing: 6,
                                runSpacing: 6,
                                children: [
                                  for (final cite in m['sources'])
                                    ActionChip(
                                      avatar: const Icon(
                                        Icons.link,
                                        size: 16,
                                        color: lilac,
                                      ),
                                      tooltip: cite['title'],
                                      label: Text(
                                        Uri.parse(cite['url']).host,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                      onPressed: () => openSource(cite['url']),
                                    ),
                                ],
                              ),
                            ),
                        ],
                        BrowserHistory(browsers, key: ObjectKey(browsers)),
                        if (busy)
                          Arrive(
                            ValueListenableBuilder<String>(
                              valueListenable: draft,
                              builder: (context, partial, _) => partial.isEmpty
                                  ? message(
                                      context,
                                      '',
                                      false,
                                      child: const Dots(),
                                    )
                                  : message(
                                      context,
                                      partial,
                                      false,
                                      onLink: openSource,
                                    ),
                            ),
                            key: const ValueKey('pending'),
                          ),
                      ],
                    ),
                  ),
                ),
                Positioned(
                  top: 0,
                  left: 0,
                  right: 0,
                  child: Container(
                    decoration: const BoxDecoration(
                      gradient: LinearGradient(
                        begin: Alignment.topCenter,
                        end: Alignment.bottomCenter,
                        stops: [0, .52, 1],
                        colors: [bg, Color(0xed101115), Color(0x00101115)],
                      ),
                    ),
                    child: header(),
                  ),
                ),
              ],
            ),
          ),
          ListenableBuilder(
            listenable: browsers,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (picking)
                  const LinearProgressIndicator()
                else if (photo case final bytes?)
                  PhotoPreview(bytes, () => setState(() => photo = null))
                else
                  MentionSuggestions(api, input, composerFocus),
                composer(),
              ],
            ),
            builder: (_, child) {
              final tab = browsers.active;
              if (tab == null) return child!;
              return ListenableBuilder(
                listenable: tab,
                child: child,
                builder: (_, composer) => tab.credential == null
                    ? composer!
                    : SafeArea(
                        top: false,
                        child: TextButton.icon(
                          onPressed: bottom,
                          icon: const Icon(Icons.shield_outlined, size: 18),
                          label: const Text('보안 입력 중에는 채팅 전송이 잠겨요'),
                        ),
                      ),
              );
            },
          ),
        ],
      ),
    ),
  );
}
