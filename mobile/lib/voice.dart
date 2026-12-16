import 'dart:async';
import 'dart:convert';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:http/http.dart' as http;
import 'api.dart';
import 'call_history.dart';
import 'call_cues.dart';

class Call {
  Call(this.api, this.status, this.session);
  final Api api;
  final void Function(String) status;
  final CallSession session;
  RTCPeerConnection? pc;
  MediaStream? stream;
  RTCDataChannel? channel;
  bool closed = false;
  bool _muted = false;
  final cues = CallCues();
  Timer? timer, connectTimer;

  Future<void> _greet() async {
    if (closed) return;
    try {
      await channel!.send(
        RTCDataChannelMessage(
          jsonEncode({
            'type': 'response.create',
            'response': {
              'instructions':
                  '밝고 다정한 한국어로 “안녕하세요, 햄치예요! 무엇을 도와드릴까요?”라고 한 번만 짧게 인사한 뒤 사용자의 말을 기다려 주세요.',
            },
          }),
        ),
      );
    } catch (_) {
      if (!closed) status('듣고 있어요');
    }
  }

  Future<void> start() async {
    cues.start();
    connectTimer = Timer(const Duration(seconds: 40), () {
      if (!closed && !session.connected) {
        close();
        status('연결 시간이 초과됐어요');
      }
    });
    final input = await navigator.mediaDevices.getUserMedia({
      'audio': {'echoCancellation': true, 'noiseSuppression': true},
      'video': false,
    });
    if (closed) {
      for (final track in input.getTracks()) {
        await track.stop();
      }
      await input.dispose();
      return;
    }
    stream = input;
    mute(_muted);
    final peer = await createPeerConnection({});
    if (closed) {
      await peer.close();
      return;
    }
    pc = peer;
    peer.onTrack = (event) {
      if (!closed && event.track.kind == 'audio') event.track.enabled = true;
    };
    await peer.addTrack(input.getAudioTracks().first, input);
    if (closed) return;
    final data = await peer.createDataChannel(
      'oai-events',
      RTCDataChannelInit(),
    );
    if (closed) {
      await data.close();
      return;
    }
    channel = data;
    channel!.onMessage = (m) {
      if (closed) return;
      final event = jsonDecode(m.text);
      session.record(event);
      switch (event['type']) {
        case 'session.created':
          connectTimer?.cancel();
          status('통화 연결됨');
          unawaited(cues.connected(_greet));
          break;
        case 'response.created':
          cues.speechStarted();
          break;
        case 'input_audio_buffer.speech_started':
          cues.speechStarted();
          status('말씀하세요');
          break;
        case 'input_audio_buffer.speech_stopped':
          status('생각하는 중');
          break;
        case 'response.output_audio_transcript.delta':
          status('햄치가 말하는 중');
          break;
        case 'output_audio_buffer.stopped':
          status('듣고 있어요');
          break;
        case 'error':
          status('음성 처리 오류');
          break;
      }
    };
    peer.onConnectionState = (s) {
      if (!closed &&
          (s == RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
              s == RTCPeerConnectionState.RTCPeerConnectionStateDisconnected)) {
        close();
        status('연결이 끊어졌어요');
      }
    };
    final offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    if (closed) return;
    final key = await api.post('/voice', {
      'voice': api.memory.voice,
      'instructions': api.memory.instructions,
    });
    if (closed) return;
    final r = await http
        .post(
          Uri.https('api.openai.com', '/v1/realtime/calls'),
          body: offer.sdp,
          headers: {
            'Authorization': 'Bearer ${key['value']}',
            'Content-Type': 'application/sdp',
          },
        )
        .timeout(const Duration(seconds: 18));
    if (closed) return;
    if (r.statusCode != 201 && r.statusCode != 200) throw Exception('Realtime');
    await peer.setRemoteDescription(RTCSessionDescription(r.body, 'answer'));
    if (closed) return;
    await Helper.setSpeakerphoneOn(false);
    if (closed) return;
    timer = Timer(const Duration(minutes: 5), () {
      if (!closed) {
        close();
        status('통화가 끝났어요');
      }
    });
  }

  void mute(bool muted) {
    _muted = muted;
    for (final t in stream?.getAudioTracks() ?? <MediaStreamTrack>[]) {
      t.enabled = !muted;
    }
  }

  Future<void> close() async {
    if (closed) return;
    closed = true;
    connectTimer?.cancel();
    cues.stop();
    session.finish();
    timer?.cancel();
    for (final track in stream?.getTracks() ?? <MediaStreamTrack>[]) {
      await track.stop();
    }
    await channel?.close();
    await pc?.close();
    await stream?.dispose();
    await pc?.dispose();
  }
}
