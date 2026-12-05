package com.local.readest

import android.content.Intent
import android.os.Bundle
import android.view.ActionMode
import android.view.KeyEvent
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import com.readest.native_bridge.KeyDownInterceptor
import com.readest.native_bridge.LanLibraryService
import com.readest.native_bridge.NativeBridgePlugin
import com.readest.native_bridge.SelectionMenuSuppressor

class MainActivity : TauriActivity(), KeyDownInterceptor {
    private var wv: WebView? = null
    private var interceptVolumeKeysEnabled = false
    private var interceptPageTurnerKeysEnabled = false
    private var keyLearnModeEnabled = false
    private val interceptedKeys = mutableSetOf<Pair<Int, Int>>()

    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            val view = wv
            if (view == null) {
                dispatchSystemBack()
                return
            }
            view.evaluateJavascript(
                """window.onNativeKeyDown?.("Back", ${KeyEvent.KEYCODE_BACK}) === true"""
            ) { consumed ->
                if (consumed != "true" && !isFinishing && !isDestroyed) dispatchSystemBack()
            }
        }

        private fun dispatchSystemBack() {
            val previouslyEnabled = isEnabled
            isEnabled = false
            try {
                onBackPressedDispatcher.onBackPressed()
            } finally {
                isEnabled = previouslyEnabled
            }
        }
    }

    override fun onWebViewCreate(webView: WebView) {
        wv = webView
    }

    override fun onPause() {
        super.onPause()
        if (LanLibraryService.hosting) wv?.onResume()
    }

    override fun onStop() {
        super.onStop()
        val view = wv ?: return
        if (LanLibraryService.hosting) view.post {
            if (LanLibraryService.hosting && !isFinishing && !isDestroyed) {
                view.dispatchWindowVisibilityChanged(android.view.View.VISIBLE)
            }
        }
    }

    override fun onWindowStartingActionMode(callback: ActionMode.Callback?, type: Int): ActionMode? {
        val view = wv
        if (view != null && view.hasFocus() && !view.onCheckIsTextEditor()) {
            SelectionMenuSuppressor.onWindowStartingActionMode(view, callback, type)?.let { return it }
        }
        return super.onWindowStartingActionMode(callback, type)
    }

    override fun interceptVolumeKeys(enabled: Boolean) {
        interceptVolumeKeysEnabled = enabled
    }

    override fun interceptBackKey(enabled: Boolean) {
        backCallback.isEnabled = enabled
    }

    override fun interceptPageTurnerKeys(enabled: Boolean) {
        interceptPageTurnerKeysEnabled = enabled
    }

    override fun setKeyLearnMode(enabled: Boolean) {
        keyLearnModeEnabled = enabled
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, backCallback)
    }

    @Deprecated("Required for the native bridge document picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        NativeBridgePlugin.deliverActivityResult(requestCode, resultCode, data)
    }

    @Deprecated("Required for legacy storage permissions")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        NativeBridgePlugin.getInstance()?.finishStoragePermissionRequest(requestCode)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val key = event.deviceId to event.keyCode
        if (event.action == KeyEvent.ACTION_UP && interceptedKeys.remove(key)) return true
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        if (event.repeatCount > 0) {
            return key in interceptedKeys || super.dispatchKeyEvent(event)
        }
        val view = wv ?: return super.dispatchKeyEvent(event)
        val name = when (event.keyCode) {
            KeyEvent.KEYCODE_VOLUME_UP -> if (interceptVolumeKeysEnabled) "VolumeUp" else null
            KeyEvent.KEYCODE_VOLUME_DOWN -> if (interceptVolumeKeysEnabled) "VolumeDown" else null
            else -> if (interceptPageTurnerKeysEnabled || keyLearnModeEnabled) {
                when (event.keyCode) {
                    KeyEvent.KEYCODE_MEDIA_NEXT -> "MediaNext"
                    KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "MediaPrevious"
                    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "MediaPlayPause"
                    KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "MediaFastForward"
                    KeyEvent.KEYCODE_MEDIA_REWIND -> "MediaRewind"
                    else -> null
                }
            } else null
        } ?: return super.dispatchKeyEvent(event)
        interceptedKeys.add(key)
        view.evaluateJavascript("""window.onNativeKeyDown?.("$name", ${event.keyCode})""", null)
        return true
    }
}
