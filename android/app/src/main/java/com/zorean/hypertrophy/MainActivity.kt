package com.zorean.hypertrophy

import android.os.Bundle
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Capacitor 7 requires custom plugins to be registered before super.onCreate.
        registerPlugin(ZoreanNativePlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
