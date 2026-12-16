import 'dart:async';
import 'dart:convert';

import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'style.dart';
import 'api.dart';
import 'browser.dart';
import 'discover.dart';
import 'connections.dart';
import 'call_screen.dart';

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
  const Chat(this.api, {super.key});
  final Api api;
  @override
  State<Chat> createState() => _ChatState();
}

class _ChatState extends State<Chat> {
  Api get api => widget.api;
  final scaffold = GlobalKey<ScaffoldState>();
  final input = TextEditingController(), scroll = ScrollController();
  final messages = <Json>[];
  bool busy = false;
  Remote? remote;
  int preview = -1;
  @override
  void initState() {
    super.initState();
    final history = api.prefs.getString('chat');
    if (history != null) {
      messages.addAll((jsonDecode(history) as List).cast<Json>());
    }
  }

  @override
  void dispose() {
    remote?.dispose();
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

  void add(bool user, String text, {List? sources}) {
    if (!mounted || text.trim().isEmpty) return;
    setState(
      () => messages.add({
        'role': user ? 'user' : 'assistant',
        'content': text,
        'sources': ?sources,
        'time': DateTime.now().millisecondsSinceEpoch,
      }),
    );
    api.prefs.setString(
      'chat',
      jsonEncode(
        messages.skip(messages.length > 80 ? messages.length - 80 : 0).toList(),
      ),
    );
    bottom();
  }

  Future<void> submit(String text) async {
    if (busy || text.trim().isEmpty) return;
    input.clear();
    FocusScope.of(context).unfocus();
    busy = true;
    HapticFeedback.lightImpact();
    add(true, text.trim());
    try {
      final body = {
        'messages': messages.reversed
            .take(10)
            .toList()
            .reversed
            .map((m) => {'role': m['role'], 'content': m['content']})
            .toList(),
      };
      var res = await api.post('/chat', body);
      if (!mounted) return;
      if (res['task'] != null) {
        remote?.stop();
        final r = Remote(api);
        setState(() {
          remote = r;
          preview = messages.length - 1;
        });
        bottom();
        r.start(res['task']);
        final obs = await r.result.future.timeout(
          const Duration(seconds: 40),
          onTimeout: () => '',
        );
        if (!mounted) return;
        if (obs.isEmpty) {
          r.stop();
          add(false, '브라우저에서 결과를 읽지 못했어요. 다른 검색어나 주소로 다시 시도해 주세요.');
          return;
        }
        res = await api.post('/chat', {...body, 'observation': obs});
      }
      add(false, res['text'], sources: res['sources']);
    } on DeviceDenied {
      add(false, '등록된 기기만 사용할 수 있어요. 햄치 프로필에서 기기 공개키를 복사해 등록해 주세요.');
    } catch (_) {
      add(false, '연결하지 못했어요. 잠시 후 다시 보내 주세요.');
    } finally {
      if (mounted) setState(() => busy = false);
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

  void openConnections() => push(
    Connectors(api, (url) async {
      await push(BrowserView(api, initialUrl: url));
    }),
  );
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
  void tools() => showModalBottomSheet(
    context: context,
    showDragHandle: true,
    builder: (_) => SafeArea(
      child: Column(mainAxisSize: MainAxisSize.min, children: links()),
    ),
  );
  List<Widget> links() => [
    for (final row in <(IconData, String, VoidCallback)>[
      (CupertinoIcons.compass, '둘러보기', explore),
      (CupertinoIcons.globe, '클라우드 브라우저', () => push(BrowserView(api))),
      (CupertinoIcons.link, '커넥터', () => openConnections()),
      (CupertinoIcons.lock, 'Cloud Vault', () => push(VaultView(api))),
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
  Widget message(String text, bool mine, {Widget? child}) => Align(
    alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
    child: Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 12),
      constraints: BoxConstraints(
        maxWidth: MediaQuery.sizeOf(context).width * .82,
      ),
      decoration: BoxDecoration(
        color: mine ? purple : bubble,
        borderRadius: BorderRadius.only(
          topLeft: const Radius.circular(22),
          topRight: const Radius.circular(22),
          bottomLeft: Radius.circular(mine ? 22 : 7),
          bottomRight: Radius.circular(mine ? 7 : 22),
        ),
      ),
      child:
          child ??
          SelectableText(
            text,
            style: const TextStyle(
              color: Color(0xfff7f7fc),
              fontSize: 16,
              height: 1.46,
              letterSpacing: -.25,
            ),
          ),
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
  Widget browserCard(Remote r) => ListenableBuilder(
    listenable: r,
    builder: (_, _) => Align(
      alignment: Alignment.centerLeft,
      child: GestureDetector(
        onTap: () => push(
          BrowserView(api, remote: r.ended && r.frame == null ? null : r),
        ),
        child: Container(
          width: 218,
          margin: const EdgeInsets.only(top: 12),
          decoration: pill(surface, 20),
          clipBehavior: Clip.antiAlias,
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.all(12),
                child: Row(
                  children: [
                    const Icon(CupertinoIcons.globe, size: 19, color: lilac),
                    const SizedBox(width: 9),
                    Expanded(child: Text(r.status, style: bold)),
                    const Icon(Icons.open_in_full, size: 16),
                  ],
                ),
              ),
              if (r.frame != null)
                Screen(r)
              else if (r.ended)
                const Padding(
                  padding: EdgeInsets.all(12),
                  child: Text("다시 열려면 여기를 탭하세요."),
                )
              else
                const LinearProgressIndicator(color: lilac),
            ],
          ),
        ),
      ),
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
              tools,
              '도구',
              size: 40,
              fill: Colors.transparent,
            ),
            Expanded(
              child: TextField(
                controller: input,
                minLines: 1,
                maxLines: 4,
                textInputAction: TextInputAction.send,
                onSubmitted: submit,
                decoration: const InputDecoration(
                  hintText: '메시지 보내기',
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
                child: v.text.trim().isEmpty
                    ? Round(
                        isApple(context)
                            ? CupertinoIcons.phone
                            : Icons.call_rounded,
                        busy ? null : () => push(VoiceView(api, add)),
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
                        busy ? null : () => submit(v.text),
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
                              '안녕하세요, 햄치예요! 🐹\n오늘은 어떤 일을 도와드릴까요?',
                              false,
                            ),
                          ),
                        ],
                        if (messages.isEmpty) Arrive(starters()),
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
                            message(m['content'], m['role'] == 'user'),
                            key: ValueKey(i),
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
                                      onPressed: () => push(
                                        BrowserView(
                                          api,
                                          initialUrl: cite['url'],
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                          if (i == preview && remote != null)
                            browserCard(remote!),
                        ],
                        if (busy)
                          Arrive(
                            message('', false, child: const Dots()),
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
          composer(),
        ],
      ),
    ),
  );
}
