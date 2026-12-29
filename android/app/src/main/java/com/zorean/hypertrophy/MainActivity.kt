package com.zorean.hypertrophy

import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    companion object {
        @Volatile
        var isAppInForeground: Boolean = false
    }

    override fun onResume() {
        super.onResume()
        isAppInForeground = true
    }

    override fun onPause() {
        isAppInForeground = false
        super.onPause()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Capacitor 7 requires custom plugins to be registered before super.onCreate.
        registerPlugin(ZoreanNativePlugin::class.java)
        super.onCreate(savedInstanceState)

        val bg = Color.parseColor("#09090b")
        window.decorView.setBackgroundColor(bg)
        val content = findViewById<View>(android.R.id.content)
        content.setBackgroundColor(bg)

        // Keep status bar and navigation bar icons crisp white on dark background.
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        // Android 15 (API 35) enforces edge-to-edge drawing behind system bars and
        // camera cutouts. Apply safe padding so page headers & "← Dashboard" links
        // always sit cleanly below the Pixel status bar and above the gesture bar.
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            windowInsets
        }
        ViewCompat.requestApplyInsets(content)

        // Route Android Back gesture through WebView history instead of closing the app.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val webView = bridge?.webView
                if (webView != null && webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }
}
