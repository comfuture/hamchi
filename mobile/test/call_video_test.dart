import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:hamchi/api.dart';
import 'package:hamchi/call_video.dart';

class _Sender extends Fake implements RTCRtpSender {
  final tracks = <MediaStreamTrack?>[];
  bool reject = false;
  Completer<void>? detach;
  Completer<bool>? configuring;
  @override
  final parameters = RTCRtpParameters(
    encodings: [RTCRtpEncoding(maxBitrate: 900000)],
  );
  @override
  Future<bool> setParameters(RTCRtpParameters value) async {
    expect(value, same(parameters));
    return await configuring?.future ?? true;
  }

  @override
  Future<void> replaceTrack(MediaStreamTrack? track) async {
    if (reject) throw StateError('cannot attach');
    if (track == null) await detach?.future;
    tracks.add(track);
  }
}

class _Track extends Fake implements MediaStreamTrack {
  Json settings = {'width': 1920, 'height': 1080};
  @override
  Json getSettings() => settings;
  @override
  StreamTrackCallback? onEnded;
  bool stopped = false;
  @override
  Future<void> stop() async => stopped = true;
}

class _Stream extends Fake implements MediaStream {
  final track = _Track();
  bool disposed = false;
  @override
  List<MediaStreamTrack> getTracks() => [track];
  @override
  List<MediaStreamTrack> getVideoTracks() => [track];
  @override
  Future<void> dispose() async => disposed = true;
}

class _Preview extends Fake implements RTCVideoRenderer {
  @override
  MediaStream? srcObject;
  bool disposed = false;
  @override
  Future<void> initialize() async {}
  @override
  Future<void> setSrcObject({MediaStream? stream, String? trackId}) async =>
      srcObject = stream;
  @override
  Future<void> dispose() async => disposed = true;
}

void main() {
  test('Live needs an H.264 sender even when other video codecs exist', () {
    final codecs = [
      RTCRtpCodecCapability(clockRate: 90000, mimeType: 'video/VP8'),
    ];
    final sender = RTCRtpCapabilities(codecs: codecs);
    expect(CallVideo.supportsLive(sender), isFalse);
    codecs.add(RTCRtpCodecCapability(clockRate: 90000, mimeType: 'video/H264'));
    expect(CallVideo.supportsLive(sender), isTrue);
  });

  late _Sender sender;
  late CallVideo video;
  late List<Json> events;
  setUp(() {
    sender = _Sender();
    events = [];
    video = CallVideo(sender, () {}, events.add);
  });

  test(
    'share and resume start rear-facing on the same sender without audio',
    () async {
      for (var i = 0; i < 2; i++) {
        final stream = _Stream();
        final view = _Preview();
        await video.start(
          capture: (constraints) async {
            expect(constraints['audio'], isFalse);
            expect(constraints['video']['facingMode'], 'environment');
            expect(constraints['video']['width'], 1920);
            expect(constraints['video']['height'], 1080);
            expect(constraints['video']['frameRate'], 30);
            return stream;
          },
          renderer: () => view,
        );
        expect(video.preview, view);
        expect(view.srcObject, same(stream));
        final encoding = sender.parameters.encodings!.single;
        expect(encoding.scaleResolutionDownBy, 1.5);
        expect(encoding.maxFramerate, 15);
        expect(encoding.maxBitrate, 900000);
        expect(
          sender.parameters.degradationPreference,
          RTCDegradationPreference.MAINTAIN_RESOLUTION,
        );
        expect(sender.tracks.last, stream.track);
        expect(events.last['content'], contains('후면'));
        if (i == 0) {
          await video.stop();
        } else {
          stream.track.onEnded!();
          await pumpEventQueue();
        }
        expect(video.preview, isNull);
        expect(sender.tracks.last, isNull);
        expect(
          stream.track.stopped && stream.disposed && view.disposed,
          isTrue,
        );
        expect(events.last['content'], contains('과거'));
      }
      expect(events.map((e) => e['event_id']).toSet(), hasLength(4));
      expect(
        events.every(
          (e) =>
              e['type'] == 'session.instructions.append' &&
              e.containsKey('delegation_id') &&
              e['delegation_id'] == null,
        ),
        isTrue,
      );
    },
  );

  test('a smaller camera format is not downscaled twice', () async {
    final stream = _Stream();
    stream.track.settings = {'width': 720, 'height': 1280};
    await video.start(capture: (_) async => stream, renderer: _Preview.new);
    expect(sender.parameters.encodings!.single.scaleResolutionDownBy, 1.0);
    await video.stop();
  });

  test(
    'unsupported encoder settings retain the original camera budget',
    () async {
      for (final throws in [false, true]) {
        final configuring = sender.configuring = Completer<bool>();
        final stream = _Stream();
        final start = video.start(
          capture: (constraints) async {
            expect(constraints['video'], {
              'facingMode': 'environment',
              'width': 1280,
              'height': 720,
              'frameRate': 15,
            });
            return stream;
          },
          renderer: _Preview.new,
        );
        if (throws) {
          configuring.completeError(UnsupportedError('scale'));
        } else {
          configuring.complete(false);
        }
        await start;
        expect(sender.tracks.last, stream.track);
        await video.stop();
      }
    },
  );

  test('hanging up during encoder setup never opens the camera', () async {
    final configuring = sender.configuring = Completer<bool>();
    final starting = video.start(
      capture: (_) => fail('camera opened after hangup'),
    );
    await video.stop();
    configuring.complete(true);
    await starting;
    expect(sender.tracks, isEmpty);
    expect(events, isEmpty);
  });

  test('stop waits for detachment and releases even if it fails', () async {
    final stream = _Stream();
    final view = _Preview();
    await video.start(capture: (_) async => stream, renderer: () => view);
    final detach = sender.detach = Completer<void>();
    final stopping = expectLater(video.stop(), throwsStateError);
    await pumpEventQueue();
    expect(stream.track.stopped, isFalse);
    expect(view.disposed, isFalse);
    detach.completeError(StateError('sender closed'));
    await stopping;
    expect(stream.track.stopped && stream.disposed && view.disposed, isTrue);
    expect(video.busy, isFalse);
    expect(video.preview, isNull);
  });

  test('a pending permission request cannot publish after hangup', () async {
    final permission = Completer<MediaStream>();
    final stream = _Stream();
    final start = video.start(capture: (_) => permission.future);
    await video.start(capture: (_) => fail('duplicate capture'));
    await pumpEventQueue();
    await video.stop();
    permission.complete(stream);
    await start;
    expect(stream.track.stopped && stream.disposed, isTrue);
    expect(sender.tracks, isEmpty);
    expect(events, isEmpty);
    expect(video.busy, isFalse);
  });

  test(
    'permission and sender errors leave the camera off and retryable',
    () async {
      await expectLater(
        video.start(capture: (_) async => throw StateError('denied')),
        throwsStateError,
      );
      final stream = _Stream();
      final view = _Preview();
      sender.reject = true;
      await expectLater(
        video.start(capture: (_) async => stream, renderer: () => view),
        throwsStateError,
      );
      expect(stream.track.stopped && stream.disposed && view.disposed, isTrue);
      expect(video.busy, isFalse);
      expect(video.preview, isNull);
      expect(events, isEmpty);
    },
  );
}
