import 'dart:async';
import 'dart:convert';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:http/http.dart' as http;
import 'api.dart';

class Call {
  Call(this.api, this.status, this.transcript);
  final Api api;
  final void Function(String) status;
  final void Function(bool, String) transcript;
  RTCPeerConnection? pc;
  MediaStream? stream;
  RTCDataChannel? channel;
  bool closed = false;
  bool _muted = false;
  Timer? timer;
  Future<void> start() async {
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
    await peer.addTrack(input.getAudioTracks().first, input);
    channel = await peer.createDataChannel('oai-events', RTCDataChannelInit());
    channel!.onMessage = (m) {
      if (closed) return;
      final event = jsonDecode(m.text);
      switch (event['type']) {
        case 'session.created':
          status('듣고 있어요');
          break;
        case 'input_audio_buffer.speech_started':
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
        case 'conversation.item.input_audio_transcription.completed':
          transcript(true, event['transcript']);
          break;
        case 'response.output_audio_transcript.done':
          transcript(false, event['transcript']);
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
    final key = await api.post('/voice', {});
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
