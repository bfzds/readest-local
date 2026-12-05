package com.readest.native_bridge

import android.Manifest
import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.os.Bundle
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import android.util.Log
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.view.View
import android.view.KeyEvent
import android.view.WindowManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.PixelCopy
import android.webkit.WebView
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.fonts.SystemFonts
import android.graphics.fonts.Font
import androidx.core.view.WindowCompat
import androidx.core.app.ActivityCompat
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.JSObject
import app.tauri.plugin.JSArray
import app.tauri.plugin.Plugin
import app.tauri.plugin.Invoke
import org.json.JSONArray
import java.io.*
import kotlin.math.abs
import kotlinx.coroutines.*

@InvokeArg
class LanHostArgs { var active: Boolean = false }

@InvokeArg
class LanPowerArgs { var request: Boolean = false }

@InvokeArg
class AuthRequestArgs {
    var authUrl: String? = null
    var callbackUrl: String? = null
}

@InvokeArg
class CopyURIRequestArgs {
    var uri: String? = null
    var dst: String? = null
}

@InvokeArg
class DocumentTreeRequestArgs {
    lateinit var uri: String
    var extensions: Array<String> = emptyArray()
}

@InvokeArg
class SaveImageToGalleryRequestArgs {
    var srcPath: String? = null
    var fileName: String? = null
    var mimeType: String? = null
    var albumName: String? = null
}

@InvokeArg
class InstallPackageRequestArgs {
    var path: String? = null
}

@InvokeArg
class SetSystemUIVisibilityRequestArgs {
    var visible: Boolean? = false
    var darkMode: Boolean? = false
}

@InvokeArg
class InterceptKeysRequestArgs {
    var volumeKeys: Boolean? = null
    var backKey: Boolean? = null
    var pageTurnerKeys: Boolean? = null
    var learnMode: Boolean? = null
}

@InvokeArg
class SetSelectionSuppressedArgs {
    var target: String? = null
    var suppressed: Boolean = false
}

@InvokeArg
class LockScreenOrientationRequestArgs {
    var orientation: String? = null
}

@InvokeArg
class SetScreenBrightnessRequestArgs {
    var brightness: Double? = null // 0.0 to 1.0
}

@InvokeArg
class OpenExternalUrlArgs {
    var url: String? = null
}

@InvokeArg
class ShowLookupPopoverArgs {
    var word: String? = null
}

@InvokeArg
class FetchProductsRequestArgs {
    val productIds: List<String>? = null
}

@InvokeArg
class PurchaseProductRequestArgs {
    val productId: String? = null
}

@InvokeArg
class UpdateReadingWidgetBookArgs {
    var hash: String = ""
    var title: String = ""
    var author: String = ""
    var percent: Int = 0
    var coverPath: String = ""
}

@InvokeArg
class CaptureWebviewRegionArgs {
    var x: Float = 0f
    var y: Float = 0f
    var width: Float = 0f
    var height: Float = 0f
}

@InvokeArg
class UpdateReadingWidgetTtsArgs {
    var active: Boolean = false
    var playing: Boolean = false
}

@InvokeArg
class UpdateReadingWidgetRequestArgs {
    var books: List<UpdateReadingWidgetBookArgs> = emptyList()
    var sectionTitle: String = ""
    var emptyTitle: String = ""
    // Nullable — omitted from the snapshot when the caller does not send a tts object.
    // Note: Tauri parseArgs uses Gson for deserialization; a nullable nested @InvokeArg
    // field is set to null when the key is absent from the JSON payload, which is the
    // expected behavior. If deserialization issues arise at runtime, fall back to two
    // flat optional fields (ttsActive: Boolean? / ttsPlaying: Boolean?).
    var tts: UpdateReadingWidgetTtsArgs? = null
}

data class ProductData(
    val id: String,
    val title: String,
    val description: String,
    val price: String,
    val priceCurrencyCode: String?,
    val priceAmountMicros: Long,
    val productType: String
)

data class PurchaseData(
    val productId: String,
    val orderId: String,
    val purchaseToken: String,
    val purchaseDate: String,
    val purchaseState: String,
    val platform: String = "android"
)

interface KeyDownInterceptor {
    fun interceptVolumeKeys(enabled: Boolean)
    fun interceptBackKey(enabled: Boolean)
    fun interceptPageTurnerKeys(enabled: Boolean)
    fun setKeyLearnMode(enabled: Boolean)
}

@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.MANAGE_EXTERNAL_STORAGE], alias = "manageStorage"),
  ]
)
class NativeBridgePlugin(private val activity: Activity): Plugin(activity) {
    private val implementation = NativeBridge()
    private var webViewRef: WebView? = null
    private val billingManager by lazy {
        BillingManager(activity)
    }
    // Scope for offloading blocking @Command I/O (file copy, package
    // install, font scan, dictionary lookup) off the plugin command thread.
    // Cancelled in onDestroy so in-flight work can't resolve into — or leak —
    // a dead Activity.
    private val pluginScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var pendingFolderPickerInvoke: Invoke? = null
    private var pendingStorageInvoke: Invoke? = null

    private var sensorManager: SensorManager? = null
    private var ambientLightListening = false
    private var lastEmittedLux: Float = Float.NaN
    private val ambientLightListener = object : SensorEventListener {
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

        override fun onSensorChanged(event: SensorEvent?) {
            val lux = event?.values?.getOrNull(0) ?: return
            // Skip tiny noise so JS hysteresis is not flooded (~SENSOR_DELAY_NORMAL).
            if (!lastEmittedLux.isNaN() && abs(lux - lastEmittedLux) < 0.5f) return
            lastEmittedLux = lux
            val payload = JSObject()
            payload.put("lux", lux.toDouble())
            // Deliberately NOT emitOrQueue: that queue is for one-shot events
            // like shared-intent that must survive until JS registers. This is
            // a continuous stream, so a sample nobody is listening for is
            // worthless and queueing it would grow without bound whenever the
            // sensor outlives the listener (e.g. the WebView renderer dies).
            triggerEvent("ambient-light", payload)
        }
    }

    override fun onDestroy() {
        LanLibraryService.setActive(activity, false)
        stopAmbientLightUpdatesInternal()
        pendingFolderPickerInvoke?.reject("Folder picker closed with activity; select the folder again")
        pendingFolderPickerInvoke = null
        pendingStorageInvoke?.reject("Storage permission request interrupted")
        pendingStorageInvoke = null
        pluginScope.cancel()
        activity.application.unregisterActivityLifecycleCallbacks(lifecycleCallbacks)
        if (instance === this) {
            SelectionMenuSuppressor.suppressed = false
            instance = null
        }
    }

    @Command
    fun lan_power_access(invoke: Invoke) {
        val request = invoke.parseArgs(LanPowerArgs::class.java).request
        activity.runOnUiThread {
            try {
                val allowed = activity.getSystemService(android.os.PowerManager::class.java)
                    .isIgnoringBatteryOptimizations(activity.packageName)
                if (request && !allowed) {
                    activity.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:${activity.packageName}")))
                }
                invoke.resolve(JSObject().apply { put("allowed", allowed) })
            } catch (e: Exception) {
                invoke.reject("Could not open battery settings", e)
            }
        }
    }

    @Command
    fun set_lan_host_active(invoke: Invoke) {
        val active = invoke.parseArgs(LanHostArgs::class.java).active
        activity.runOnUiThread {
            try {
                LanLibraryService.setActive(activity, active)
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("Cannot start LAN library sharing", e)
            }
        }
    }

    companion object {
        private const val REQUEST_MANAGE_STORAGE = 1001
        private const val FOLDER_PICKER_REQUEST_CODE = 1002
        private const val FILE_PICKER_REQUEST_CODE = 1003
        var pendingInvoke: Invoke? = null
        private var pendingAuthCallbackTarget: OAuthCallbackTarget? = null
        // A file-picker result can be delivered to a MainActivity that was
        // recreated after the process died behind the system picker (#1217).
        // onActivityResult then fires before Tauri has instantiated this
        // plugin, so the raw Intent is stashed here and drained in load().
        private var pendingFilePickerData: Intent? = null
        private var instance: NativeBridgePlugin? = null
        fun getInstance(): NativeBridgePlugin? = instance

        fun deliverActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
            val plugin = instance
            if (plugin != null) {
                plugin.handleActivityResult(requestCode, resultCode, data)
            } else if (requestCode == FILE_PICKER_REQUEST_CODE &&
                resultCode == Activity.RESULT_OK && data != null) {
                pendingFilePickerData = data
            }
        }
    }

    override fun load(webView: WebView) {
        instance = this
        webViewRef = webView
        super.load(webView)
        activity.application.registerActivityLifecycleCallbacks(lifecycleCallbacks)
        handleIntent(activity.intent)
        pendingFilePickerData?.let { data ->
            pendingFilePickerData = null
            emitFilePickerResult(data)
        }
    }

    override fun onNewIntent(intent: Intent) {
        handleIntent(intent)
    }

    // Tauri declares Plugin.onResume but never registers the observer that calls it.
    private val lifecycleCallbacks = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityResumed(resumed: Activity) {
            if (resumed === activity) releaseBrightnessOverride()
        }

        override fun onActivityCreated(a: Activity, b: Bundle?) {}
        override fun onActivityStarted(a: Activity) {}
        override fun onActivityPaused(a: Activity) {}
        override fun onActivityStopped(a: Activity) {}
        override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
        override fun onActivityDestroyed(a: Activity) {}
    }

    // The system owns brightness across a background trip: drop our window
    // override on resume and keep whatever brightness the system shows now.
    private fun releaseBrightnessOverride() {
        val layoutParams = activity.window.attributes
        layoutParams.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        activity.window.attributes = layoutParams
    }

    private fun handleIntent(intent: Intent?) {
        if (intent == null) return
        Log.d("NativeBridgePlugin", "Received intent: action=${intent.action} data=${intent.data}")

        // OAuth callback uses a custom scheme on intent.data and is handled
        // separately from any user-shared content.
        intent.data?.let { uri ->
            if (pendingAuthCallbackTarget?.matches(uri.toString()) == true) {
                val result = JSObject().apply {
                    put("redirectUrl", uri.toString())
                }
                pendingInvoke?.resolve(result)
                pendingInvoke = null
                pendingAuthCallbackTarget = null
                return
            }
        }

        when (intent.action) {
            Intent.ACTION_VIEW -> {
                // "Open with Readest": the OS hands us a single content://
                // (or file://) URI on `intent.data`. Take the persistable
                // permission so we can read it through any subsequent app
                // launch, then forward it to the JS side via the existing
                // shared-intent channel — without this trigger, the URI
                // silently dies in Kotlin and the user just sees the
                // library splash with nothing happening.
                val uri = intent.data ?: return
                tryTakePersistableReadPermission(uri)
                emitSharedIntent("VIEW", listOf(uri))
            }

            Intent.ACTION_SEND -> {
                // System share-sheet → "Send to Readest" (single file).
                // The URI lives on EXTRA_STREAM, not on intent.data, which
                // is why the previous data-only handler never saw share
                // captures at all.
                val uri = getExtraStream(intent) ?: return
                tryTakePersistableReadPermission(uri)
                emitSharedIntent("SEND", listOf(uri))
            }

            Intent.ACTION_SEND_MULTIPLE -> {
                val uris = getExtraStreamList(intent)
                if (uris.isEmpty()) return
                uris.forEach { tryTakePersistableReadPermission(it) }
                emitSharedIntent("SEND", uris)
            }
        }
    }

    private fun tryTakePersistableReadPermission(uri: Uri) {
        // Only content:// URIs support persistable permissions; file://
        // URIs are accessible directly and would throw SecurityException
        // here. Skip the call rather than swallow noisy logs.
        if (uri.scheme != "content") return
        try {
            activity.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
        } catch (e: SecurityException) {
            Log.w("NativeBridgePlugin", "takePersistableUriPermission failed for $uri: ${e.message}")
        }
    }

    @Suppress("DEPRECATION")
    private fun getExtraStream(intent: Intent): Uri? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
        }
    }

    @Suppress("DEPRECATION")
    private fun getExtraStreamList(intent: Intent): List<Uri> {
        val list: ArrayList<Uri>? =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
            }
        return list ?: emptyList()
    }

    // shared-intent events emitted before the JS side has registered its
    // listener via addPluginListener("native-bridge", "shared-intent", ...)
    // would otherwise vanish — the upstream Plugin.trigger() drops events
    // when the per-event listener list is empty. This is exactly what
    // happens on cold launch via "Open with Readest": Android delivers the
    // ACTION_VIEW intent to onCreate / onNewIntent (the WebView is already
    // up but the JS app is mid-hydration), we emit it through triggerEvent
    // immediately, and useAppUrlIngress's addPluginListener call lands a
    // few hundred ms later — too late to receive the now-discarded event.
    //
    // To fix this we queue events whenever no listener is registered, then
    // replay the queue when a registerListener call lands for this event
    // (see overridden registerListener below).
    private val pendingEvents: MutableMap<String, MutableList<JSObject>> = mutableMapOf()
    private val pendingEventsLock = Any()

    private fun emitSharedIntent(action: String, uris: List<Uri>) {
        val payload = JSObject().apply {
            put("action", action)
            val arr = JSArray()
            uris.forEach { arr.put(it.toString()) }
            put("urls", arr)
        }
        emitOrQueue("shared-intent", payload)
    }

    private fun emitOrQueue(eventName: String, payload: JSObject) {
        if (hasListener(eventName)) {
            triggerEvent(eventName, payload)
        } else {
            synchronized(pendingEventsLock) {
                val list = pendingEvents.getOrPut(eventName) { mutableListOf() }
                list.add(payload)
            }
            Log.d("NativeBridgePlugin", "Queued $eventName payload (no listener yet); pending size=${pendingEvents[eventName]?.size}")
        }
    }

    override fun registerListener(invoke: Invoke) {
        super.registerListener(invoke)
        // After super.registerListener, the listener is now wired up.
        // Drain any queued events for the same name so the JS side gets
        // events that were emitted between native start and listener
        // registration.
        // The event name lives on the invoke args, not directly accessible
        // post-resolve; instead, drain every queued bucket whose key has a
        // listener now. Cheap because there's at most one or two events.
        val toReplay = mutableListOf<Pair<String, JSObject>>()
        synchronized(pendingEventsLock) {
            val toRemove = mutableListOf<String>()
            for ((event, list) in pendingEvents) {
                if (hasListener(event)) {
                    list.forEach { toReplay.add(event to it) }
                    toRemove.add(event)
                }
            }
            toRemove.forEach { pendingEvents.remove(it) }
        }
        if (toReplay.isNotEmpty()) {
            Log.d("NativeBridgePlugin", "Replaying ${toReplay.size} queued event(s) after registerListener")
            for ((event, payload) in toReplay) {
                triggerEvent(event, payload)
            }
        }
    }

    @Command
    fun auth_with_custom_tab(invoke: Invoke) {
        val args = invoke.parseArgs(AuthRequestArgs::class.java)
        val callbackTarget = args.callbackUrl?.let(OAuthCallbackTarget::parse)
        if (callbackTarget == null) {
            invoke.reject("Invalid OAuth callback URL")
            return
        }
        val uri = Uri.parse(args.authUrl)

        val customTabsIntent = CustomTabsIntent.Builder().build()
        customTabsIntent.intent.flags = Intent.FLAG_ACTIVITY_NO_HISTORY

        Log.d("NativeBridgePlugin", "Launching OAuth URL: ${args.authUrl}")
        pendingInvoke = invoke
        pendingAuthCallbackTarget = callbackTarget
        customTabsIntent.launchUrl(activity, uri)
    }

    @Command
    fun copy_uri_to_path(invoke: Invoke) {
        val args = invoke.parseArgs(CopyURIRequestArgs::class.java)
        pluginScope.launch {
            val ret = withContext(Dispatchers.IO) {
                val r = JSObject()
                try {
                    val uri = Uri.parse(args.uri ?: "")
                    val dst = File(args.dst ?: "")
                    val temporary = File.createTempFile(".readest-", ".part", dst.parentFile)
                    try {
                        val stream = activity.contentResolver.openInputStream(uri)
                            ?: throw IOException("Cannot open document")
                        stream.use { input -> temporary.outputStream().use { input.copyTo(it) } }
                        android.system.Os.rename(temporary.path, dst.path)
                    } finally {
                        temporary.delete()
                    }
                    r.put("success", true)
                } catch (e: Exception) {
                    r.put("success", false)
                    r.put("error", e.message)
                }
                r
            }
            if (isActive) invoke.resolve(ret)
        }
    }

    @Command
    fun save_image_to_gallery(invoke: Invoke) {
        val args = invoke.parseArgs(SaveImageToGalleryRequestArgs::class.java)
        pluginScope.launch {
            val ret = withContext(Dispatchers.IO) {
                val r = JSObject()
                try {
                    val srcFile = File(args.srcPath ?: "")
                    if (!srcFile.exists()) {
                        r.put("success", false)
                        r.put("error", "Source file does not exist")
                        return@withContext r
                    }
                    val displayName = args.fileName ?: srcFile.name
                    val mimeType = args.mimeType ?: "image/*"
                    val album = args.albumName ?: "Readest"
                    val resolver = activity.contentResolver

                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, displayName)
                        put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                        // Scoped storage (Android 10+): place the image under the
                        // shared Pictures collection without any storage permission,
                        // and mark it pending until the bytes are fully written.
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            put(
                                MediaStore.Images.Media.RELATIVE_PATH,
                                "${Environment.DIRECTORY_PICTURES}/$album"
                            )
                            put(MediaStore.Images.Media.IS_PENDING, 1)
                        }
                    }
                    val collection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                    } else {
                        MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                    }

                    val itemUri = resolver.insert(collection, values)
                    if (itemUri == null) {
                        val error = "MediaStore rejected $displayName ($mimeType) in $album"
                        Log.e("NativeBridge", error)
                        r.put("success", false)
                        r.put("error", error)
                        return@withContext r
                    }

                    resolver.openOutputStream(itemUri).use { output ->
                        if (output == null) {
                            throw IOException("Failed to open output stream")
                        }
                        srcFile.inputStream().use { input -> input.copyTo(output) }
                    }

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val pending = ContentValues().apply {
                            put(MediaStore.Images.Media.IS_PENDING, 0)
                        }
                        resolver.update(itemUri, pending, null, null)
                    }

                    r.put("success", true)
                    r.put("uri", itemUri.toString())
                } catch (e: Exception) {
                    // OEM MediaStore implementations diverge on what they accept, so
                    // the exception is the only thing that identifies a device-specific
                    // failure from a bug report.
                    Log.e("NativeBridge", "Failed to save image to gallery", e)
                    r.put("success", false)
                    r.put("error", "${e.javaClass.simpleName}: ${e.message}")
                }
                r
            }
            if (isActive) invoke.resolve(ret)
        }
    }

    @Command
    fun install_package(invoke: Invoke) {
        val args = invoke.parseArgs(InstallPackageRequestArgs::class.java)
        pluginScope.launch {
            val ret = withContext(Dispatchers.IO) {
                val r = JSObject()
                try {
                    val file = File(args.path ?: "")
                    if (file.exists()) {
                        val intent = Intent(Intent.ACTION_VIEW)
                        val apkUri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
                        intent.setDataAndType(apkUri, "application/vnd.android.package-archive")
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                        val packageManager = activity.packageManager
                        val resolveInfos = packageManager.queryIntentActivities(intent, 0)
                        for (resolveInfo in resolveInfos) {
                            val packageName = resolveInfo.activityInfo.packageName
                            activity.grantUriPermission(packageName, apkUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        withContext(Dispatchers.Main) { activity.startActivity(intent) }
                        r.put("success", true)
                    } else {
                        r.put("success", false)
                        r.put("error", "File does not exist")
                    }
                } catch (e: Exception) {
                    r.put("success", false)
                    r.put("error", e.message)
                }
                r
            }
            if (isActive) invoke.resolve(ret)
        }
    }

    @Command
    fun set_system_ui_visibility(invoke: Invoke) {
        val args = invoke.parseArgs(SetSystemUIVisibilityRequestArgs::class.java)
        activity.runOnUiThread {
            val result = JSObject()
            try {
                val window = activity.window
                val visible = args.visible == true
                WindowCompat.setDecorFitsSystemWindows(window, false)
                if (!visible && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    window.attributes = window.attributes.apply {
                        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                    }
                }
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    isAppearanceLightStatusBars = args.darkMode != true
                    if (visible) {
                        show(WindowInsetsCompat.Type.statusBars())
                        hide(WindowInsetsCompat.Type.navigationBars())
                    } else {
                        hide(WindowInsetsCompat.Type.systemBars())
                    }
                }
                @Suppress("DEPRECATION")
                window.statusBarColor = Color.TRANSPARENT
                @Suppress("DEPRECATION")
                window.navigationBarColor = Color.TRANSPARENT
                result.put("success", true)
            } catch (e: Exception) {
                result.put("success", false)
                result.put("error", e.message)
            }
            invoke.resolve(result)
        }
    }

    @Command
    fun get_status_bar_height(invoke: Invoke) {
        val ret = JSObject()
        try {
            val insets = androidx.core.view.ViewCompat.getRootWindowInsets(activity.window.decorView)
            val pixels = insets?.getInsets(WindowInsetsCompat.Type.statusBars())?.top ?: 0
            ret.put("height", Math.round(pixels / activity.resources.displayMetrics.density))
        } catch (e: Exception) {
            ret.put("height", 0)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_sys_fonts_list(invoke: Invoke) {
        pluginScope.launch {
            val ret = withContext(Dispatchers.IO) {
                val r = JSObject()
                try {
                    val fontList = cachedFontList ?: run {
                        val fonts = scanFonts()
                        cachedFontList = fonts
                        fonts
                    }
                    val fontDict = JSObject()
                    for (fontName in fontList) {
                        fontDict.put(fontName, fontName)
                    }
                    r.put("fonts", fontDict)
                } catch (e: Exception) {
                    r.put("error", e.message)
                }
                r
            }
            if (isActive) invoke.resolve(ret)
        }
    }

    // Scanning system fonts walks the font directory and is stable for the
    // process lifetime, so cache it. @Volatile for safe publication across
    // the IO dispatcher threads.
    @Volatile
    private var cachedFontList: List<String>? = null

    private fun scanFonts(): List<String> {
        val fontList = mutableListOf<String>()
        val fontFileList = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val systemFonts = SystemFonts.getAvailableFonts()
            for (font in systemFonts) {
                val file = font.getFile() ?: continue
                if (file.isFile && (file.name.endsWith(".ttf", true) || file.name.endsWith(".otf", true))) {
                    fontFileList.add(file.name)
                }
            }
        } else {
            val fontDirs = listOf("/system/fonts", "/system/font", "/data/fonts")
            for (dirPath in fontDirs) {
                val dir = File(dirPath)
                if (dir.exists() && dir.isDirectory) {
                    dir.listFiles()?.forEach { file ->
                        if (file.isFile && (file.name.endsWith(".ttf", true) || file.name.endsWith(".otf", true))) {
                            fontFileList.add(file.name)
                        }
                    }
                }
            }
        }
        for (fileFileName in fontFileList) {
            val fontName = fileFileName
                .replace(Regex("\\.(ttf|otf)$", RegexOption.IGNORE_CASE), "")
                .trim()
            fontList.add(fontName)
        }
        return fontList
    }

    @Command
    fun intercept_keys(invoke: Invoke) {
        val args = invoke.parseArgs(InterceptKeysRequestArgs::class.java)
        activity.runOnUiThread {
            if (activity is KeyDownInterceptor) {
                val interceptor = activity as KeyDownInterceptor
                args.backKey?.let { interceptor.interceptBackKey(it) }
                args.volumeKeys?.let { interceptor.interceptVolumeKeys(it) }
                args.pageTurnerKeys?.let { interceptor.interceptPageTurnerKeys(it) }
                args.learnMode?.let { interceptor.setKeyLearnMode(it) }
            } else {
                Log.e("NativeBridgePlugin", "Activity does not implement KeyDownInterceptor")
            }
            invoke.resolve()
        }
    }

    // Suppress a piece of the OS selection UI. target "menu" (#5427): gate for
    // the system text-selection floating toolbar — MainActivity consults this
    // flag in onWindowStartingActionMode; see SelectionMenuSuppressor. target
    // "gesture" is a no-op here: Android needs no native selection-gesture
    // gate (native-touch forwarding covers instant highlight).
    @Command
    fun set_selection_suppressed(invoke: Invoke) {
        val args = invoke.parseArgs(SetSelectionSuppressedArgs::class.java)
        if (args.target == "menu") {
            SelectionMenuSuppressor.suppressed = args.suppressed
        }
        invoke.resolve()
    }

    @Command
    fun lock_screen_orientation(invoke: Invoke) {
      val args = invoke.parseArgs(LockScreenOrientationRequestArgs::class.java)
      val orientation = args.orientation ?: "auto"
      when (orientation) {
          "portrait" -> activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
          "landscape" -> activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
          "auto" -> activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_USER
          else -> {
              invoke.reject("Invalid orientation mode")
              return
          }
      }
      invoke.resolve()
    }

    @Command
    fun get_safe_area_insets(invoke: Invoke) {
        val ret = JSObject()
        try {
            val rootView = activity.findViewById<View>(android.R.id.content)
            val windowInsets = androidx.core.view.ViewCompat.getRootWindowInsets(rootView)

            if (windowInsets != null) {
                val insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
                )
                val density = activity.resources.displayMetrics.density
                ret.put("top", insets.top / density)
                ret.put("right", insets.right / density)
                ret.put("bottom", insets.bottom / density)
                ret.put("left", insets.left / density)
            } else {
                ret.put("top", 0)
                ret.put("right", 0)
                ret.put("bottom", 0)
                ret.put("left", 0)
            }
        } catch (e: Exception) {
            ret.put("error", e.message)
            ret.put("top", 0)
            ret.put("right", 0)
            ret.put("bottom", 0)
            ret.put("left", 0)
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_screen_brightness(invoke: Invoke) {
        val ret = JSObject()
        try {
            val window = activity.window
            val layoutParams = window.attributes
            val brightness = layoutParams.screenBrightness

            if (brightness >= 0.0f) {
                ret.put("brightness", brightness.toDouble())
            } else {
                val systemBrightness = Settings.System.getInt(
                    activity.contentResolver,
                    Settings.System.SCREEN_BRIGHTNESS
                )
                ret.put("brightness", systemBrightness / 255.0)
            }
        } catch (e: Exception) {
            ret.put("error", e.message)
            ret.put("brightness", -1.0)
        }
        invoke.resolve(ret)
    }

    @Command
    fun set_screen_brightness(invoke: Invoke) {
        val args = invoke.parseArgs(SetScreenBrightnessRequestArgs::class.java)
        val ret = JSObject()
        try {
            val brightness = args.brightness?.toFloat()
            val layoutParams = activity.window.attributes

            if (brightness == null || brightness < 0.0) {
                layoutParams.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            } else {
                if (brightness > 1.0) {
                    invoke.reject("Brightness must be between 0.0 and 1.0, or null to use system brightness")
                    return
                }
                layoutParams.screenBrightness = brightness
            }

            activity.window.attributes = layoutParams
            ret.put("success", true)
        } catch (e: Exception) {
            ret.put("success", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun has_ambient_light_sensor(invoke: Invoke) {
        val ret = JSObject()
        try {
            val sm = activity.getSystemService(Context.SENSOR_SERVICE) as SensorManager
            val sensor = sm.getDefaultSensor(Sensor.TYPE_LIGHT)
            ret.put("available", sensor != null)
        } catch (e: Exception) {
            ret.put("available", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun start_ambient_light_updates(invoke: Invoke) {
        val ret = JSObject()
        try {
            if (ambientLightListening) {
                ret.put("success", true)
                invoke.resolve(ret)
                return
            }
            val sm = activity.getSystemService(Context.SENSOR_SERVICE) as SensorManager
            val sensor = sm.getDefaultSensor(Sensor.TYPE_LIGHT)
            if (sensor == null) {
                ret.put("success", false)
                ret.put("error", "No ambient light sensor")
                invoke.resolve(ret)
                return
            }
            sensorManager = sm
            lastEmittedLux = Float.NaN
            sm.registerListener(ambientLightListener, sensor, SensorManager.SENSOR_DELAY_NORMAL)
            ambientLightListening = true
            ret.put("success", true)
        } catch (e: Exception) {
            ret.put("success", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    @Command
    fun stop_ambient_light_updates(invoke: Invoke) {
        val ret = JSObject()
        try {
            stopAmbientLightUpdatesInternal()
            ret.put("success", true)
        } catch (e: Exception) {
            ret.put("success", false)
            ret.put("error", e.message)
        }
        invoke.resolve(ret)
    }

    private fun stopAmbientLightUpdatesInternal() {
        if (!ambientLightListening) return
        try {
            sensorManager?.unregisterListener(ambientLightListener)
        } catch (_: Exception) {
        }
        ambientLightListening = false
        sensorManager = null
        lastEmittedLux = Float.NaN
    }

    @Command
    fun iap_is_available(invoke: Invoke) {
        val isAvailable = billingManager.isBillingAvailable()
        val result = JSObject()
        result.put("available", isAvailable)
        invoke.resolve(result)
    }

    @Command
    fun iap_initialize(invoke: Invoke) {
        billingManager.initialize { success ->
            val result = JSObject()
            result.put("success", success)
            invoke.resolve(result)
        }
    }

    @Command
    fun iap_fetch_products(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(FetchProductsRequestArgs::class.java)
            val productIds = args.productIds ?: emptyList()
            if (productIds.isEmpty()) {
                invoke.reject("Product IDs list is empty")
                return
            }

            billingManager.fetchProducts(productIds) { products ->
                val result = JSObject()
                val productsArray = JSArray()
                for (product in products) {
                    val productObject = JSObject().apply {
                        put("id", product.id)
                        put("title", product.title)
                        put("description", product.description)
                        put("price", product.price)
                        put("priceCurrencyCode", product.priceCurrencyCode)
                        put("priceAmountMicros", product.priceAmountMicros)
                        put("productType", product.productType)
                    }
                    productsArray.put(productObject)
                }
                result.put("products", productsArray)
                invoke.resolve(result)
            }
        } catch (e: Exception) {
            invoke.reject("Failed to parse fetch products arguments: ${e.message}")
        }
    }

    @Command
    fun iap_purchase_product(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(PurchaseProductRequestArgs::class.java)
            val productId = args.productId ?: ""
            if (productId.isEmpty()) {
                invoke.reject("Product ID is empty")
                return
            }

            billingManager.purchaseProduct(productId) { purchase ->
                if (purchase != null) {
                    val result = JSObject()
                    val purchaseData = JSObject().apply {
                        put("platform", purchase.platform)
                        put("packageName", activity.packageName)
                        put("productId", purchase.productId)
                        put("orderId", purchase.orderId)
                        put("purchaseToken", purchase.purchaseToken)
                        put("purchaseDate", purchase.purchaseDate)
                        put("purchaseState", purchase.purchaseState)
                    }
                    result.put("purchase", purchaseData)
                    invoke.resolve(result)
                } else {
                    invoke.reject("Purchase failed or was cancelled")
                }
            }
        } catch (e: Exception) {
            invoke.reject("Failed to parse purchase arguments: ${e.message}")
        }
    }

    @Command
    fun iap_restore_purchases(invoke: Invoke) {
        billingManager.restorePurchases { purchases ->
            val result = JSObject()
            val purchasesArray = JSArray()
            for (purchase in purchases) {
                val purchaseObject = JSObject().apply {
                    put("platform", purchase.platform)
                    put("packageName", activity.packageName)
                    put("productId", purchase.productId)
                    put("orderId", purchase.orderId)
                    put("purchaseToken", purchase.purchaseToken)
                    put("purchaseDate", purchase.purchaseDate)
                    put("purchaseState", purchase.purchaseState)
                }
                purchasesArray.put(purchaseObject)
            }
            result.put("purchases", purchasesArray)
            invoke.resolve(result)
        }
    }

    @Command
    fun get_external_sdcard_path(invoke: Invoke) {
        val result = JSObject()
        val externalDirs = activity.getExternalFilesDirs(null)
        for (file in externalDirs) {
            if (file != null && Environment.isExternalStorageRemovable(file)) {
                val pathParts = file.absolutePath.split("/Android/")
                if (pathParts.isNotEmpty()) {
                    result.put("path", pathParts[0])
                    invoke.resolve(result)
                    return
                }
            }
        }
        result.put("path", null)
        invoke.resolve(result)
    }

    @Command
    fun request_manage_storage_permission(invoke: Invoke) {
        if (pendingStorageInvoke != null) {
            invoke.reject("Storage permission request already open")
            return
        }
        val modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
        val permissions = if (modern) arrayOf(Manifest.permission.MANAGE_EXTERNAL_STORAGE)
            else arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE)
        try {
            @Suppress("DEPRECATION")
            val declared = activity.packageManager.getPackageInfo(activity.packageName, PackageManager.GET_PERMISSIONS)
                .requestedPermissions.orEmpty()
            if (hasStoragePermission() || !permissions.all { it in declared }) {
                resolveStoragePermission(invoke)
                return
            }
            pendingStorageInvoke = invoke
            if (modern) {
                val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    Uri.parse("package:${activity.packageName}"))
                activity.startActivityForResult(intent, REQUEST_MANAGE_STORAGE)
            } else ActivityCompat.requestPermissions(activity, permissions, REQUEST_MANAGE_STORAGE)
        } catch (e: Exception) {
            pendingStorageInvoke = null
            invoke.reject("Cannot request storage permission: ${e.message}")
        }
    }

    private fun hasStoragePermission(): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Environment.isExternalStorageManager()
        else listOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE)
            .all { ContextCompat.checkSelfPermission(activity, it) == PackageManager.PERMISSION_GRANTED }

    private fun resolveStoragePermission(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("manageStorage", if (hasStoragePermission()) "granted" else "denied") })
    }

    fun finishStoragePermissionRequest(requestCode: Int) {
        if (requestCode != REQUEST_MANAGE_STORAGE) return
        val invoke = pendingStorageInvoke ?: return
        pendingStorageInvoke = null
        resolveStoragePermission(invoke)
    }

    @Command
    fun open_external_url(invoke: Invoke) {
        val args = invoke.parseArgs(OpenExternalUrlArgs::class.java)
        val url = args.url ?: ""

        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            val ret = JSObject()
            ret.put("success", true)
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("Failed to open URL: ${e.message}")
        }
    }

    // Book-import file picker. Unlike the Tauri dialog plugin this resolves
    // the invoke immediately and delivers the picked URIs as a
    // `file-picker-result` event through the pending-event queue: a promise
    // held across the picker round-trip dies whenever Android tears down the
    // activity or process while the picker is in the foreground (low-RAM
    // devices, FireOS — #1217), but a queued event survives until the JS
    // listener re-registers after any WebView reload.
    @Command
    fun show_file_picker(invoke: Invoke) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                // Book extensions have no reliable MIME mapping in SAF; the
                // JS side re-applies the extension whitelist on the result.
                type = "*/*"
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
            activity.startActivityForResult(intent, FILE_PICKER_REQUEST_CODE)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Failed to open file picker: ${e.message}")
        }
    }

    private fun emitFilePickerResult(data: Intent) {
        val uris = mutableListOf<Uri>()
        data.clipData?.let { clip ->
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        }
        if (uris.isEmpty()) {
            data.data?.let { uris.add(it) }
        }
        if (uris.isEmpty()) return
        // ACTION_OPEN_DOCUMENT grants are persistable; keep them so the copy
        // into the library can happen after a process restart.
        uris.forEach { tryTakePersistableReadPermission(it) }
        val payload = JSObject().apply {
            val arr = JSArray()
            uris.forEach { arr.put(it.toString()) }
            put("uris", arr)
        }
        emitOrQueue("file-picker-result", payload)
    }

    @Command
    fun select_directory(invoke: Invoke) {
        if (pendingFolderPickerInvoke != null) {
            invoke.reject("Folder picker already open")
            return
        }
        pendingFolderPickerInvoke = invoke

        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            activity.startActivityForResult(intent, FOLDER_PICKER_REQUEST_CODE)
        } catch (e: Exception) {
            val result = JSObject()
            result.put("cancelled", true)
            result.put("uri", null)
            result.put("path", null)
            result.put("error", e.message)
            invoke.resolve(result)
            pendingFolderPickerInvoke = null
        }
    }

    fun handleActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQUEST_MANAGE_STORAGE) {
            finishStoragePermissionRequest(requestCode)
        } else if (requestCode == FOLDER_PICKER_REQUEST_CODE) {
            val invoke = pendingFolderPickerInvoke
            if (invoke != null) {
                pendingFolderPickerInvoke = null
                handleDirectorySelected(if (resultCode == Activity.RESULT_OK) data else null, invoke)
            }
        } else if (requestCode == FILE_PICKER_REQUEST_CODE) {
            if (resultCode == Activity.RESULT_OK && data != null) {
                emitFilePickerResult(data)
            }
        }
    }

    private fun handleDirectorySelected(data: Intent?, invoke: Invoke) {
        val uri = data?.data
        val result = JSObject()
        if (uri == null) {
            result.put("cancelled", true)
            result.put("uri", null)
            result.put("path", null)
        } else {
            try {
                val resolver = activity.contentResolver
                val flags = data.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                resolver.takePersistableUriPermission(uri, flags)
                result.put("cancelled", false)
                result.put("uri", uri.toString())
                result.put("path", extractPathFromUri(uri))
                val root = DocumentsContract.buildDocumentUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri))
                resolver.query(root, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) result.put("name", it.getString(0))
                }
            } catch (e: SecurityException) {
                result.put("cancelled", true)
                result.put("uri", uri.toString())
                result.put("path", null)
                result.put("error", "Permission error: ${e.message}")
            } catch (e: Exception) {
                result.put("cancelled", true)
                result.put("uri", null)
                result.put("path", null)
                result.put("error", "Error: ${e.message}")
            }
        }

        invoke.resolve(result)
    }

    private fun extractPathFromUri(uri: Uri): String? {
        if (uri.authority != "com.android.externalstorage.documents" || !DocumentsContract.isTreeUri(uri)) return null
        // Scoped storage may show an empty physical directory even when SAF lists books.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !Environment.isExternalStorageManager()) return null
        val id = DocumentsContract.getTreeDocumentId(uri)
        val volume = id.substringBefore(':')
        val root = if (volume.equals("primary", true)) Environment.getExternalStorageDirectory()
            else File("/storage", volume)
        return File(root, id.substringAfter(':', "")).takeIf { it.isDirectory && it.canRead() && it.canExecute() }?.path
    }

    @Command
    fun list_document_tree(invoke: Invoke) {
        val args = invoke.parseArgs(DocumentTreeRequestArgs::class.java)
        pluginScope.launch {
            try {
                val files = withContext(Dispatchers.IO) {
                    val tree = Uri.parse(args.uri)
                    val resolver = activity.contentResolver
                    require(DocumentsContract.isTreeUri(tree) &&
                        resolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission }) {
                        "Select the folder again to grant read access"
                    }
                    val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE)
                    val extensions = args.extensions.map { it.lowercase() }.toSet()
                    val seen = mutableSetOf<String>()
                    val pending = ArrayDeque<Pair<String, String>>()
                    pending.add(DocumentsContract.getTreeDocumentId(tree) to "")
                    val files = JSArray()
                    while (pending.isNotEmpty()) {
                        ensureActive()
                        val (parent, prefix) = pending.removeLast()
                        if (!seen.add(parent)) continue
                        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
                        val cursor = readReadyChildren(children, columns)
                        cursor.use {
                            while (it.moveToNext()) {
                                val id = it.getString(0) ?: continue
                                val name = it.getString(1) ?: continue
                                if (name == "." || name == ".." || '/' in name || '\\' in name || name.isEmpty()) continue
                                val path = "$prefix$name"
                                if (it.getString(2) == Document.MIME_TYPE_DIR) {
                                    if (!name.startsWith(".")) pending.add(id to "$path/")
                                } else if (extensions.isEmpty() || name.substringAfterLast('.', "").lowercase() in extensions) {
                                    files.put(JSObject().apply {
                                        put("path", path)
                                        put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString())
                                        if (!it.isNull(3) && it.getLong(3) >= 0) put("size", it.getLong(3))
                                    })
                                }
                            }
                        }
                    }
                    files
                }
                invoke.resolve(JSObject().apply { put("files", files) })
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                invoke.reject("Cannot read folder: ${e.message}")
            }
        }
    }

    private suspend fun readReadyChildren(children: Uri, columns: Array<String>): Cursor {
        var waitMs = 200L
        repeat(7) { attempt ->
            currentCoroutineContext().ensureActive()
            val cursor = activity.contentResolver.query(children, columns, null, null, null)
                ?: throw IOException("Cannot read folder")
            try {
                if (cursor.extras.containsKey(DocumentsContract.EXTRA_ERROR)) {
                    throw IOException("Folder provider reported an error")
                }
                if (!cursor.extras.getBoolean(DocumentsContract.EXTRA_LOADING)) return cursor
            } catch (e: Exception) {
                cursor.close()
                throw e
            }
            cursor.close()
            if (attempt < 6) {
                delay(waitMs)
                waitMs = minOf(waitMs * 2, 1600L)
            }
        }
        throw IOException("Folder provider is still loading; try again")
    }

    fun triggerEvent(eventName: String, payload: JSObject) {
        activity.runOnUiThread {
            trigger(eventName, payload)
        }
    }

    @Command
    fun update_reading_widget(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateReadingWidgetRequestArgs::class.java)
        pluginScope.launch {
            withContext(Dispatchers.IO) {
                val books = org.json.JSONArray()
                for (book in args.books) {
                    ReadingWidgetStore.writeThumbnail(activity, book.hash, book.coverPath, book.percent)
                    books.put(
                        org.json.JSONObject()
                            .put("hash", book.hash)
                            .put("title", book.title)
                            .put("author", book.author)
                            .put("percent", book.percent)
                    )
                }
                val snapshot = org.json.JSONObject()
                    .put("books", books)
                    .put("sectionTitle", args.sectionTitle)
                    .put("emptyTitle", args.emptyTitle)
                args.tts?.let { tts ->
                    snapshot.put(
                        "tts",
                        org.json.JSONObject()
                            .put("active", tts.active)
                            .put("playing", tts.playing)
                    )
                }
                ReadingWidgetStore.writeSnapshot(activity, snapshot.toString())
            }
            if (isActive) invoke.resolve()
        }
    }

    // ── Sync passphrase keychain ──────────────────────────────────────
    // Backed by EncryptedSharedPreferences, which derives an AES-GCM
    // master key from AndroidKeystore and stores the value-of-keys map
    // in a private SharedPreferences file. The TS-side CryptoSession
    // reads/writes via these commands so the user's sync passphrase
    // persists across app launches.

    private val syncPrefsName = "readest_sync_passphrase_v1"
    private val syncPrefsKey = "passphrase"

    private fun openSyncPrefs(): android.content.SharedPreferences {
        val masterKey = androidx.security.crypto.MasterKey.Builder(activity)
            .setKeyScheme(androidx.security.crypto.MasterKey.KeyScheme.AES256_GCM)
            .build()
        return androidx.security.crypto.EncryptedSharedPreferences.create(
            activity,
            syncPrefsName,
            masterKey,
            androidx.security.crypto.EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            androidx.security.crypto.EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    @Command
    fun set_sync_passphrase(invoke: Invoke) {
        val args = invoke.parseArgs(SyncPassphraseSetArgs::class.java)
        val ret = JSObject()
        try {
            val prefs = openSyncPrefs()
            prefs.edit().putString(syncPrefsKey, args.passphrase).apply()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "set_sync_passphrase failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_sync_passphrase(invoke: Invoke) {
        val ret = JSObject()
        try {
            val prefs = openSyncPrefs()
            val value = prefs.getString(syncPrefsKey, null)
            if (value != null) ret.put("passphrase", value)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "get_sync_passphrase failed", e)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun clear_sync_passphrase(invoke: Invoke) {
        val ret = JSObject()
        try {
            val prefs = openSyncPrefs()
            prefs.edit().remove(syncPrefsKey).apply()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "clear_sync_passphrase failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun is_sync_keychain_available(invoke: Invoke) {
        val ret = JSObject()
        try {
            // Probe by opening the prefs file. Failure surfaces as
            // available=false with the underlying error string so the
            // TS layer can fall back to the ephemeral store.
            openSyncPrefs()
            ret.put("available", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "is_sync_keychain_available failed", e)
            ret.put("available", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    // ── Keyed secure key-value store ──────────────────────────────────
    // Same EncryptedSharedPreferences backing as the sync passphrase, but
    // a generic keyed store (one prefs file, the caller's `key` as the
    // entry key) so secrets like the Google Drive token set persist the
    // same way without each needing its own command.

    private val secureItemsPrefsName = "readest_secure_items_v1"

    private fun openSecureItemsPrefs(): android.content.SharedPreferences {
        val masterKey = androidx.security.crypto.MasterKey.Builder(activity)
            .setKeyScheme(androidx.security.crypto.MasterKey.KeyScheme.AES256_GCM)
            .build()
        return androidx.security.crypto.EncryptedSharedPreferences.create(
            activity,
            secureItemsPrefsName,
            masterKey,
            androidx.security.crypto.EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            androidx.security.crypto.EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    @Command
    fun set_secure_item(invoke: Invoke) {
        val args = invoke.parseArgs(SecureItemSetArgs::class.java)
        val ret = JSObject()
        try {
            openSecureItemsPrefs().edit().putString(args.key, args.value).apply()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "set_secure_item failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun get_secure_item(invoke: Invoke) {
        val args = invoke.parseArgs(SecureItemGetArgs::class.java)
        val ret = JSObject()
        try {
            val value = openSecureItemsPrefs().getString(args.key, null)
            if (value != null) ret.put("value", value)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "get_secure_item failed", e)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    @Command
    fun clear_secure_item(invoke: Invoke) {
        val args = invoke.parseArgs(SecureItemGetArgs::class.java)
        val ret = JSObject()
        try {
            openSecureItemsPrefs().edit().remove(args.key).apply()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "clear_secure_item failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    /**
     * Hand a selected word off to whatever dictionary / lookup app the
     * user has installed, via the standard `ACTION_PROCESS_TEXT`
     * intent (Android 6.0+). This is the same dispatch the system
     * "selection toolbar" uses for "Translate" / "Define" actions, so
     * any third-party dictionary that registers the intent (ColorDict,
     * GoldenDict, 欧路词典, Pleco, etc.) shows up without extra work on
     * our side.
     *
     * Routing is decided by [decideLookupDispatch], which filters out
     * web browsers so an OEM browser that registers `ACTION_PROCESS_TEXT`
     * (VIVO / iQOO OriginOS — issue #4559) can't swallow the lookup:
     *
     * - **No browser among the handlers** → dispatch implicitly, exactly
     *   as before. A single handler goes straight through; multiple
     *   handlers raise the system disambiguation dialog with its native
     *   "Just once / Always" buttons.
     * - **Browser + a single dictionary** → launch the dictionary
     *   directly (explicit component), bypassing the browser default.
     * - **Browser + several dictionaries** → show a chooser that excludes
     *   the browser(s) and remember whichever dictionary the user taps
     *   (see [startBrowserExcludingChooser] / [LookupChoiceReceiver]) so
     *   later lookups launch it directly.
     * - **Only a browser (no dictionary installed)** → returns
     *   `unavailable: true` so the TS layer hints to install a dictionary
     *   instead of dumping the user into the browser.
     */
    @Command
    fun show_lookup_popover(invoke: Invoke) {
        val args = invoke.parseArgs(ShowLookupPopoverArgs::class.java)
        val word = args.word?.trim().orEmpty()
        if (word.isEmpty()) {
            return invoke.reject("empty word")
        }

        val intent = Intent(Intent.ACTION_PROCESS_TEXT).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_PROCESS_TEXT, word)
            // Read-only — we don't want third-party apps writing
            // back into a clipboard or selection slot we don't own.
            putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        }

        pluginScope.launch {
            try {
                // queryIntentActivities/queryBrowserPackages scan installed-app
                // manifests (50–200ms) and readRememberedDictionary touches
                // disk; keep them off the plugin command thread so other plugin
                // IPC isn't queued behind a dictionary lookup. The dispatch
                // itself (startActivity) hops back to Main below.
                val (dispatch, remembered) = withContext(Dispatchers.IO) {
                    val pm = activity.packageManager
                    val handlers = pm.queryIntentActivities(intent, 0).map {
                        LookupHandler(it.activityInfo.packageName, it.activityInfo.name)
                    }
                    val browserPackages = queryBrowserPackages(pm)
                    val remembered = readRememberedDictionary()
                    decideLookupDispatch(handlers, browserPackages, remembered) to remembered
                }
                if (!isActive) return@launch

                when (dispatch) {
                    is LookupDispatch.Unavailable -> {
                        val ret = JSObject()
                        ret.put("success", false)
                        ret.put("unavailable", true)
                        invoke.resolve(ret)
                        return@launch
                    }
                    // FLAG_ACTIVITY_NEW_TASK is required because `activity`
                    // here is the plugin's host activity context — without it
                    // some OEM ROMs reject the dispatch with "Calling
                    // startActivity() from outside of an Activity context".
                    is LookupDispatch.DispatchImplicit -> {
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        activity.startActivity(intent)
                    }
                    is LookupDispatch.DispatchExplicit -> {
                        intent.setClassName(dispatch.handler.packageName, dispatch.handler.className)
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        activity.startActivity(intent)
                    }
                    is LookupDispatch.DispatchChooser -> {
                        // We only reach here when the remembered app (if any)
                        // was stale — otherwise it would have been launched
                        // directly. Drop it so a fresh pick replaces it.
                        if (remembered != null) clearRememberedDictionary()
                        startBrowserExcludingChooser(intent, dispatch.exclude)
                    }
                }

                val ret = JSObject()
                ret.put("success", true)
                invoke.resolve(ret)
            } catch (e: Exception) {
                Log.e("NativeBridgePlugin", "show_lookup_popover failed", e)
                if (isActive) invoke.reject("Failed to look up word: ${e.message}")
            }
        }
    }

    /**
     * Package names of installed web browsers — apps with an activity
     * that handles a web `ACTION_VIEW` + `CATEGORY_BROWSABLE` intent.
     * Such apps are always visible under Android 11+ package-visibility
     * rules, so no extra `<queries>` entry is needed here.
     */
    private fun queryBrowserPackages(pm: PackageManager): Set<String> {
        val probe = Intent(Intent.ACTION_VIEW, Uri.parse("https://www.example.com"))
            .addCategory(Intent.CATEGORY_BROWSABLE)
        return pm.queryIntentActivities(probe, 0)
            .map { it.activityInfo.packageName }
            .toSet()
    }

    private fun lookupPrefs() =
        activity.getSharedPreferences(LOOKUP_PREFS_NAME, Context.MODE_PRIVATE)

    private fun readRememberedDictionary(): LookupHandler? {
        val prefs = lookupPrefs()
        val pkg = prefs.getString(LOOKUP_PREF_PACKAGE, null) ?: return null
        val cls = prefs.getString(LOOKUP_PREF_CLASS, null) ?: return null
        return LookupHandler(pkg, cls)
    }

    private fun clearRememberedDictionary() {
        lookupPrefs().edit().remove(LOOKUP_PREF_PACKAGE).remove(LOOKUP_PREF_CLASS).apply()
    }

    /**
     * Show the system chooser for [target] with the browser [exclude]
     * components filtered out (`EXTRA_EXCLUDE_COMPONENTS`, API 24+), and
     * register an `IntentSender` so the user's pick comes back via
     * [LookupChoiceReceiver] and is remembered. `ACTION_CHOOSER` has no
     * native "Always" button, so this re-implements that affordance.
     */
    private fun startBrowserExcludingChooser(target: Intent, exclude: List<LookupHandler>) {
        val callback = Intent(activity, LookupChoiceReceiver::class.java)
        // FLAG_MUTABLE so the system can fill in EXTRA_CHOSEN_COMPONENT on Android 12+.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val pending = PendingIntent.getBroadcast(activity, 0, callback, flags)

        val chooser = Intent.createChooser(target, null, pending.intentSender).apply {
            putExtra(
                Intent.EXTRA_EXCLUDE_COMPONENTS,
                exclude.map { ComponentName(it.packageName, it.className) }.toTypedArray(),
            )
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(chooser)
    }

    /**
     * Report the dictionary app currently remembered for the
     * browser-excluding chooser (see [show_lookup_popover]), so the
     * settings UI can offer a "reset" affordance. Resolves with
     * `{ packageName, label }` when one is remembered and still
     * installed, or `{}` otherwise (clearing a stale entry on the way).
     */
    @Command
    fun get_lookup_dictionary(invoke: Invoke) {
        val ret = JSObject()
        val remembered = readRememberedDictionary() ?: return invoke.resolve(ret)
        try {
            val pm = activity.packageManager
            val appInfo = pm.getApplicationInfo(remembered.packageName, 0)
            ret.put("packageName", remembered.packageName)
            ret.put("label", pm.getApplicationLabel(appInfo).toString())
        } catch (e: PackageManager.NameNotFoundException) {
            // App was uninstalled — drop the stale memory and report none.
            clearRememberedDictionary()
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "get_lookup_dictionary failed", e)
        }
        invoke.resolve(ret)
    }

    /** Forget the remembered dictionary app so the next lookup re-prompts. */
    @Command
    fun clear_lookup_dictionary(invoke: Invoke) {
        val ret = JSObject()
        try {
            clearRememberedDictionary()
            ret.put("success", true)
        } catch (e: Exception) {
            Log.e("NativeBridgePlugin", "clear_lookup_dictionary failed", e)
            ret.put("success", false)
            ret.put("error", e.message ?: "unknown")
        }
        invoke.resolve(ret)
    }

    /**
     * Open a full-screen `WebView` at the supplied URL, capture
     * `document.documentElement.outerHTML` once the page settles, and
     * resolve with `{ html }`. Implements the Android half of the
     * `clip_url` command — see `clip_url.rs` for the desktop half and
     * `ClipUrlController.kt` for the actual lifecycle.
     */
    @Command
    fun clip_url(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(ClipUrlArgs::class.java)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "Invalid clip_url args")
            return
        }
        val controller = ClipUrlController(activity, args) { result ->
            when (result) {
                is ClipUrlResult.Success -> {
                    val ret = JSObject()
                    ret.put("html", result.html)
                    invoke.resolve(ret)
                }
                is ClipUrlResult.Failure -> invoke.reject(result.message)
            }
        }
        controller.show()
    }

    /**
     * Trigger a deep e-ink full screen refresh (GC16 waveform) to clear
     * ghosting. Driven by the page-turner "Refresh Page" action on e-ink
     * Android devices. Runs on the UI thread against the window's decor view;
     * [EinkRefreshController] probes each vendor mechanism and resolves
     * `success: false` (not an error) when none is available.
     */
    @Command
    fun refresh_eink_screen(invoke: Invoke) {
        activity.runOnUiThread {
            val ret = JSObject()
            try {
                val view = activity.window?.decorView
                val ok = view != null && EinkRefreshController.refresh(view)
                ret.put("success", ok)
            } catch (e: Exception) {
                Log.e("NativeBridgePlugin", "refresh_eink_screen failed", e)
                ret.put("success", false)
                ret.put("error", e.message ?: "unknown")
            }
            invoke.resolve(ret)
        }
    }

    /**
     * Snapshot a region of the webview for the mesh page-curl texture
     * (readest#555). The rect arrives in CSS pixels of the JS viewport;
     * scaling by the display density (devicePixelRatio) maps it to window
     * pixels. PixelCopy reads back from the window surface, which includes
     * the hardware-accelerated WebView that View.draw would miss. Resolved
     * as base64 because the plugin boundary is JSON-only; the Rust side
     * decodes back to bytes.
     *
     * The result is JPEG, not PNG: a full-screen 3x PNG took ~1.5s to
     * encode per page turn on a Xiaomi 13, which read as the curl not
     * working at all. The page is opaque so JPEG loses nothing visible,
     * and the destination bitmap is capped at 2x CSS pixels — PixelCopy
     * scales into a smaller bitmap for free and the moving page stays
     * visually sharp.
     */
    @Command
    fun capture_webview_region(invoke: Invoke) {
        val args = invoke.parseArgs(CaptureWebviewRegionArgs::class.java)
        val webView = webViewRef
        val window = activity.window
        if (webView == null || window == null) {
            invoke.reject("WebView not available")
            return
        }
        activity.runOnUiThread {
            val density = webView.resources.displayMetrics.density
            val location = IntArray(2)
            webView.getLocationInWindow(location)
            val left = location[0] + (args.x * density).toInt()
            val top = location[1] + (args.y * density).toInt()
            val width = (args.width * density).toInt()
            val height = (args.height * density).toInt()
            if (width <= 0 || height <= 0) {
                invoke.reject("Empty capture region")
                return@runOnUiThread
            }
            val captureScale = minOf(density, 2f)
            val destWidth = (args.width * captureScale).toInt().coerceAtLeast(1)
            val destHeight = (args.height * captureScale).toInt().coerceAtLeast(1)
            val bitmap = Bitmap.createBitmap(destWidth, destHeight, Bitmap.Config.ARGB_8888)
            try {
                PixelCopy.request(
                    window,
                    Rect(left, top, left + width, top + height),
                    bitmap,
                    { result ->
                        if (result == PixelCopy.SUCCESS) {
                            // Encode off the main thread; ~100ms of work for
                            // a full-screen 2x JPEG.
                            pluginScope.launch {
                                try {
                                    val data = withContext(Dispatchers.IO) {
                                        val out = ByteArrayOutputStream()
                                        check(bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out))
                                        Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                                    }
                                    invoke.resolve(JSObject().put("data", data))
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    invoke.reject("Snapshot encoding failed: ${e.message}")
                                }
                            }.invokeOnCompletion { bitmap.recycle() }
                        } else {
                            bitmap.recycle()
                            invoke.reject("PixelCopy failed: $result")
                        }
                    },
                    Handler(Looper.getMainLooper())
                )
            } catch (e: IllegalArgumentException) {
                // Thrown when the rect falls outside the window bounds.
                bitmap.recycle()
                invoke.reject("Capture region out of bounds: ${e.message}")
            }
        }
    }
}

@app.tauri.annotation.InvokeArg
class SyncPassphraseSetArgs {
    lateinit var passphrase: String
}

@app.tauri.annotation.InvokeArg
class SecureItemSetArgs {
    lateinit var key: String
    lateinit var value: String
}

@app.tauri.annotation.InvokeArg
class SecureItemGetArgs {
    lateinit var key: String
}
