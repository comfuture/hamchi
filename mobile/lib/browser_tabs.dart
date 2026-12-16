part of 'browser.dart';

/// Each tab owns one authenticated socket and one isolated Chromium context.
/// Closing a view or hanging up never disposes the chat's tab collection.
class BrowserTabs extends ChangeNotifier {
  BrowserTabs(this.api);
  final Api api;
  final tabs = <Remote>[];
  Remote? active;

  Remote open({String? url, bool newTab = false, Json? task}) {
    var tab = active;
    final query = url ?? task?['query'];
    final target = task?['site'] == 'naver'
        ? 'www.naver.com'
        : Uri.tryParse(query ?? '')?.host;
    if (!newTab && target != null && target.isNotEmpty) {
      bool matches(Remote r) =>
          !r.ended &&
          (r.host == target ||
              (target.endsWith('.naver.com') && r.host.endsWith('.naver.com')));
      if (tab == null || !matches(tab)) {
        tab = tabs.where(matches).firstOrNull ?? tab;
      }
    }
    // Keep a protected tab available when the user moves to a public site.
    if (tab != null &&
        tab.privatePage &&
        !tab.ended &&
        (task != null || url != null)) {
      final same =
          target == tab.host ||
          (target != null &&
              target.endsWith('.naver.com') &&
              tab.host.endsWith('.naver.com'));
      if (!same) newTab = true;
    }
    if (newTab || tab == null || tab.ended) {
      if (!newTab && tab != null && tab.ended) tabs.remove(tab);
      tab = Remote(api, tabs: this);
      tabs.add(tab);
      select(tab);
      unawaited(tab.start(null, url));
    } else {
      select(tab);
      if (url != null) tab.send({'op': 'go', 'url': url});
    }
    return tab;
  }

  void select(Remote next) {
    if (active == next || !tabs.contains(next)) return;
    active?.send({'op': 'background', 'hidden': true});
    active = next;
    if (next.ws != null) next.send({'op': 'background', 'hidden': false});
    notifyListeners();
  }

  void close(Remote tab) {
    final i = tabs.indexOf(tab);
    if (i < 0) return;
    tabs.removeAt(i);
    tab.stop();
    if (active == tab) {
      active = null;
      if (tabs.isNotEmpty) {
        select(tabs[i.clamp(0, tabs.length - 1)]);
        return;
      }
    }
    notifyListeners();
  }

  @override
  void dispose() {
    for (final tab in tabs) {
      tab.dispose();
    }
    tabs.clear();
    super.dispose();
  }
}

class _TabStrip extends StatelessWidget {
  const _TabStrip(this.tabs);
  final BrowserTabs tabs;
  @override
  Widget build(BuildContext context) => SizedBox(
    height: 48,
    child: Row(
      children: [
        Expanded(
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            itemCount: tabs.tabs.length,
            separatorBuilder: (_, _) => const SizedBox(width: 6),
            itemBuilder: (_, i) {
              final item = tabs.tabs[i];
              final selected = item == tabs.active;
              return ListenableBuilder(
                listenable: item,
                builder: (context, _) => Center(
                  child: Material(
                    color: selected ? const Color(0xff38344c) : surface,
                    borderRadius: BorderRadius.circular(13),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(13),
                      onTap: () => tabs.select(item),
                      child: SizedBox(
                        width: 139,
                        height: 38,
                        child: Row(
                          children: [
                            const SizedBox(width: 10),
                            Icon(
                              item.privatePage
                                  ? Icons.lock_outline
                                  : Icons.public,
                              size: 15,
                              color: selected ? lilac : muted,
                            ),
                            const SizedBox(width: 6),
                            Expanded(
                              child: Text(
                                item.ended ? '세션 종료' : item.tabName,
                                style: TextStyle(
                                  fontSize: 12,
                                  color: selected ? Colors.white : muted,
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                            IconButton(
                              padding: EdgeInsets.zero,
                              constraints: const BoxConstraints.tightFor(
                                width: 34,
                                height: 38,
                              ),
                              tooltip: '탭 닫기',
                              onPressed: () {
                                tabs.close(item);
                                if (tabs.active == null) Navigator.pop(context);
                              },
                              icon: const Icon(Icons.close, size: 16),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
        IconButton(
          onPressed: () => tabs.open(newTab: true),
          tooltip: '새 탭',
          icon: const Icon(Icons.add_rounded),
        ),
      ],
    ),
  );
}
