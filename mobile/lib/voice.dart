import 'dart:async';
import 'dart:convert';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'api.dart';
import 'call_history.dart';
import 'call_video.dart';
import 'call_cues.dart';
import 'voice_functions.dart';

class Call {
  Call(
    this.api,
    this.status,
    this.session, {
    VoiceExecutor? execute,
    required this.videoChanged,
  }) : functions = execute == null ? null : VoiceFunctions(execute);
  final VoiceFunctions? functions;
  Future<void> _tools(List<Json> calls) async {
    final events = await functions!.run(calls);
    if (!closed && events.isNotEmpty) await _send(events);
  }

  final void Function() videoChanged;
  CallVideo? video;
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

  Timer? _speech;
  void _speaking(String label) {
    _speech?.cancel();
    status(label);
    _speech = Timer(const Duration(milliseconds: 1400), () {
      if (!closed) status('듣고 있어요');
    });
  }

  Future<void> _outbox = Future<void>.value();

  Future<void> _send(List<Json> events) {
    return _outbox = _outbox
        .then((_) async {
          for (final event in events) {
            if (closed) return;
            await channel!.send(RTCDataChannelMessage(jsonEncode(event)));
          }
        })
        .catchError((_) {
          if (!closed) {
            close();
            status('연결이 끊어졌어요');
          }
        });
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
    // GPT-Live needs video in the first offer, even for voice-first calls.
    String? cameraSenderId;
    try {
      final capabilities = await getRtpSenderCapabilities('video');
      if (!closed && CallVideo.supportsLive(capabilities)) {
        final camera = await peer.addTransceiver(
          kind: RTCRtpMediaType.RTCRtpMediaTypeVideo,
          init: RTCRtpTransceiverInit(direction: TransceiverDirection.SendOnly),
        );
        cameraSenderId = camera.sender.senderId;
      }
    } catch (_) {
      // Voice is still available on devices without video support.
    }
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
      if (m.isBinary) return;
      final event = jsonDecode(m.text) as Json;
      session.record(event);
      switch (event['type']) {
        case 'session.started':
          connectTimer?.cancel();
          status('통화 연결됨');
          unawaited(cues.connected());
        case 'session.resumed':
          video?.report();
        case 'session.input_transcript.delta':
          _speaking('말씀하세요');
        case 'session.output_transcript.delta':
          _speaking('햄치가 말하는 중');
        case 'session.delegation.created':
          _speech?.cancel();
          status('생각하는 중');
        case 'response.event':
          final calls = functions?.receive(event);
          if (calls != null && calls.isNotEmpty) {
            _speech?.cancel();
            status('도구를 사용하는 중');
            unawaited(_tools(calls));
          } else if (event['event']?['type'] == 'response.failed') {
            _speaking('도구 처리 오류');
          }
        case 'session.closed':
          unawaited(close());
          status('통화가 끝났어요');
        case 'error':
          if (!session.connected || event['error']?['fatal'] == true) {
            unawaited(close());
          }
          status('음성 처리 오류');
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
    // flutter_webrtc defaults to OfferToReceiveVideo, which adds a second
    // video section. Use only the microphone and send-only camera above.
    final offer = await peer.createOffer({});
    await peer.setLocalDescription(offer);
    if (closed) return;
    final answer = await api.post('/voice', {
      'sdp': offer.sdp,
      if (functions != null) 'tools': 'agent-v1',
      'voice': api.memory.voice,
      'instructions': api.memory.instructions,
      'memory': api.memory.recall(''),
    });
    if (closed) return;
    await peer.setRemoteDescription(
      RTCSessionDescription(answer['sdp'], 'answer'),
    );
    if (closed) return;
    if (cameraSenderId != null) {
      try {
        // iOS identifies a transceiver by its MID, assigned during negotiation.
        final transceivers = await peer.getTransceivers();
        final negotiated = transceivers.firstWhere(
          (t) => t.sender.senderId == cameraSenderId,
        );
        if (await negotiated.getCurrentDirection() ==
                TransceiverDirection.SendOnly &&
            !closed) {
          video = CallVideo(negotiated.sender, videoChanged, (event) {
            if (!closed) unawaited(_send([event]));
          });
          videoChanged();
        }
      } catch (_) {
        // A rejected video section must not interrupt the audio session.
      }
    }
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
    _speech?.cancel();
    cues.stop();
    session.finish();
    timer?.cancel();
    await video?.stop().catchError((_) {});
    for (final track in stream?.getTracks() ?? <MediaStreamTrack>[]) {
      await track.stop();
    }
    await channel?.close();
    await pc?.close();
    await stream?.dispose();
    await pc?.dispose();
  }
}
