package kim.changkyun.hamchi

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
    private var permissionCallback: MethodChannel.Result? = null

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == 423) {
            permissionCallback?.success(results.firstOrNull() == 0)
            permissionCallback = null
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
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
