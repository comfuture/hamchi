import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'api.dart';
import 'style.dart';

bool canSignIn(Json company) =>
    company['direct'] == true && company['oauthEnabled'] == true;

bool hasGrant(Json? state) =>
    state?['status'] == 'connected' ||
    (state?['granted'] as List? ?? []).isNotEmpty;

String grantLabel(Json? state) {
  if (state?['pendingRevocation'] == true) return '권한 철회 대기 중';
  if (state?['status'] == 'pending') return '로그인 확인 중';
  return hasGrant(state) ? '계정 연결됨' : '로그인 안 함';
}

const browserSignInScope = 'poppy:browser-sign-in';

class BrowserSignInNotice extends StatelessWidget {
  const BrowserSignInNotice({required this.unscoped, super.key});
  final bool unscoped;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 8),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          unscoped ? '웹사이트 로그인 · 계정 전체 권한' : '웹사이트 로그인 · 승인한 범위만',
          style: bold.copyWith(color: unscoped ? Colors.orangeAccent : lilac),
        ),
        const SizedBox(height: 4),
        if (unscoped)
          const Text(
            '이 사이트에서 계정으로 할 수 있는 모든 작업을 허용해요. 개인정보 조회와 되돌릴 수 없는 변경도 포함돼요.',
            style: TextStyle(color: Colors.orangeAccent, height: 1.45),
          )
        else
          const Text('이 사이트에서도 함께 승인한 권한만 적용돼요.'),
        const SizedBox(height: 6),
        const Text(
          '햄치는 별도 브라우저에서 미리 검토한 페이지만 읽어요. 저장된 로그인 정보나 직접 연 탭은 사용하지 않아요.',
          style: TextStyle(height: 1.45),
        ),
      ],
    ),
  );
}

class PoppyAuth extends StatefulWidget {
  const PoppyAuth(this.api, this.company, {super.key, this.openBrowser});
  final Api api;
  final Json company;
  final Future<bool> Function(Uri)? openBrowser;

  @override
  State<PoppyAuth> createState() => _PoppyAuthState();
}

class _PoppyAuthState extends State<PoppyAuth> {
  late final AppLifecycleListener lifecycle;
  late Json grant = widget.company['grant'] ?? {'status': 'idle'};
  List<Json>? scopes;
  String? authorizationHost;
  final selected = <String>{};
  bool busy = false, refreshOnReturn = false;
  String? error;

  @override
  void initState() {
    super.initState();
    lifecycle = AppLifecycleListener(
      onResume: () {
        if (grant['status'] != 'pending') return;
        if (busy) {
          refreshOnReturn = true;
        } else {
          request('status');
        }
      },
    );
    if (grant['status'] == 'pending') request('status');
  }

  @override
  void dispose() {
    lifecycle.dispose();
    super.dispose();
  }

  Future<void> request(String action) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await widget.api.post('/connections', {
        'op': 'poppy-auth-$action',
        'id': widget.company['id'],
        if (action == 'start') 'scopes': selected.toList(),
      });
      if (!mounted) return;
      final status = result['status'];
      final granted = (result['granted'] as List).cast<String>();
      grant = {
        'status': status,
        'granted': granted,
        'pendingRevocation': result['pendingRevocation'] == true,
      };
      scopes = null;
      selected.clear();
      if (action == 'options' &&
          result['scopes'] is List &&
          status != 'pending') {
        if (result['authorizationHost'] is! String ||
            (result['authorizationHost'] as String).isEmpty ||
            result['domain'] != widget.company['domain'] ||
            result['issuer'] != widget.company['identifier']) {
          error = '기업 정보가 바뀌었어요. 저장한 도메인을 다시 확인해 주세요.';
          return;
        }
        authorizationHost = result['authorizationHost'] as String?;
        scopes = (result['scopes'] as List).cast<Json>();
        for (final scope in scopes!) {
          if (granted.contains(scope['name'])) selected.add(scope['name']);
        }
      }
      if (action == 'start' && status == 'pending') {
        final url = Uri.tryParse(result['url'] ?? '');
        if (ModalRoute.of(context)?.isCurrent != true) return;
        if (url == null ||
            url.scheme != 'https' ||
            url.host.isEmpty ||
            url.authority != authorizationHost ||
            url.userInfo.isNotEmpty ||
            url.hasFragment ||
            !(await (widget.openBrowser?.call(url) ??
                launchUrl(url, mode: LaunchMode.externalApplication)))) {
          error = '브라우저를 열지 못했어요. 로그인을 취소한 뒤 다시 시도해 주세요.';
        }
      }
    } catch (_) {
      error = '연결을 확인하지 못했어요. 상태를 다시 확인해 주세요.';
    } finally {
      if (mounted) {
        setState(() => busy = false);
        if (refreshOnReturn) {
          refreshOnReturn = false;
          if (grant['status'] == 'pending') request('status');
        }
      }
    }
  }

  Future<void> disconnect() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('계정 연결을 해제할까요?'),
        content: Text(
          '${widget.company['domain']} 계정에 대한 햄치의 접근 권한을 철회해요. 기업 정보는 목록에 남아요.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('취소'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('해제'),
          ),
        ],
      ),
    );
    if (confirmed == true && mounted) await request('disconnect');
  }

  Widget permission(Json scope) {
    final name = scope['name'] as String;
    final change = switch (scope['changes']) {
      'none' => '조회만 가능',
      'reversible' => '변경 가능 · 되돌릴 수 있음',
      _ => '되돌릴 수 없는 변경 가능',
    };
    return CheckboxListTile(
      controlAffinity: ListTileControlAffinity.leading,
      contentPadding: EdgeInsets.zero,
      title: Text(name, style: bold),
      subtitle: name == browserSignInScope
          ? BrowserSignInNotice(unscoped: scope['unscoped'] != false)
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if ((scope['description'] ?? '').isNotEmpty)
                  Text(scope['description']),
                Text(
                  [
                    change,
                    if (scope['personal_data'] != false) '개인정보 접근 가능',
                  ].join(' · '),
                  style: TextStyle(
                    color: scope['changes'] == 'none'
                        ? lilac
                        : Colors.orangeAccent,
                    height: 1.5,
                  ),
                ),
              ],
            ),
      value: selected.contains(name),
      onChanged: busy
          ? null
          : (value) => setState(() {
              if (value == true) {
                selected.add(name);
              } else {
                selected.remove(name);
              }
            }),
    );
  }

  @override
  Widget build(BuildContext context) {
    final status = grant['status'];
    final pending = status == 'pending';
    final revoking = grant['pendingRevocation'] == true;
    final active = hasGrant(grant);
    final message = switch (status) {
      'pending' => '브라우저에서 로그인을 마친 뒤 햄치로 돌아와 주세요.',
      'denied' => '새 권한을 승인하지 않았어요.',
      'expired' => '로그인 시간이 만료됐어요.',
      'disconnected' when !revoking => '계정 연결을 해제했어요.',
      'failed' => '로그인을 완료하지 못했어요.',
      'unavailable' => '지금은 계정에 연결할 수 없어요.',
      'stale' => '기업 정보가 바뀌었어요. 도메인을 다시 확인해 주세요.',
      _ => null,
    };
    return Scaffold(
      appBar: AppBar(title: const Text('기업 계정 연결')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
          children: [
            Text(
              widget.company['domain'],
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: 6),
            Text(
              '인증 서버 · ${widget.company['identifier']}',
              style: const TextStyle(color: muted),
            ),
            if (scopes != null && authorizationHost != widget.company['domain'])
              Text(
                '로그인 사이트 · $authorizationHost',
                style: const TextStyle(color: lilac),
              ),
            const SizedBox(height: 20),
            if (message != null)
              Text(message, style: const TextStyle(height: 1.5)),
            if (revoking)
              Text(
                active
                    ? '이전 권한의 철회가 끝나지 않았어요. 현재 연결은 유지돼요.'
                    : '햄치에서 사용을 중지했지만 기업의 권한 철회가 끝나지 않았어요.',
                style: const TextStyle(color: Colors.orangeAccent, height: 1.5),
              ),
            if (active)
              Container(
                margin: const EdgeInsets.symmetric(vertical: 12),
                decoration: pill(surface, 16),
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('현재 승인된 권한', style: bold),
                    for (final scope in grant['granted'] ?? []) Text(scope),
                  ],
                ),
              ),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            if (busy) const LinearProgressIndicator(),
            if (!pending &&
                !revoking &&
                status != 'stale' &&
                canSignIn(widget.company)) ...[
              const SizedBox(height: 12),
              if (scopes == null)
                FilledButton(
                  onPressed: busy ? null : () => request('options'),
                  child: Text(active ? '권한 변경' : '권한 선택'),
                )
              else if (scopes!.isEmpty)
                const Text('요청할 수 있는 권한이 없어요.')
              else ...[
                const Text('필요한 권한만 선택하세요.', style: bold),
                if (active) const Text('다시 로그인하면 선택하지 않은 기존 권한은 사라질 수 있어요.'),
                for (final scope in scopes!) permission(scope),
                const SizedBox(height: 12),
                const Text(
                  '기업 사이트에서 직접 로그인하고 선택한 권한을 승인해 주세요. 햄치는 비밀번호를 받지 않아요.',
                  style: TextStyle(color: muted, height: 1.5),
                ),
                const SizedBox(height: 12),
                if (selected.length > 64) const Text('권한을 64개 이하로 선택해 주세요.'),
                FilledButton.icon(
                  onPressed: busy || selected.isEmpty || selected.length > 64
                      ? null
                      : () => request('start'),
                  icon: const Icon(Icons.open_in_new, size: 18),
                  label: const Text('브라우저에서 로그인'),
                ),
              ],
            ],
            const SizedBox(height: 10),
            OutlinedButton(
              onPressed: busy ? null : () => request('status'),
              child: const Text('상태 확인'),
            ),
            if (pending)
              TextButton(
                onPressed: busy ? null : () => request('cancel'),
                child: const Text('로그인 취소'),
              ),
            if (revoking)
              FilledButton(
                onPressed: busy ? null : () => request('retry'),
                child: const Text('권한 철회 재시도'),
              ),
            if (active)
              TextButton(
                onPressed: busy ? null : disconnect,
                child: const Text('계정 연결 해제'),
              ),
          ],
        ),
      ),
    );
  }
}
