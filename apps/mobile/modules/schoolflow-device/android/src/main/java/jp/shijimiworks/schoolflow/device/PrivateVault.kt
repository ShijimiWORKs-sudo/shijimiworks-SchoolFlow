package jp.shijimiworks.schoolflow.device

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class DeviceFailure(val safeCode: String) : Exception(safeCode)
internal fun checkDevice(value: Boolean, code: String) { if (!value) throw DeviceFailure(code) }

/** No app-external storage, no plaintext values on disk. One new Keystore key per commit. */
internal class PrivateVault(context: Context) {
  val root = File(context.noBackupFilesDir, "schoolflow-parent-v1").apply { mkdirs() }
  val staging = File(root, "staging").apply { mkdirs() }
  val previews = File(root, "previews").apply { mkdirs() }
  private val objects = File(root, "objects").apply { mkdirs() }
  private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  private val prefix = "schoolflow.parent.v1."
  private val magic = byteArrayOf(83, 70, 86, 49)

  private fun name(key: String): String {
    checkDevice(key.isNotBlank() && key.length <= 240, "INVALID_KEY")
    return MessageDigest.getInstance("SHA-256").digest(key.toByteArray(StandardCharsets.UTF_8)).joinToString("") { "%02x".format(it) }
  }
  private fun objectFile(key: String) = File(objects, name(key) + ".box")
  private fun alias(bytes: ByteArray): String {
    checkDevice(bytes.size >= 64 && bytes.copyOfRange(0,4).contentEquals(magic), "VAULT_CORRUPT")
    val id = String(bytes,4,32,StandardCharsets.US_ASCII)
    checkDevice(id.matches(Regex("[a-f0-9]{32}")), "VAULT_CORRUPT")
    return prefix + id
  }
  @Synchronized fun get(key: String): ByteArray? {
    val file = objectFile(key)
    if (!file.exists() && !File(file.path + ".bak").exists()) return null
    val bytes = AtomicFile(file).readFully()
    val keyAlias = alias(bytes)
    val secret = store.getKey(keyAlias,null) as? SecretKey ?: throw DeviceFailure("VAULT_KEY_UNAVAILABLE")
    return try {
      Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE,secret,GCMParameterSpec(128,bytes.copyOfRange(36,48)))
        updateAAD(("SFV1:"+name(key)).toByteArray(StandardCharsets.US_ASCII))
        doFinal(bytes,48,bytes.size-48)
      }
    } catch (_: Exception) { throw DeviceFailure("VAULT_CORRUPT") }
    finally { bytes.fill(0) }
  }
  @Synchronized fun put(key: String, value: ByteArray) {
    checkDevice(value.size <= 24*1024*1024, "FILE_TOO_LARGE")
    val file = objectFile(key)
    val oldAlias = if (file.exists()) runCatching { alias(AtomicFile(file).readFully()) }.getOrNull() else null
    val id = UUID.randomUUID().toString().replace("-", "")
    val keyAlias = prefix + id
    val secret = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run {
      init(KeyGenParameterSpec.Builder(keyAlias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256).setRandomizedEncryptionRequired(true).build())
      generateKey()
    }
    val atomic = AtomicFile(file)
    var output: FileOutputStream? = null
    try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(Cipher.ENCRYPT_MODE,secret)
        updateAAD(("SFV1:"+name(key)).toByteArray(StandardCharsets.US_ASCII))
      }
      checkDevice(cipher.iv.size == 12, "VAULT_UNAVAILABLE")
      val encrypted = cipher.doFinal(value)
      output = atomic.startWrite()
      output.write(magic); output.write(id.toByteArray(StandardCharsets.US_ASCII)); output.write(cipher.iv); output.write(encrypted)
      atomic.finishWrite(output); output = null
      if (oldAlias != null && store.containsAlias(oldAlias)) store.deleteEntry(oldAlias)
    } catch (_: Exception) {
      if (output != null) atomic.failWrite(output)
      // If commit completed but cleanup failed, retain the current key for recovery.
      val committed = runCatching { file.exists() && alias(AtomicFile(file).readFully()) == keyAlias }.getOrDefault(false)
      if (!committed) runCatching { store.deleteEntry(keyAlias) }
      throw DeviceFailure("SAVE_FAILED")
    }
  }
  @Synchronized fun remove(key: String) {
    val file = objectFile(key)
    if (file.exists()) {
      val keyAlias = alias(AtomicFile(file).readFully())
      if (store.containsAlias(keyAlias)) store.deleteEntry(keyAlias)
    }
    AtomicFile(file).delete()
    checkDevice(!file.exists(), "DELETE_FAILED")
  }
  fun temporary(directory: File, suffix: String) = File(directory, UUID.randomUUID().toString()+suffix)
  fun clearDirectory(directory: File) {
    checkDevice(directory.canonicalFile.parentFile == root.canonicalFile, "INVALID_PATH")
    val children = directory.listFiles() ?: throw DeviceFailure("DELETE_FAILED")
    children.forEach { child ->
      checkDevice(child.canonicalFile.parentFile == directory.canonicalFile && child.isFile, "INVALID_PATH")
      checkDevice(child.delete() || !child.exists(), "DELETE_FAILED")
    }
  }
  @Synchronized fun cleanup() { clearDirectory(staging); clearDirectory(previews) }
  @Synchronized fun recoverKeys() {
    val referenced = mutableSetOf<String>()
    val files = objects.listFiles() ?: throw DeviceFailure("VAULT_UNAVAILABLE")
    files.filter { it.name.endsWith(".box") || it.name.endsWith(".box.bak") }.forEach {
      val file = if(it.name.endsWith(".bak")) File(it.path.removeSuffix(".bak")) else it
      // AtomicFile resolves an interrupted commit before deciding which key to retain.
      // A failed read is not evidence that its key is orphaned. Abort the whole
      // sweep before deleting any key if even one committed object is unreadable.
      referenced.add(alias(AtomicFile(file).readFully()))
    }
    store.aliases().toList().filter { it.startsWith(prefix) && it !in referenced }.forEach { store.deleteEntry(it) }
  }
  @Synchronized fun reset() {
    // Key deletion first makes surviving ciphertext unreadable even if file removal fails.
    store.aliases().toList().filter { it.startsWith(prefix) }.forEach { store.deleteEntry(it) }
    clearDirectory(objects); cleanup()
  }
}
