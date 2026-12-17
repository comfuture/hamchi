import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import 'style.dart';

enum ChatAttachment {
  camera(Icons.photo_camera_outlined, '사진 찍기'),
  gallery(Icons.photo_library_outlined, '앨범에서 선택'),
  connector(Icons.link, '커넥터 추가');

  const ChatAttachment(this.icon, this.label);
  final IconData icon;
  final String label;
}

Future<ChatAttachment?> chooseAttachment(BuildContext context) =>
    showModalBottomSheet<ChatAttachment>(
      context: context,
      backgroundColor: surface,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            for (final action in ChatAttachment.values)
              ListTile(
                leading: Icon(action.icon, color: lilac),
                title: Text(action.label, style: bold),
                onTap: () => Navigator.pop(context, action),
              ),
          ],
        ),
      ),
    );

Future<Uint8List?> pickChatPhoto(ImageSource source) async {
  final file = await ImagePicker().pickImage(
    source: source,
    maxWidth: 1280,
    maxHeight: 1280,
    requestFullMetadata: false,
  );
  return file == null ? null : preparePhoto(file);
}

// Send only the rendered pixels, without EXIF, location or the local file name.
Future<Uint8List> preparePhoto(XFile file) async {
  if (await file.length() > 16 * 1024 * 1024) throw const FormatException();
  final codec = await ui.instantiateImageCodec(await file.readAsBytes());
  try {
    final frame = await codec.getNextFrame();
    try {
      final png = await frame.image.toByteData(format: ui.ImageByteFormat.png);
      if (png == null || png.lengthInBytes > 6 * 1024 * 1024) {
        throw const FormatException();
      }
      return png.buffer.asUint8List(png.offsetInBytes, png.lengthInBytes);
    } finally {
      frame.image.dispose();
    }
  } finally {
    codec.dispose();
  }
}

class PhotoPreview extends StatelessWidget {
  const PhotoPreview(this.photo, this.remove, {super.key});
  final Uint8List photo;
  final VoidCallback remove;

  @override
  Widget build(BuildContext context) => Align(
    alignment: Alignment.centerLeft,
    child: Padding(
      padding: const EdgeInsets.only(left: 20),
      child: Stack(
        alignment: Alignment.topRight,
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: Image.memory(
              photo,
              width: 84,
              height: 84,
              fit: BoxFit.cover,
              cacheWidth: 240,
              semanticLabel: '첨부한 사진',
            ),
          ),
          Round(Icons.close, remove, '사진 삭제', size: 34, fill: Colors.black54),
        ],
      ),
    ),
  );
}

// Android may recreate the activity while the external picker is open.
Future<Uint8List?> recoverChatPhoto() async {
  final lost = await ImagePicker().retrieveLostData();
  if (lost.exception case final error?) throw error;
  final file = lost.files?.firstOrNull;
  return file == null ? null : preparePhoto(file);
}
