import 'package:flutter/material.dart';
import 'api.dart';
import 'style.dart';

const labels = {'login': '사이트 로그인', 'api': 'API', 'mcp': 'MCP'};
Future<bool> addConnection(
  BuildContext context,
  Api api, {
  String? origin,
}) async {
  return await Navigator.push<bool>(
        context,
        MaterialPageRoute(builder: (_) => _Editor(api, origin)),
      ) ??
      false;
}

class _Editor extends StatefulWidget {
  const _Editor(this.api, this.origin);
  final Api api;
  final String? origin;
  @override
  State<_Editor> createState() => _EditorState();
}

class _EditorState extends State<_Editor> {
  String kind = 'login';
  late final site = TextEditingController(text: widget.origin);
  final label = TextEditingController(),
      user = TextEditingController(),
      secret = TextEditingController();
  bool saving = false;
  @override
  void dispose() {
    for (final c in [site, label, user, secret]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> save() async {
    final raw = site.text.trim();
    final uri = Uri.tryParse(raw.contains('://') ? raw : 'https://$raw');
    final account = user.text.trim();
    if (uri == null ||
        uri.scheme != 'https' ||
        !uri.host.contains('.') ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment) {
      toast(context, '쿼리와 인증 정보가 없는 HTTPS 주소를 입력해 주세요.');
      return;
    }
    if (secret.text.trim().isEmpty ||
        kind == 'login' && account.isEmpty ||
        label.text.trim().isEmpty) {
      toast(context, '모든 항목을 입력해 주세요.');
      return;
    }
    setState(() => saving = true);
    try {
      await widget.api.post('/connections', {
        'op': 'save',
        'kind': kind,
        'label': label.text.trim(),
        'username': account,
        'secret': secret.text,
        'endpoint': uri.toString(),
      });
      if (mounted) Navigator.pop(context, true);
    } catch (_) {
      if (mounted) {
        toast(context, '저장하지 못했어요. 기기 등록과 주소를 확인해 주세요.');
        setState(() => saving = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    Widget field(
      String title,
      TextEditingController controller, {
      bool hidden = false,
      bool lock = false,
    }) => Padding(
      padding: const EdgeInsets.only(top: 14),
      child: TextField(
        controller: controller,
        readOnly: lock,
        obscureText: hidden,
        autocorrect: false,
        enableSuggestions: false,
        maxLength: controller == label ? 48 : null,
        decoration: InputDecoration(
          counterText: '',
          labelText: title,
          filled: true,
          fillColor: surface,
          border: OutlineInputBorder(
            borderSide: BorderSide.none,
            borderRadius: BorderRadius.circular(16),
          ),
        ),
      ),
    );
    return Scaffold(
      appBar: AppBar(title: const Text('커넥터 추가')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(18),
          children: [
            if (widget.origin == null)
              SegmentedButton<String>(
                showSelectedIcon: false,
                segments: [
                  for (final e in labels.entries)
                    ButtonSegment(value: e.key, label: Text(e.value)),
                ],
                selected: {kind},
                onSelectionChanged: (v) => setState(() {
                  kind = v.first;
                  secret.clear();
                  user.clear();
                  site.clear();
                }),
              ),
            field('표시 이름', label),
            field(
              kind == 'login'
                  ? '사이트 주소'
                  : kind == 'api'
                  ? '계정 조회용 HTTPS 주소 (GET)'
                  : 'HTTPS MCP 주소',
              site,
              lock: widget.origin != null,
            ),
            if (kind == 'login') field('아이디 또는 이메일', user),
            field(kind == 'login' ? '비밀번호' : 'Bearer 토큰', secret, hidden: true),
            const SizedBox(height: 18),
            Text(
              kind == 'login'
                  ? '해당 사이트에서 자물쇠를 누르면 아이디와 비밀번호를 입력할 수 있어요.'
                  : '연결 확인을 누르면 지정한 주소로만 토큰을 보내요.',
              style: const TextStyle(color: muted, height: 1.5),
            ),
            const SizedBox(height: 10),
            const Text(
              '같은 주소와 유형, 이름으로 저장하면 기존 항목을 교체해요.',
              style: TextStyle(color: muted, fontSize: 13),
            ),
            const SizedBox(height: 24),
            FilledButton(
              onPressed: saving ? null : save,
              child: Text(saving ? '저장 중…' : 'Cloud Vault에 저장'),
            ),
          ],
        ),
      ),
    );
  }
}

class Connectors extends StatefulWidget {
  const Connectors(this.api, this.open, {super.key});
  final Api api;
  final Future<void> Function(String) open;
  @override
  State<Connectors> createState() => _ConnectorsState();
}

class _ConnectorsState extends State<Connectors> {
  List<Json>? rows;
  String query = '';
  bool failed = false;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([Json data = const {'op': 'list'}]) async {
    try {
      final r = await widget.api.post('/connections', data);
      if (mounted) {
        setState(() {
          rows = (r['items'] as List).cast<Json>();
          failed = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  Future<void> add() async {
    if (await addConnection(context, widget.api) && mounted) await load();
  }

  Future<void> use(Json item) async {
    if (item['kind'] == 'login') {
      await widget.open(item['endpoint']);
      if (mounted) await load();
      return;
    }
    try {
      final r = await widget.api.post('/connections', {
        'op': 'check',
        'id': item['id'],
      });
      if (mounted) {
        toast(context, r['ok'] ? '서비스가 정상 응답했어요.' : '주소와 토큰을 확인해 주세요.');
      }
    } catch (_) {
      if (mounted) toast(context, '연결을 확인하지 못했어요.');
    }
  }

  Future<void> remove(Json item) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('${item['label']} 연결을 삭제할까요?'),
        content: const Text('Cloud Vault에 저장한 인증 정보도 삭제돼요.'),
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
    if (ok == true) await load({'op': 'delete', 'id': item['id']});
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('커넥터'),
      actions: [
        IconButton(onPressed: add, tooltip: '추가', icon: const Icon(Icons.add)),
      ],
    ),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        if (failed)
          TextButton(
            onPressed: () => load(),
            child: const Text('연결을 확인하고 다시 시도'),
          )
        else if (rows == null)
          const Center(child: CircularProgressIndicator())
        else if (rows!.isEmpty) ...[
          const SizedBox(height: 72),
          const Center(
            child: PlatformSurface(
              radius: 48,
              child: Padding(
                padding: EdgeInsets.all(22),
                child: Icon(Icons.link_rounded, color: lilac, size: 38),
              ),
            ),
          ),
          const SizedBox(height: 24),
          const Center(
            child: Text(
              '저장된 커넥터가 없어요',
              style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
            ),
          ),
          const SizedBox(height: 10),
          const Text(
            '사이트 로그인이나 API·MCP 인증 정보를\n저장하면 여기에 표시돼요.',
            style: TextStyle(color: muted, height: 1.55),
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 24),
          Center(
            child: FilledButton.icon(
              onPressed: add,
              icon: const Icon(Icons.add),
              label: const Text('커넥터 추가'),
            ),
          ),
        ] else ...[
          TextField(
            onChanged: (v) => setState(() => query = v.toLowerCase()),
            decoration: const InputDecoration(
              hintText: '이름 또는 사이트 검색',
              prefixIcon: Icon(Icons.search),
            ),
          ),
          const SizedBox(height: 20),
          Text('저장됨  ${rows!.length}', style: bold),
          for (final item in rows!.where(
            (e) => '${e['label']} ${e['origin']}'.toLowerCase().contains(query),
          ))
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(
                item['kind'] == 'login' ? Icons.key : Icons.hub_outlined,
                color: lilac,
              ),
              title: Text(item['label']),
              subtitle: Text(
                '${labels[item['kind']]} · ${Uri.parse(item['origin']).host}',
              ),
              trailing: IconButton(
                onPressed: () => remove(item),
                icon: const Icon(Icons.delete_outline),
              ),
              onTap: () => use(item),
            ),
          const Text(
            '사이트는 탭해서 열고, API와 MCP는 탭해서 연결을 확인하세요.',
            style: TextStyle(color: muted, fontSize: 13),
          ),
        ],
      ],
    ),
  );
}
