import 'package:flutter/material.dart';
import 'api.dart';
import 'package:url_launcher/url_launcher.dart';
import 'style.dart';
import 'poppy_auth.dart';
part 'provider_form.dart';
part 'poppy_form.dart';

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
  bool anonymous = false;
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
    if (!anonymous && secret.text.trim().isEmpty ||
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
        if (kind == 'login') 'username': account,
        if (!anonymous) 'secret': secret.text,
        if (anonymous) 'anonymous': true,
        if (kind != 'login') 'verify': true,
        'endpoint': uri.toString(),
      });
      if (mounted) Navigator.pop(context, true);
    } catch (_) {
      if (mounted) {
        toast(context, '연결하지 못했어요. 주소와 인증 정보, 접근 권한을 확인해 주세요.');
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
                    ButtonSegment(
                      value: e.key,
                      label: Text(e.key == 'login' ? '로그인' : e.value),
                    ),
                  const ButtonSegment(value: 'poppy', label: Text('Poppy')),
                ],
                selected: {kind},
                onSelectionChanged: saving
                    ? null
                    : (v) => setState(() {
                        kind = v.first;
                        anonymous = false;
                        secret.clear();
                        user.clear();
                        site.clear();
                      }),
              ),
            if (kind == 'poppy')
              _CompanyForm(
                widget.api,
                onBusy: (busy) => setState(() => saving = busy),
              )
            else ...[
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
              if (kind != 'login')
                SwitchListTile.adaptive(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('인증 없이 연결'),
                  value: anonymous,
                  onChanged: (v) => setState(() {
                    anonymous = v;
                    secret.clear();
                  }),
                ),
              if (!anonymous)
                field(
                  kind == 'login' ? '비밀번호' : 'Bearer 토큰',
                  secret,
                  hidden: true,
                ),
              const SizedBox(height: 18),
              Text(
                kind == 'login'
                    ? '해당 사이트에서 자물쇠를 누르면 아이디와 비밀번호를 입력할 수 있어요.'
                    : anonymous
                    ? '지정한 주소의 응답을 확인한 뒤 연결해요.'
                    : '지정한 주소에 토큰을 보내 연결을 확인해요. 인증 정보는 Cloud Vault에 따로 보관해요.',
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
                child: Text(
                  saving
                      ? '저장 중…'
                      : kind == 'login'
                      ? '로그인 정보 저장'
                      : '확인 후 연결',
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class Connectors extends StatefulWidget {
  const Connectors(this.api, this.open, {this.onSkill, super.key});
  final ValueChanged<String>? onSkill;
  final Api api;
  final Future<void> Function(String) open;
  @override
  State<Connectors> createState() => _ConnectorsState();
}

class _ConnectorsState extends State<Connectors> {
  List<Json>? rows;
  List<Json> catalog = [], skills = [], companies = [];
  String filter = '전체';
  String query = '';
  bool failed = false;
  String? connecting;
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
          catalog = ((r['providers'] as List?) ?? []).cast<Json>();
          skills = ((r['skills'] as List?) ?? []).cast<Json>();
          companies = ((r['companies'] as List?) ?? []).cast<Json>();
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
        toast(context, r['ok'] ? _searchStatus(r) : '주소와 토큰을 확인해 주세요.');
      }
    } catch (_) {
      if (mounted) toast(context, '연결을 확인하지 못했어요.');
    }
  }

  Future<void> recheck(Json company) async {
    await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) => Scaffold(
          appBar: AppBar(title: const Text('Poppy 기업 정보')),
          body: SafeArea(
            child: ListView(
              padding: const EdgeInsets.all(18),
              children: [_CompanyForm(widget.api, saved: company)],
            ),
          ),
        ),
      ),
    );
    if (mounted) await load();
  }

  Future<void> remove(Json item, {bool poppy = false}) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(poppy ? '저장한 기업을 삭제할까요?' : '${item['label']} 연결을 삭제할까요?'),
        content: Text(
          poppy
              ? item['domain']
              : item['protected'] == false
              ? '이 연결을 작업에 사용하지 않게 돼요.'
              : 'Cloud Vault에 저장한 인증 정보도 삭제돼요.',
        ),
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
    if (ok != true) return;
    if (!poppy) return load({'op': 'delete', 'id': item['id']});
    try {
      final response = await widget.api.post('/connections', {
        'op': 'poppy-delete',
        'id': item['id'],
      });
      if (mounted && response['status'] == 'disconnect-required') {
        toast(context, '계정 관리에서 로그인 취소 또는 연결 해제를 먼저 완료해 주세요.');
      }
      await load();
    } catch (_) {
      if (mounted) toast(context, '기업을 삭제하지 못했어요. 다시 시도해 주세요.');
    }
  }

  Future<void> manageGrant(Json company) async {
    await Navigator.push<void>(
      context,
      MaterialPageRoute(builder: (_) => PoppyAuth(widget.api, company)),
    );
    if (mounted) await load();
  }

  Widget savedCompany(Json item) {
    final grant = item['grant'] as Json?;
    final manage =
        hasGrant(grant) ||
        grant?['pendingRevocation'] == true ||
        grant?['status'] == 'pending';
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: const Icon(Icons.domain_outlined, color: lilac),
      title: Text(item['name'], maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text("${item['domain']} · ${grantLabel(grant)}"),
          if (manage || canSignIn(item))
            TextButton(
              onPressed: () => manageGrant(item),
              child: Text(manage ? '계정 관리' : '직접 로그인'),
            ),
        ],
      ),
      onTap: () => recheck(item),
      trailing: IconButton(
        tooltip: '기업 삭제',
        onPressed: () => remove(item, poppy: true),
        icon: const Icon(Icons.delete_outline),
      ),
    );
  }

  Future<void> details(Json p) async {
    if (connecting != null) return;
    if (p['mcp'] != null) setState(() => connecting = p['id']);
    try {
      if (await showProviderForm(context, widget.api, p) && mounted) {
        await load();
      }
    } finally {
      if (mounted) setState(() => connecting = null);
    }
  }

  Widget brand(Json p) {
    const brands = {
      'naver': 0xff38de81,
      'kakao': 0xffffdc36,
      'github': 0xffefeff4,
      'notion': 0xfff4f3ef,
      'slack': 0xffef9bd9,
      'gitlab': 0xffff9966,
    };
    final tint = Color(
      brands[p['id']] ??
          [
            0xff90baff,
            0xffd0afff,
            0xffffbb93,
            0xff81d6d0,
          ][p['label'].toString().codeUnitAt(0) % 4],
    );
    return Container(
      width: 42,
      height: 42,
      alignment: Alignment.center,
      decoration: pill(tint.withValues(alpha: .14), 14),
      child: Text(
        {'naver': 'N', 'kakao': 'K', 'github': 'GH'}[p['id']] ??
            p['label'].toString().characters.first,
        style: TextStyle(
          color: tint,
          fontWeight: FontWeight.w800,
          fontSize: 17,
        ),
      ),
    );
  }

  bool matches(String value) => value.toLowerCase().contains(query);
  @override
  Widget build(BuildContext context) {
    final presets = {for (final p in catalog) p['id']: p};
    final linked = {for (final r in rows ?? <Json>[]) r['provider']};
    final services = catalog
        .where((p) => p['mcp'] == null || !linked.contains(p['id']))
        .where(
          (p) =>
              (filter == '전체' || p['category'] == filter) &&
              matches("${p['label']} ${p['id']} ${p['detail']} ${p['web']}"),
        )
        .toList();
    final saved = companies
        .where(
          (c) => matches("${c['name']} ${c['domain']} ${c['source']} poppy"),
        )
        .toList();
    final connected = [...rows ?? [], ...skills].cast<Json>().where((r) {
      final provider = presets[r['provider']];
      return (filter == '전체' ||
              filter == '연결됨' ||
              provider?['category'] == filter) &&
          matches(
            "${r['label'] ?? r['name']} ${r['origin'] ?? ''} ${provider?['detail'] ?? ''}",
          );
    }).toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('커넥터'),
        actions: [
          TextButton.icon(
            onPressed: add,
            icon: const Icon(Icons.add, size: 19),
            label: const Text('직접 추가'),
          ),
        ],
      ),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: load,
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
            children: [
              TextField(
                onChanged: (q) =>
                    setState(() => query = q.trim().toLowerCase()),
                decoration: InputDecoration(
                  hintText: '서비스 또는 사이트 검색',
                  prefixIcon: const Icon(Icons.search),
                  filled: true,
                  fillColor: surface,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(18),
                    borderSide: BorderSide.none,
                  ),
                ),
              ),
              const SizedBox(height: 16),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    for (final category in {
                      '전체',
                      '연결됨',
                      ...catalog.map((p) => p['category'] as String),
                    })
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: ChoiceChip(
                          label: Text(category),
                          showCheckmark: false,
                          shape: const StadiumBorder(),
                          selected: category == filter,
                          onSelected: (_) => setState(() => filter = category),
                        ),
                      ),
                  ],
                ),
              ),
              if (failed)
                TextButton(
                  onPressed: () => load(),
                  child: const Text('연결을 확인하고 다시 시도'),
                )
              else if (rows == null)
                const Center(child: CircularProgressIndicator())
              else ...[
                if (connected.isNotEmpty) ...[
                  const SizedBox(height: 20),
                  Text('연결됨  ${connected.length}', style: bold),
                  if (connected.any(
                    (r) => r['kind'] != null && r['identifierOnly'] != true,
                  ))
                    const Padding(
                      padding: EdgeInsets.only(top: 6),
                      child: Text(
                        '관련된 조회를 요청하면 햄치가 연결된 서비스를 찾아 사용해요.',
                        style: TextStyle(color: muted, fontSize: 13),
                      ),
                    ),
                  for (final item in connected)
                    if (item['name'] != null)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: const Icon(Icons.auto_awesome, color: lilac),
                        title: Text('@${item['name']}'),
                        subtitle: const Text('스킬 · 채팅에서 사용'),
                        onTap: () {
                          Navigator.pop(context);
                          widget.onSkill?.call(item['name']);
                        },
                      )
                    else
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(
                          item['kind'] == 'login'
                              ? Icons.key
                              : Icons.hub_outlined,
                          color: lilac,
                        ),
                        title: Text(item['label']),
                        subtitle: Text(
                          item['identifierOnly'] == true
                              ? '직접 인증 필요'
                              : item['provider'] == 'trip'
                              ? 'MCP · 눌러서 검색 가능 여부 확인'
                              : '${labels[item['kind']]} · ${Uri.parse(item['origin']).host}',
                        ),
                        trailing: IconButton(
                          onPressed: () => remove(item),
                          icon: const Icon(Icons.delete_outline),
                        ),
                        onTap: () => use(item),
                      ),
                  const Divider(),
                ],
                if ((filter == '전체' || filter == '연결됨') &&
                    saved.isNotEmpty) ...[
                  const SizedBox(height: 20),
                  Text('저장한 Poppy 기업  ${saved.length}', style: bold),
                  for (final item in saved) savedCompany(item),
                  const Divider(),
                ],
                if (services.isNotEmpty) ...[
                  const SizedBox(height: 18),
                  Text('서비스  ${services.length}', style: bold),
                  const SizedBox(height: 8),
                  for (final p in services)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: brand(p),
                      title: Text(p['label'], style: bold),
                      subtitle: Text(
                        p['detail'],
                        style: const TextStyle(color: muted, fontSize: 13),
                      ),
                      trailing: connecting == p['id']
                          ? const SizedBox.square(
                              dimension: 20,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : p['mcp'] != null
                          ? const Text(
                              '연결',
                              style: TextStyle(
                                color: lilac,
                                fontWeight: FontWeight.bold,
                              ),
                            )
                          : const Icon(Icons.chevron_right, color: muted),
                      onTap: connecting == null ? () => details(p) : null,
                    ),
                ] else if (connected.isEmpty &&
                    (saved.isEmpty || (filter != '전체' && filter != '연결됨')))
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 36),
                    child: Center(
                      child: Text(
                        filter == '연결됨' && query.isEmpty
                            ? '아직 연결된 서비스가 없어요.'
                            : '검색 결과가 없어요.',
                        style: const TextStyle(color: muted),
                      ),
                    ),
                  ),
                OutlinedButton.icon(
                  onPressed: add,
                  icon: const Icon(Icons.add),
                  label: const Text('로그인 · API · MCP · Poppy 직접 추가'),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
