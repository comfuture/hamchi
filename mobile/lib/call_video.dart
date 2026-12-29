import 'dart:async';
import 'dart:math' as math;
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'api.dart';

/// A single, pre-negotiated sender for the lifetime of a voice call.
class CallVideo {
  CallVideo(this.sender, this.changed, this.send);
  static const _previewWidth = 1920;
  static const _sendWidth = 1280;
  static const _sendFps = 15;
  final RTCRtpSender sender;
  final void Function() changed;
  final void Function(Json) send;

  // A device can decode H.264 without having the encoder GPT-Live needs.
  static bool supportsLive(RTCRtpCapabilities capabilities) =>
      capabilities.codecs?.any(
        (codec) => codec.mimeType.toLowerCase() == 'video/h264',
      ) ??
      false;

  RTCVideoRenderer? preview;
  bool front = false;
  bool busy = false;
  bool _wanted = false;
  int _update = 0;

  void report() {
    if (_update == 0 && preview == null) return;
    send({
      'type': 'session.instructions.append',
      'event_id': 'camera_${++_update}',
      'delegation_id': null,
      'content': preview == null
          ? '카메라 공유가 끝났습니다. 이전 영상은 과거 기록입니다. 현재 화면은 볼 수 없다고 답하세요. 변경 자체는 알리지 마세요.'
          : '${front ? "전면" : "후면"} 카메라를 공유합니다. 지금부터 들어오는 새 영상으로 현재 장면을 설명하세요. 변경 자체는 알리지 마세요.',
    });
  }

  Future<void> start({
    Future<MediaStream> Function(Map<String, dynamic>)? capture,
    RTCVideoRenderer Function()? renderer,
  }) async {
    if (busy || preview != null) return;
    busy = _wanted = true;
    changed();
    MediaStream? stream;
    RTCVideoRenderer? view;
    try {
      // Keep the original capture budget if the encoder can't scale separately.
      final fullSize = await _configureSender(_previewWidth);
      if (!_wanted) return;
      stream = await (capture ?? navigator.mediaDevices.getUserMedia)({
        'audio': false,
        'video': {
          'facingMode': 'environment',
          'width': fullSize ? _previewWidth : _sendWidth,
          'height': fullSize ? 1080 : 720,
          'frameRate': fullSize ? 30 : _sendFps,
        },
      });
      if (!_wanted) return;
      final track = stream.getVideoTracks().first;
      track.onEnded = () => unawaited(stop().catchError((_) {}));
      view = (renderer ?? RTCVideoRenderer.new)();
      await view.initialize();
      if (!_wanted) return;
      await view.setSrcObject(stream: stream);
      if (!_wanted) return;
      if (fullSize) {
        // Some cameras pick a smaller supported format than requested.
        final settings = track.getSettings();
        final longEdge = math.max(
          settings['width'] as num? ?? _previewWidth,
          settings['height'] as num? ?? 1080,
        );
        if (longEdge != _previewWidth) {
          await _configureSender(longEdge);
          if (!_wanted) return;
        }
      }
      await sender.replaceTrack(track);
      if (!_wanted) {
        await sender.replaceTrack(null);
        return;
      }
      preview = view;
      front = false;
      report();
    } finally {
      try {
        if (preview == null) await _release(stream, view);
      } finally {
        busy = false;
        changed();
      }
    }
  }

  // Scale at the encoder so the local renderer keeps the camera resolution.
  Future<bool> _configureSender(num longEdge) async {
    final parameters = sender.parameters;
    final encodings = parameters.encodings;
    if (encodings == null || encodings.isEmpty) return false;
    parameters.degradationPreference =
        RTCDegradationPreference.MAINTAIN_RESOLUTION;
    for (final encoding in encodings) {
      encoding.scaleResolutionDownBy = math.max(1.0, longEdge / _sendWidth);
      encoding.maxFramerate = _sendFps;
    }
    try {
      return await sender.setParameters(parameters);
    } catch (_) {
      // Native WebRTC can also throw when sender parameters are unsupported.
      return false;
    }
  }

  Future<void> flip() async {
    final view = preview;
    if (view == null || busy) return;
    busy = true;
    changed();
    try {
      final facing = await Helper.switchCamera(
        view.srcObject!.getVideoTracks().first,
      );
      if (preview != view) return;
      front = facing;
      report();
    } finally {
      if (preview == view) {
        busy = false;
        changed();
      }
    }
  }

  Future<void> stop() async {
    _wanted = false;
    final view = preview;
    if (view == null) return;
    preview = null;
    busy = true;
    changed();
    report();
    try {
      try {
        await sender.replaceTrack(null);
      } finally {
        await _release(view.srcObject, view);
      }
    } finally {
      busy = false;
      changed();
    }
  }

  Future<void> _release(MediaStream? stream, RTCVideoRenderer? view) async {
    final tracks = stream?.getTracks() ?? <MediaStreamTrack>[];
    for (final track in tracks) {
      track.onEnded = null;
    }
    try {
      await Future.wait([for (final track in tracks) track.stop()]);
    } finally {
      await Future.wait([
        if (stream != null) stream.dispose(),
        if (view != null) view.dispose(),
      ]);
    }
  }
}
