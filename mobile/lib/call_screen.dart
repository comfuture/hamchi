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

class _VoiceViewState extends State<VoiceView> {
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
    widget.tools.removeListener(_changed);
    widget.tools.dispose();
    clock?.cancel();
    call.close();
    super.dispose();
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
    required this.seconds,
    required this.status,
    required this.muted,
    required this.output,
    required this.onMute,
    required this.onRoute,
    required this.onEnd,
  });
  final Widget? overlay;
  final int seconds;
  final String status;
  final bool muted;
  final Output output;
  final VoidCallback onMute, onEnd;
  final ValueChanged<Output> onRoute;
  String get duration => callDuration(seconds);
  @override
  Widget build(BuildContext context) {
    final apple = isApple(context);
    return Scaffold(
      body: DecoratedBox(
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
        child: SafeArea(
          child: LayoutBuilder(
            builder: (_, box) {
              final small = box.maxHeight < 640 || overlay != null;
              final compact = overlay != null && box.maxHeight < 660;
              final d = small ? 60.0 : 74.0;
              Widget button(
                IconData icon,
                String label,
                bool active,
                VoidCallback tap,
              ) {
                final face = SizedBox.square(
                  dimension: d,
                  child: Icon(
                    icon,
                    size: d * .41,
                    color: active ? bg : Colors.white,
                  ),
                );
                return Semantics(
                  button: true,
                  toggled: active,
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () {
                      HapticFeedback.selectionClick();
                      tap();
                    },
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
                        Text(
                          label,
                          style: const TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ],
                    ),
                  ),
                );
              }

              return SingleChildScrollView(
                child: SizedBox(
                  height: math.max(
                    overlay == null
                        ? 505
                        : compact
                        ? 525
                        : 650,
                    box.maxHeight,
                  ),
                  child: Column(
                    children: [
                      ?overlay,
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
                                      blurRadius: 32 + 12 * math.sin(t * 6.28),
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
                      const SizedBox(height: 20),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.center,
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
                                            (1 + math.sin(t * 6.28 + i * 1.4)) /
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
                      const Spacer(flex: 4),
                      ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 380),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.spaceEvenly,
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
                          ],
                        ),
                      ),
                      const Spacer(flex: 2),
                      Round(
                        Icons.call_end_rounded,
                        onEnd,
                        '통화 종료',
                        size: d + 2,
                        fill: const Color(0xffff3b42),
                      ),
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
