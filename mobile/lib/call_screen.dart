import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'api.dart';
import 'play_enrollment.dart';
import 'voice.dart';
import 'call_history.dart';
import 'call_tools.dart';
import 'style.dart';

enum Output { phone, speaker, bluetooth }

class VoiceView extends StatefulWidget {
  const VoiceView(this.api, this.session, this.tools, {super.key});
  final Api api;
  final CallSession session;
  final CallTools tools;
  @override
  State<VoiceView> createState() => _VoiceViewState();
}

class _VoiceViewState extends State<VoiceView> with WidgetsBindingObserver {
  String status = '연결 중…';
  bool muted = false;
  Output output = Output.phone;
  Stopwatch get elapsed => widget.session.elapsed;
  Timer? clock;
  late final Call call = Call(
    widget.api,
    update,
    widget.session,
    execute: widget.tools.execute,
    videoChanged: () {
      if (!call.closed) _changed();
    },
  );
  void update(String s) {
    if (!mounted) return;
    if (elapsed.isRunning && clock == null && !call.closed) {
      clock = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
    }
    if (call.closed) {
      elapsed.stop();
      clock?.cancel();
    }
    if (status != s) setState(() => status = s);
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.tools.addListener(_changed);
    call.start().catchError((e) {
      if (call.closed) return;
      call.close();
      update(
        e is DailyLimit
            ? '오늘의 통화 횟수를 다 썼어요.'
            : e is PlayVerificationFailed
            ? 'Google Play 인증을 다시 시도해 주세요.'
            : e is DeviceDenied
            ? '등록되지 않은 기기예요'
            : '마이크 권한과 연결을 확인해 주세요.',
      );
    });
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.tools.removeListener(_changed);
    widget.tools.dispose();
    clock?.cancel();
    call.close();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.hidden ||
        state == AppLifecycleState.paused) {
      unawaited(call.video?.stop().catchError((_) {}));
    }
  }

  Future<void> camera({bool flip = false}) async {
    final video = call.video;
    if (call.closed || !widget.session.connected) return;
    if (video == null) {
      toast(context, '이번 통화에서는 카메라를 공유할 수 없어요.');
      return;
    }
    if (video.busy) return;
    try {
      if (flip) {
        await video.flip();
      } else if (video.preview == null) {
        await video.start();
      } else {
        await video.stop();
      }
    } catch (_) {
      if (mounted && !call.closed) {
        toast(context, flip ? '카메라를 전환할 수 없어요.' : '카메라 권한과 사용 상태를 확인해 주세요.');
      }
    }
  }

  Future<void> route(Output next) async {
    if (call.closed || !elapsed.isRunning) return;
    try {
      if (next == Output.bluetooth) {
        if (Platform.isAndroid &&
            await const MethodChannel(
                  'hamchi/audio',
                ).invokeMethod<bool>('bluetooth') !=
                true) {
          throw StateError('permission');
        }
        final devices = await Helper.enumerateDevices(
          Platform.isIOS ? 'audioinput' : 'audiooutput',
        );
        final choices = devices
            .where(
              (d) => ('${d.groupId} ${d.deviceId}').toLowerCase().contains(
                'bluetooth',
              ),
            )
            .toList();
        if (!mounted) return;
        if (choices.isEmpty) {
          toast(context, '통화용 Bluetooth 기기를 먼저 연결해 주세요.');
          return;
        }
        final selected = await showModalBottomSheet<MediaDeviceInfo>(
          context: context,
          showDragHandle: true,
          builder: (ctx) => SafeArea(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final d in choices)
                  ListTile(
                    leading: const Icon(Icons.bluetooth_audio),
                    title: Text(d.label),
                    onTap: () => Navigator.pop(ctx, d),
                  ),
              ],
            ),
          ),
        );
        if (selected == null || call.closed) return;
        if (Platform.isIOS) {
          await Helper.setSpeakerphoneOn(false);
          await Helper.selectAudioInput(selected.deviceId);
        } else {
          await Helper.selectAudioOutput(selected.deviceId);
        }
      } else {
        if (Platform.isIOS && output == Output.bluetooth) {
          final inputs = await Helper.enumerateDevices('audioinput');
          final builtIn = inputs.where(
            (d) =>
                d.groupId == 'MicrophoneBuiltIn' || d.groupId == 'BuiltInMic',
          );
          if (builtIn.isNotEmpty) {
            await Helper.selectAudioInput(builtIn.first.deviceId);
          }
        }
        if (Platform.isAndroid) {
          await Helper.selectAudioOutput(
            next == Output.speaker ? 'speaker' : 'earpiece',
          );
        } else {
          await Helper.setSpeakerphoneOn(next == Output.speaker);
        }
      }
      if (mounted) setState(() => output = next);
    } catch (_) {
      if (mounted) toast(context, '오디오 기기의 연결과 권한을 확인해 주세요.');
    }
  }

  @override
  Widget build(BuildContext context) => CallScreen(
    overlay: widget.tools.active == null ? null : CallToolPanel(widget.tools),
    seconds: elapsed.elapsed.inSeconds,
    status: status,
    muted: muted,
    output: output,
    preview: switch (call.video?.preview) {
      final renderer? => RTCVideoView(
        renderer,
        mirror: call.video!.front,
        filterQuality: FilterQuality.high,
        objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitCover,
      ),
      null => null,
    },
    onCamera:
        !call.closed && widget.session.connected && call.video?.busy != true
        ? camera
        : null,
    onFlip: call.video?.busy == false ? () => camera(flip: true) : null,
    onMute: () {
      if (call.closed) return;
      setState(() => muted = !muted);
      call.mute(muted);
    },
    onRoute: route,
    onEnd: () {
      call.close();
      Navigator.pop(context);
    },
  );
}

class CallScreen extends StatelessWidget {
  const CallScreen({
    super.key,
    this.overlay,
    this.preview,
    this.onCamera,
    this.onFlip,
    required this.seconds,
    required this.status,
    required this.muted,
    required this.output,
    required this.onMute,
    required this.onRoute,
    required this.onEnd,
  });
  final Widget? overlay, preview;
  final VoidCallback? onCamera, onFlip;
  final int seconds;
  final String status;
  final bool muted;
  final Output output;
  final VoidCallback onMute, onEnd;
  final ValueChanged<Output> onRoute;
  String get duration => callDuration(seconds);

  Widget _background(bool apple, Widget controls) {
    if (preview != null) {
      return Stack(
        fit: StackFit.expand,
        children: [
          const ColoredBox(color: Colors.black),
          IgnorePointer(child: preview!),
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  Colors.black54,
                  Colors.transparent,
                  Colors.transparent,
                  Colors.black87,
                  Colors.black87,
                ],
                stops: [0, .17, .55, .83, 1],
              ),
            ),
          ),
          controls,
        ],
      );
    }
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: apple
            ? const RadialGradient(
                center: Alignment(-.32, -.56),
                radius: 1.18,
                colors: [
                  Color(0xff8266a9),
                  Color(0xff493962),
                  Color(0xff211c31),
                  Color(0xff100f17),
                ],
                stops: [0, .38, .77, 1],
              )
            : const LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [Color(0xff27223d), bg],
              ),
      ),
      child: controls,
    );
  }

  Widget _videoHeader() => Padding(
    padding: const EdgeInsets.fromLTRB(18, 12, 18, 0),
    child: Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        DecoratedBox(
          decoration: pill(const Color(0xa6000000)),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            child: Row(
              children: [
                const Text('햄치', style: bold),
                const SizedBox(width: 12),
                Text(
                  duration,
                  style: const TextStyle(
                    fontFeatures: [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ),
          ),
        ),
        Round(
          Icons.cameraswitch_rounded,
          onFlip,
          '카메라 전환',
          size: 48,
          fill: Colors.black54,
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final apple = isApple(context);
    return Scaffold(
      body: _background(
        apple,
        SafeArea(
          child: LayoutBuilder(
            builder: (_, box) {
              final small = box.maxHeight < 640 || overlay != null;
              final compact = overlay != null && box.maxHeight < 660;
              final wideVideo =
                  preview != null &&
                  box.maxHeight < 505 &&
                  box.maxWidth > box.maxHeight;
              final d = math.min(
                small ? 60.0 : 74.0,
                box.maxWidth / (wideVideo ? 5 : 4) - 12,
              );
              final endButton = Round(
                Icons.call_end_rounded,
                onEnd,
                '통화 종료',
                size: d + 2,
                fill: const Color(0xffff3b42),
              );

              Widget button(
                IconData icon,
                String label,
                bool active,
                VoidCallback? tap,
              ) {
                final face = SizedBox.square(
                  dimension: d,
                  child: Icon(
                    icon,
                    size: d * .41,
                    color: active ? bg : Colors.white,
                  ),
                );
                return Expanded(
                  child: Semantics(
                    button: true,
                    enabled: tap != null,
                    toggled: active,
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: tap == null
                          ? null
                          : () {
                              HapticFeedback.selectionClick();
                              tap();
                            },
                      child: Opacity(
                        opacity: tap == null ? .45 : 1,
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            active
                                ? Container(
                                    decoration: const BoxDecoration(
                                      color: Colors.white,
                                      shape: BoxShape.circle,
                                    ),
                                    child: face,
                                  )
                                : PlatformSurface(
                                    radius: d,
                                    tint: const Color(0xff373346),
                                    child: face,
                                  ),
                            const SizedBox(height: 10),
                            FittedBox(
                              fit: BoxFit.scaleDown,
                              child: Text(
                                label,
                                style: const TextStyle(
                                  fontSize: 14,
                                  fontWeight: FontWeight.w500,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                );
              }

              final minHeight = switch ((wideVideo, overlay != null)) {
                (true, false) => 230.0,
                (true, true) => 370.0,
                (false, false) => 505.0,
                (false, true) => compact ? 525.0 : 650.0,
              };
              return SingleChildScrollView(
                child: SizedBox(
                  height: math.max(minHeight, box.maxHeight),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                    children: [
                      ?overlay,
                      if (preview != null) ...[
                        _videoHeader(),
                        const Spacer(flex: 24),
                      ] else ...[
                        const Spacer(flex: 2),
                        Text(
                          '햄치',
                          style: TextStyle(
                            fontSize: small ? 32 : 40,
                            letterSpacing: -1.2,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 5),
                        Text(
                          duration,
                          style: const TextStyle(
                            fontSize: 19,
                            color: Colors.white70,
                            fontFeatures: [FontFeature.tabularFigures()],
                          ),
                        ),
                        const Spacer(flex: 2),
                        if (!compact)
                          Stack(
                            alignment: Alignment.center,
                            children: [
                              Loop(
                                ms: 2700,
                                (t) => Container(
                                  width: small ? 140 : 202,
                                  height: small ? 140 : 202,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: Colors.white.withValues(alpha: .045),
                                    border: Border.all(
                                      color: Colors.white.withValues(
                                        alpha: .07 + .04 * math.sin(t * 6.28),
                                      ),
                                    ),
                                    boxShadow: [
                                      BoxShadow(
                                        color: lilac.withValues(alpha: .13),
                                        blurRadius:
                                            32 + 12 * math.sin(t * 6.28),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                              Container(
                                padding: const EdgeInsets.all(10),
                                decoration: const BoxDecoration(
                                  shape: BoxShape.circle,
                                  color: Colors.white10,
                                ),
                                child: Ham(size: small ? 100 : 152),
                              ),
                            ],
                          ),
                      ],
                      const SizedBox(height: 20),
                      Container(
                        decoration: preview == null
                            ? null
                            : pill(const Color(0xa6000000)),
                        padding: preview == null
                            ? null
                            : const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 7,
                              ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (!muted && status.contains('말하는')) ...[
                              Loop(
                                ms: 840,
                                (t) => Row(
                                  children: List.generate(
                                    5,
                                    (i) => Container(
                                      margin: const EdgeInsets.all(1.5),
                                      height:
                                          5 +
                                          12 *
                                              (1 +
                                                  math.sin(
                                                    t * 6.28 + i * 1.4,
                                                  )) /
                                              2,
                                      width: 3,
                                      decoration: pill(lilac),
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(width: 9),
                            ],
                            Text(
                              muted ? '마이크 꺼짐' : status,
                              style: const TextStyle(
                                fontSize: 16,
                                color: Color(0xffeee9ff),
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                          ],
                        ),
                      ),
                      Spacer(flex: preview == null ? 4 : 2),
                      ConstrainedBox(
                        constraints: BoxConstraints(
                          maxWidth: wideVideo ? 480 : 380,
                        ),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            button(
                              apple
                                  ? CupertinoIcons.mic_slash_fill
                                  : Icons.mic_off_rounded,
                              '음소거',
                              muted,
                              onMute,
                            ),
                            button(
                              apple
                                  ? CupertinoIcons.video_camera_solid
                                  : Icons.videocam_rounded,
                              '카메라',
                              preview != null,
                              onCamera,
                            ),
                            button(
                              apple
                                  ? CupertinoIcons.speaker_3_fill
                                  : Icons.volume_up_rounded,
                              '스피커',
                              output == Output.speaker,
                              () => onRoute(
                                output == Output.speaker
                                    ? Output.phone
                                    : Output.speaker,
                              ),
                            ),
                            button(
                              Icons.bluetooth_rounded,
                              'Bluetooth',
                              output == Output.bluetooth,
                              () => onRoute(
                                output == Output.bluetooth
                                    ? Output.phone
                                    : Output.bluetooth,
                              ),
                            ),
                            if (wideVideo)
                              Expanded(child: Center(child: endButton)),
                          ],
                        ),
                      ),
                      if (!wideVideo) ...[const Spacer(flex: 2), endButton],
                      const Spacer(flex: 2),
                    ],
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}
