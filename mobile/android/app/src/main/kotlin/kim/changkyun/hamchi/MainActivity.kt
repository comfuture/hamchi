package kim.changkyun.hamchi

import android.app.NotificationManager
import android.app.NotificationChannel
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.StandardIntegrityManager.PrepareIntegrityTokenRequest
import com.google.android.play.core.integrity.StandardIntegrityManager.StandardIntegrityTokenRequest
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.installations.FirebaseInstallations
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

class MainActivity : FlutterActivity() {
    private var notifications: MethodChannel? = null
    private var notificationPermission: MethodChannel.Result? = null

    private fun taskFrom(intent: Intent?): String? {
        val id = intent?.getStringExtra("hamchi_task") ?: return null
        intent.removeExtra("hamchi_task")
        return id.takeIf { it.matches(Regex("[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}")) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        taskFrom(intent)?.let { notifications?.invokeMethod("open", it) }
    }

    // Android does not let an app raise the importance of an existing channel.
    // FCM falls back to the manifest's "tasks" channel for older installations
    // and people who customized their original channel.
    @android.annotation.TargetApi(26)
    private fun taskChannel(manager: NotificationManager): NotificationChannel {
        val id = "task_results"
        manager.getNotificationChannel(id)?.let { return it }
        val legacy = manager.getNotificationChannel("tasks")
        if (legacy != null && (
            legacy.importance != NotificationManager.IMPORTANCE_DEFAULT ||
            legacy.sound != Settings.System.DEFAULT_NOTIFICATION_URI ||
            legacy.shouldVibrate() || legacy.canBypassDnd() ||
            Build.VERSION.SDK_INT < 30 || legacy.hasUserSetImportance() || legacy.hasUserSetSound()
        )) return legacy
        manager.createNotificationChannel(
            NotificationChannel(id, "작업 결과", NotificationManager.IMPORTANCE_HIGH)
        )
        return manager.getNotificationChannel(id)
    }

    private fun openNotificationSettings(): Boolean {
        val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
        if (Build.VERSION.SDK_INT >= 26) {
            val manager = getSystemService(NotificationManager::class.java)
            val channel = taskChannel(manager)
            val blockedChannel = manager.areNotificationsEnabled() &&
                channel.importance == NotificationManager.IMPORTANCE_NONE
            val screen = if (blockedChannel) Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS
                else Settings.ACTION_APP_NOTIFICATION_SETTINGS
            val settings = Intent(screen).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            if (blockedChannel) settings.putExtra(Settings.EXTRA_CHANNEL_ID, channel.id)
            if (runCatching { startActivity(settings) }.isSuccess) return true
        }
        return runCatching { startActivity(details) }.isSuccess
    }

    private fun registration(result: MethodChannel.Result, prompt: Boolean) {
        if (FirebaseApp.getApps(this).isEmpty()) {
            result.success(null)
            return
        }
        if (Build.VERSION.SDK_INT >= 26) {
            val manager = getSystemService(NotificationManager::class.java)
            if (taskChannel(manager).importance == NotificationManager.IMPORTANCE_NONE) {
                result.success("")
                return
            }
        }
        if (prompt && Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != 0 &&
            notificationPermission == null) {
            notificationPermission = result
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 424)
            return
        }
        if (Build.VERSION.SDK_INT >= 24 && getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() != true) {
            result.success("")
            return
        }
        FirebaseMessaging.getInstance().register()
            .onSuccessTask { FirebaseInstallations.getInstance().id }
            .addOnCompleteListener {
                if (it.isSuccessful) {
                    result.success(it.result)
                } else {
                    val reason = it.exception?.let { e -> e.cause ?: e }
                    val code = reason?.message?.takeIf { text -> text.matches(Regex("[A-Z_]{3,48}")) }
                    android.util.Log.w("HamchiPush", "Registration failed: ${reason?.javaClass?.simpleName} ${code.orEmpty()}")
                    result.success(null)
                }
            }
    }

    private var tone: AudioTrack? = null
    private fun stopTone() {
        tone?.release()
        tone = null
    }

    override fun onDestroy() {
        stopTone()
        super.onDestroy()
    }

    private var permissionCallback: MethodChannel.Result? = null

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == 424) {
            notificationPermission?.let { registration(it, false) }
            notificationPermission = null
        }
        if (requestCode == 423) {
            permissionCallback?.success(results.firstOrNull() == 0)
            permissionCallback = null
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hamchi/integrity")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "installedByPlay" -> {
                        @Suppress("DEPRECATION")
                        val installer = runCatching {
                            if (Build.VERSION.SDK_INT >= 30) {
                                packageManager.getInstallSourceInfo(packageName).installingPackageName
                            } else {
                                packageManager.getInstallerPackageName(packageName)
                            }
                        }.getOrNull()
                        result.success(installer == "com.android.vending")
                    }
                    "token" -> {
                        val hash = call.arguments as String
                        val manager = IntegrityManagerFactory.createStandard(applicationContext)
                        val prepare = PrepareIntegrityTokenRequest.builder()
                            .setCloudProjectNumber(142027177188L)
                            .build()
                        manager.prepareIntegrityToken(prepare)
                            .onSuccessTask { provider ->
                                provider.request(StandardIntegrityTokenRequest.builder()
                                    .setRequestHash(hash).build())
                            }
                            .addOnSuccessListener { result.success(it.token()) }
                            .addOnFailureListener { result.error("integrity", "Play verification failed", null) }
                    }
                    else -> result.notImplemented()
                }
            }
        notifications = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hamchi/notifications")
        notifications?.setMethodCallHandler { call, result ->
            when (call.method) {
                "initial" -> result.success(taskFrom(intent))
                "settings" -> result.success(openNotificationSettings())
                "fid" -> registration(result, call.arguments == true)
                else -> result.notImplemented()
            }
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hamchi/tones")
            .setMethodCallHandler { call, result ->
                stopTone()
                try {
                    if (call.method != "stop") {
                        val wav = call.arguments as ByteArray
                        val size = wav.size - 44
                        val track = AudioTrack.Builder()
                            .setAudioAttributes(AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION_SIGNALLING)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                            .setAudioFormat(AudioFormat.Builder().setSampleRate(16000)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                            .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(size).build()
                        tone = track
                        check(track.write(wav, 44, size) == size)
                        if (call.method == "ring") track.setLoopPoints(0, size / 2, -1)
                        track.play()
                    }
                    result.success(null)
                } catch (e: Exception) {
                    stopTone()
                    result.error("audio", "Tone unavailable", null)
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hamchi/audio")
            .setMethodCallHandler { call, result ->
                val permission = android.Manifest.permission.BLUETOOTH_CONNECT
                when {
                    call.method != "bluetooth" -> result.notImplemented()
                    android.os.Build.VERSION.SDK_INT < 31 || checkSelfPermission(permission) == 0 -> result.success(true)
                    permissionCallback != null -> result.success(false)
                    else -> {
                        permissionCallback = result
                        requestPermissions(arrayOf(permission), 423)
                    }
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hamchi/signing")
            .setMethodCallHandler { call, result ->
                try {
                    val alias = "hamchi." + requireNotNull(call.argument<String>("alias"))
                    val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
                    if (!keys.containsAlias(alias)) {
                        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
                        generator.initialize(
                            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                                .setDigests(KeyProperties.DIGEST_SHA256)
                                .build()
                        )
                        generator.generateKeyPair()
                    }
                    val bytes = when (call.method) {
                        // The P-256 SPKI ends with the uncompressed X9.63 point.
                        "publicKey" -> keys.getCertificate(alias).publicKey.encoded.takeLast(65).toByteArray()
                        "sign" -> Signature.getInstance("SHA256withECDSA").run {
                            initSign(keys.getKey(alias, null) as PrivateKey)
                            update(requireNotNull(call.argument<String>("message")).toByteArray())
                            sign()
                        }
                        else -> return@setMethodCallHandler result.notImplemented()
                    }
                    result.success(Base64.encodeToString(bytes, Base64.NO_WRAP))
                } catch (e: Exception) {
                    result.error("sign", "Device key unavailable", null)
                }
            }
    }
}
