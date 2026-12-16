import Flutter
import Security
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "HamchiSigning")!
    FlutterMethodChannel(name: "hamchi/signing", binaryMessenger: registrar.messenger())
      .setMethodCallHandler { call, result in
        guard let args = call.arguments as? [String: String], let alias = args["alias"],
              let key = Self.signingKey(alias) else {
          result(FlutterError(code: "key", message: "Device key unavailable", details: nil))
          return
        }
        var bytes: CFData?
        switch call.method {
        case "publicKey":
          if let pub = SecKeyCopyPublicKey(key) {
            bytes = SecKeyCopyExternalRepresentation(pub, nil)
          }
        case "sign":
          if let message = args["message"] {
            bytes = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256,
                                          Data(message.utf8) as CFData, nil)
          }
        default:
          result(FlutterMethodNotImplemented)
          return
        }
        guard let bytes else {
          result(FlutterError(code: "sign", message: "Signing failed", details: nil))
          return
        }
        result((bytes as Data).base64EncodedString())
      }
  }

  private static func signingKey(_ alias: String) -> SecKey? {
    let tag = Data(("kim.changkyun.hamchi." + alias).utf8)
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecAttrApplicationTag as String: tag,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecReturnRef as String: true,
    ]
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecSuccess { return (found as! SecKey) }
    guard status == errSecItemNotFound else { return nil }

    var attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
    ]
    var privateAttrs: [String: Any] = [
      kSecAttrIsPermanent as String: true,
      kSecAttrApplicationTag as String: tag,
    ]
    #if targetEnvironment(simulator)
      privateAttrs[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    #else
      attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
      guard let acl = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                       .privateKeyUsage, nil) else { return nil }
      privateAttrs[kSecAttrAccessControl as String] = acl
    #endif
    attributes[kSecPrivateKeyAttrs as String] = privateAttrs
    return SecKeyCreateRandomKey(attributes as CFDictionary, nil)
  }
}
