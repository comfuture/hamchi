import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderTable;
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

const bg = Color(0xff101115),
    surface = Color(0xff1c1d23),
    bubble = Color(0xff26272e),
    muted = Color(0xff9b9ca9),
    lilac = Color(0xffc1b2ff),
    purple = Color(0xff7458e8);
const bold = TextStyle(fontWeight: FontWeight.w700);
BoxDecoration pill([Color color = surface, double r = 28]) =>
    BoxDecoration(color: color, borderRadius: BorderRadius.circular(r));

class Round extends StatelessWidget {
  final IconData icon;
  final VoidCallback? tap;
  final String label;
  final Color fill, ink;
  final double size;
  const Round(
    this.icon,
    this.tap,
    this.label, {
    this.fill = surface,
    this.ink = Colors.white,
    this.size = 42,
    super.key,
  });
  @override
  Widget build(BuildContext context) => IconButton.filled(
    tooltip: label,
    onPressed: tap,
    style: IconButton.styleFrom(
      backgroundColor: fill,
      foregroundColor: ink,
      minimumSize: Size.square(size),
      fixedSize: Size.square(size),
      padding: EdgeInsets.zero,
      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
    ),
    icon: Icon(icon, size: size * .54),
  );
}

class Loop extends StatefulWidget {
  const Loop(this.builder, {this.ms = 3400, super.key});
  final Widget Function(double) builder;
  final int ms;
  @override
  State<Loop> createState() => _LoopState();
}

class _LoopState extends State<Loop> with SingleTickerProviderStateMixin {
  late final c = AnimationController(
    vsync: this,
    duration: Duration(milliseconds: widget.ms),
  )..repeat();
  @override
  void dispose() {
    c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      AnimatedBuilder(animation: c, builder: (_, _) => widget.builder(c.value));
}

class Ham extends StatelessWidget {
  const Ham({super.key, this.size = 56});
  final double size;
  @override
  Widget build(BuildContext context) => RepaintBoundary(
    child: Loop((t) => CustomPaint(size: Size.square(size), painter: _Face(t))),
  );
}

class _Face extends CustomPainter {
  _Face(this.t);
  final double t;
  @override
  bool shouldRepaint(_Face old) => t != old.t;
  @override
  void paint(Canvas c, Size size) {
    c.scale(size.width / 100);
    final p = Paint()..isAntiAlias = true;
    void oval(double x, double y, double w, double h, Color color) {
      p
        ..style = PaintingStyle.fill
        ..shader = null
        ..color = color;
      c.drawOval(Rect.fromCenter(center: Offset(x, y), width: w, height: h), p);
    }

    const cream = Color(0xfffff4df),
        fur = Color(0xffffbc62),
        pink = Color(0xffff8e7a),
        ink = Color(0xff3b2021);
    c.clipPath(Path()..addOval(const Rect.fromLTWH(0, 0, 100, 100)));
    oval(50, 50, 100, 100, const Color(0xffe3dbff));
    c.translate(0, 2 * math.sin(t * math.pi * 2));
    for (final x in [23.0, 77.0]) {
      oval(x, 31, 28, 29, fur);
      oval(x, 31, 17, 18, pink);
    }
    p.shader = const RadialGradient(
      center: Alignment(-.2, -.6),
      radius: .87,
      colors: [Color(0xffffdb82), fur, Color(0xffed8a40)],
    ).createShader(const Rect.fromLTWH(7, 19, 86, 76));
    c.drawRRect(
      RRect.fromLTRBAndCorners(
        7,
        19,
        93,
        96,
        topLeft: const Radius.circular(45),
        topRight: const Radius.circular(45),
        bottomLeft: const Radius.circular(32),
        bottomRight: const Radius.circular(32),
      ),
      p,
    );
    oval(50, 82, 76, 47, cream);
    for (final x in [31.0, 69.0]) {
      final h = 15 * (1 - (1 - (t - .7).abs() * 35).clamp(0, .84));
      oval(x, 52, 10, h.toDouble(), ink);
      if (h > 7) oval(x + 1.5, 49, 3.6, 4, Colors.white);
      oval(x < 50 ? 21 : 79, 63, 12, 7, pink);
    }
    oval(50, 60, 8, 5, ink);
    p
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeWidth = 2.3;
    c.drawPath(
      Path()
        ..moveTo(43, 65)
        ..quadraticBezierTo(46, 70, 50, 64)
        ..quadraticBezierTo(54, 70, 57, 65),
      p,
    );
    for (final x in [28.0, 72.0]) {
      oval(x, 88, 19, 18, const Color(0xffffd19a));
      oval(x, 86, 17, 15, cream);
    }
  }
}

class Dots extends StatelessWidget {
  const Dots({super.key});
  @override
  Widget build(BuildContext context) => Loop(
    ms: 1150,
    (t) => Row(
      mainAxisSize: MainAxisSize.min,
      children: List.generate(3, (i) {
        final jump = math.max(
          0.0,
          math.sin((t * 1.35 - i * .14) * 2 * math.pi),
        );
        return Transform.translate(
          offset: Offset(0, -4 * jump),
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: 2, vertical: 7),
            height: 7,
            width: 7,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: Colors.white.withValues(alpha: .43 + jump * .54),
            ),
          ),
        );
      }),
    ),
  );
}

class Arrive extends StatelessWidget {
  const Arrive(this.child, {super.key, this.animate = true});
  final bool animate;
  final Widget child;
  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
    tween: Tween(begin: animate ? 0 : 1, end: 1),
    curve: Curves.easeOutCubic,
    duration: const Duration(milliseconds: 340),
    builder: (_, t, w) => Opacity(
      opacity: t,
      child: Transform.translate(
        offset: Offset(0, 16 * (1 - t)),
        child: Transform.scale(
          scale: .92 + .08 * t,
          alignment: Alignment.bottomCenter,
          child: w,
        ),
      ),
    ),
    child: child,
  );
}

void toast(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
    ..clearSnackBars()
    ..showSnackBar(
      SnackBar(
        content: Text(text),
        behavior: SnackBarBehavior.floating,
        duration: const Duration(seconds: 2),
      ),
    );
}

bool isApple(BuildContext context) =>
    Theme.of(context).platform == TargetPlatform.iOS;

class PlatformSurface extends StatelessWidget {
  const PlatformSurface({
    required this.child,
    this.tint = surface,
    this.radius = 28,
    super.key,
  });
  final Widget child;
  final Color tint;
  final double radius;
  @override
  Widget build(BuildContext context) {
    if (!isApple(context)) {
      return Material(
        color: tint,
        borderRadius: BorderRadius.circular(radius),
        child: child,
      );
    }
    return Stack(
      children: [
        const Positioned.fill(
          child: IgnorePointer(
            child: ClipRRect(
              borderRadius: BorderRadius.all(Radius.circular(100)),
              child: UiKitView(viewType: 'hamchi/glass'),
            ),
          ),
        ),
        DecoratedBox(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(100),
            border: Border.all(
              color: Colors.white.withValues(alpha: .13),
              width: .6,
            ),
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [
                Colors.white.withValues(alpha: .10),
                Colors.white.withValues(alpha: .015),
              ],
            ),
          ),
          child: child,
        ),
      ],
    );
  }
}

const _body = TextStyle(
  color: Color(0xfff7f7fc),
  fontSize: 16,
  height: 1.46,
  letterSpacing: -.25,
);

int replyColumns(BuildContext context) {
  final width = MediaQuery.sizeOf(context).width * .82 - 30;
  final scaled = width * 14 / MediaQuery.textScalerOf(context).scale(14);
  return scaled < 270
      ? 2
      : scaled < 450
      ? 3
      : 4;
}

// Markdown puts intrinsic tables inside a horizontal scroller. Wrap long
// labels in compact tables while keeping wider, older replies scrollable.
class _ReplyColumn extends IntrinsicColumnWidth {
  const _ReplyColumn(this.width, this.limit);
  final double width;
  final int limit;

  double _cap(Iterable<RenderBox> cells, double natural) {
    final table = cells.firstOrNull?.parent;
    if (table is! RenderTable || table.columns == 0) return natural;
    final cap = table.columns <= limit ? width / table.columns : width * .65;
    return math.min(natural, cap);
  }

  @override
  double minIntrinsicWidth(Iterable<RenderBox> cells, double containerWidth) =>
      _cap(cells, super.minIntrinsicWidth(cells, containerWidth));

  @override
  double maxIntrinsicWidth(Iterable<RenderBox> cells, double containerWidth) =>
      _cap(cells, super.maxIntrinsicWidth(cells, containerWidth));
}

Widget _answer(
  BuildContext context,
  String text,
  ValueChanged<String> onLink,
  double width,
) {
  final heading = _body.copyWith(fontWeight: FontWeight.bold, height: 1.35);
  final cell = _body.copyWith(fontSize: 14);
  return SelectionArea(
    child: MarkdownBody(
      data: text,
      fitContent: true,
      softLineBreak: true,
      // Never fetch images or access local files from model-supplied markup.
      imageBuilder: (_, _, alt) => Text(alt ?? '', style: _body),
      onTapLink: (_, href, _) {
        final uri = Uri.tryParse(href ?? '');
        if (uri != null &&
            uri.scheme == 'https' &&
            uri.host.isNotEmpty &&
            uri.userInfo.isEmpty) {
          onLink(uri.toString());
        }
      },
      styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
        p: _body,
        h1: heading.copyWith(fontSize: 21),
        h2: heading.copyWith(fontSize: 19),
        h3: heading.copyWith(fontSize: 17),
        h4: heading,
        h5: heading,
        h6: heading,
        a: const TextStyle(
          color: lilac,
          decoration: TextDecoration.underline,
          decorationColor: lilac,
        ),
        listBullet: _body.copyWith(color: lilac),
        listIndent: 24,
        blockSpacing: 10,
        code: _body.copyWith(
          fontFamily: 'monospace',
          fontSize: 14,
          backgroundColor: surface,
        ),
        codeblockDecoration: pill(surface, 10),
        blockquoteDecoration: const BoxDecoration(
          border: Border(left: BorderSide(color: lilac, width: 3)),
        ),
        tableColumnWidth: _ReplyColumn(width, replyColumns(context)),
        tableScrollbarThumbVisibility: true,
        tablePadding: const EdgeInsets.only(bottom: 9),
        tableBorder: TableBorder.all(color: Colors.white24),
        tableHead: cell.copyWith(color: lilac, fontWeight: FontWeight.bold),
        tableHeadCellsDecoration: const BoxDecoration(color: surface),
        tableBody: cell,
        tableCellsPadding: const EdgeInsets.symmetric(
          horizontal: 9,
          vertical: 7,
        ),
      ),
    ),
  );
}

Widget message(
  BuildContext context,
  String text,
  bool mine, {
  Widget? child,
  ValueChanged<String>? onLink,
}) => Align(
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
        (!mine && onLink != null
            ? LayoutBuilder(
                builder: (context, constraints) =>
                    _answer(context, text, onLink, constraints.maxWidth),
              )
            : SelectableText(text, style: _body)),
  ),
);
