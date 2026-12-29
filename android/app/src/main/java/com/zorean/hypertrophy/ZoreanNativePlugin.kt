package com.zorean.hypertrophy

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.Locale
import java.util.UUID

@CapacitorPlugin(
    name = "ZoreanNative",
    permissions = [
        Permission(
            alias = "location",
            strings = [
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
            ],
        ),
        Permission(
            alias = "notifications",
            strings = [Manifest.permission.POST_NOTIFICATIONS],
        ),
    ],
)
class ZoreanNativePlugin : Plugin(), TextToSpeech.OnInitListener {

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val speechLock = Any()
    private val pendingSpeech = ArrayDeque<Triple<String, String?, Boolean>>()
    private var activeFocusReq: AudioFocusRequest? = null

    override fun load() {
        super.load()
        try {
            tts = TextToSpeech(context, this)
        } catch (_: Exception) {
        }

        RunForegroundService.onFixListener = { fix ->
            notifyListeners("gpsFix", fix)
        }
        RunForegroundService.onErrorListener = { msg ->
            notifyListeners("gpsError", JSObject().put("message", msg))
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            try {
                tts?.language = Locale.US
                tts?.setSpeechRate(1.05f)
                tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {}
                    override fun onDone(utteranceId: String?) { abandonDuckFocus() }
                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) { abandonDuckFocus() }
                })
            } catch (_: Exception) {
            }
            val queued: List<Triple<String, String?, Boolean>>
            synchronized(speechLock) {
                ttsReady = true
                queued = pendingSpeech.toList()
                pendingSpeech.clear()
            }
            for ((text, tone, interrupt) in queued) {
                doSpeak(text, tone, interrupt)
            }
        }
    }

    private fun hasLocationPermission(): Boolean {
        val fine = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    @PluginMethod
    fun ensureRunPermissions(call: PluginCall) {
        if (!hasLocationPermission()) {
            requestPermissionForAlias("location", call, "ensureLocationCallback")
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "ensureNotificationsCallback")
            return
        }
        call.resolve(JSObject().put("granted", true))
    }

    @PermissionCallback
    private fun ensureLocationCallback(call: PluginCall) {
        if (!hasLocationPermission()) {
            call.resolve(JSObject().put("granted", false))
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "ensureNotificationsCallback")
            return
        }
        call.resolve(JSObject().put("granted", true))
    }

    @PermissionCallback
    private fun ensureNotificationsCallback(call: PluginCall) {
        call.resolve(JSObject().put("granted", hasLocationPermission()))
    }

    @PluginMethod
    fun startGpsRun(call: PluginCall) {
        if (!hasLocationPermission()) {
            requestPermissionForAlias("location", call, "locationPermsCallback")
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "notificationPermsCallback")
            return
        }
        launchRunService(call)
    }

    @PermissionCallback
    private fun locationPermsCallback(call: PluginCall) {
        if (hasLocationPermission()) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                getPermissionState("notifications") != PermissionState.GRANTED
            ) {
                requestPermissionForAlias("notifications", call, "notificationPermsCallback")
            } else {
                launchRunService(call)
            }
        } else {
            call.reject("Location permission is required for GPS tracking.")
        }
    }

    @PermissionCallback
    private fun notificationPermsCallback(call: PluginCall) {
        launchRunService(call)
    }

    private fun launchRunService(call: PluginCall) {
        val intent = Intent(context, RunForegroundService::class.java).apply {
            action = RunForegroundService.ACTION_START
            putExtra(RunForegroundService.EXTRA_TITLE, call.getString("title", "Run Active"))
            putExtra(RunForegroundService.EXTRA_SUBTITLE, call.getString("subtitle", "Tracking GPS…"))
        }
        try {
            ContextCompat.startForegroundService(context, intent)
            call.resolve()
        } catch (e: Exception) {
            call.reject(e.message ?: "Unable to start GPS service.")
        }
    }

    @PluginMethod
    fun updateRunBanner(call: PluginCall) {
        val intent = Intent(context, RunForegroundService::class.java).apply {
            action = RunForegroundService.ACTION_UPDATE
            putExtra(RunForegroundService.EXTRA_TITLE, call.getString("title", "Run Active"))
            putExtra(RunForegroundService.EXTRA_SUBTITLE, call.getString("subtitle", "Tracking GPS…"))
        }
        try {
            context.startService(intent)
        } catch (_: Exception) {
        }
        call.resolve()
    }

    @PluginMethod
    fun stopGpsRun(call: PluginCall) {
        try {
            context.stopService(Intent(context, RunForegroundService::class.java))
        } catch (_: Exception) {
        }
        call.resolve()
    }

    @PluginMethod
    fun drainBufferedFixes(call: PluginCall) {
        val fixes = RunForegroundService.drainFixes()
        val arr = JSArray()
        for (f in fixes) arr.put(f)
        call.resolve(JSObject().put("fixes", arr))
    }

    @PluginMethod
    fun startWorkoutBanner(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "workoutBannerPermsCallback")
            return
        }
        launchWorkoutBanner(call)
    }

    @PermissionCallback
    private fun workoutBannerPermsCallback(call: PluginCall) {
        launchWorkoutBanner(call)
    }

    private fun launchWorkoutBanner(call: PluginCall) {
        val intent = Intent(context, WorkoutForegroundService::class.java).apply {
            action = WorkoutForegroundService.ACTION_START
            putExtra(WorkoutForegroundService.EXTRA_FOCUS, call.getString("focus", "Workout"))
            putExtra(
                WorkoutForegroundService.EXTRA_STARTED_AT,
                call.getLong("startedAtMs", System.currentTimeMillis()),
            )
            putExtra(WorkoutForegroundService.EXTRA_REST_END, call.getLong("restEndTimeMs", 0L))
        }
        try {
            ContextCompat.startForegroundService(context, intent)
        } catch (_: Exception) {
        }
        call.resolve()
    }

    @PluginMethod
    fun updateWorkoutBanner(call: PluginCall) {
        val intent = Intent(context, WorkoutForegroundService::class.java).apply {
            action = WorkoutForegroundService.ACTION_UPDATE
            putExtra(WorkoutForegroundService.EXTRA_FOCUS, call.getString("focus", "Workout"))
            putExtra(
                WorkoutForegroundService.EXTRA_STARTED_AT,
                call.getLong("startedAtMs", System.currentTimeMillis()),
            )
            putExtra(WorkoutForegroundService.EXTRA_REST_END, call.getLong("restEndTimeMs", 0L))
        }
        try {
            context.startService(intent)
        } catch (_: Exception) {
        }
        call.resolve()
    }

    @PluginMethod
    fun stopWorkoutBanner(call: PluginCall) {
        try {
            context.stopService(Intent(context, WorkoutForegroundService::class.java))
        } catch (_: Exception) {
        }
        call.resolve()
    }

    @PluginMethod
    fun scheduleRestAlarm(call: PluginCall) {
        val fireAtMs = call.getLong("fireAtMs", 0L) ?: 0L
        if (fireAtMs <= System.currentTimeMillis()) {
            call.resolve()
            return
        }
        val title = call.getString("title", "Rest Complete")
        val body = call.getString("body", "Time for your next set!")

        val intent = Intent(context, RestAlarmReceiver::class.java).apply {
            putExtra(RestAlarmReceiver.EXTRA_TITLE, title)
            putExtra(RestAlarmReceiver.EXTRA_BODY, body)
            putExtra(RestAlarmReceiver.EXTRA_FIRE_AT, fireAtMs)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            4103,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAtMs, pi)
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAtMs, pi)
            }
        } catch (_: SecurityException) {
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAtMs, pi)
            } catch (_: Exception) {
            }
        } catch (_: Exception) {
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAtMs, pi)
            } catch (_: Exception) {
            }
        }
        call.resolve()
    }

    @PluginMethod
    fun cancelRestAlarm(call: PluginCall) {
        try {
            val intent = Intent(context, RestAlarmReceiver::class.java)
            val pi = PendingIntent.getBroadcast(
                context,
                4103,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.cancel(pi)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(RestAlarmReceiver.NOTIFICATION_ID)
        } catch (_: Exception) {
        }
        call.resolve()
    }

    @PluginMethod
    fun speakCue(call: PluginCall) {
        val text = call.getString("text") ?: ""
        val tone = call.getString("tone")
        val interrupt = call.getBoolean("interrupt", false) ?: false
        if (text.isBlank()) {
            call.resolve()
            return
        }
        val shouldSpeakNow: Boolean
        synchronized(speechLock) {
            if (!ttsReady) {
                pendingSpeech.addLast(Triple(text, tone, interrupt))
                shouldSpeakNow = false
            } else {
                shouldSpeakNow = true
            }
        }
        if (shouldSpeakNow) {
            doSpeak(text, tone, interrupt)
        }
        call.resolve()
    }

    private fun doSpeak(text: String, tone: String?, interrupt: Boolean) {
        requestDuckFocus()
        if (!tone.isNullOrBlank()) {
            try {
                val tg = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 75)
                val toneId = when (tone) {
                    "go" -> ToneGenerator.TONE_PROP_ACK
                    "goal" -> ToneGenerator.TONE_PROP_BEEP2
                    "split" -> ToneGenerator.TONE_PROP_BEEP
                    else -> ToneGenerator.TONE_PROP_BEEP
                }
                tg.startTone(toneId, if (tone == "goal") 260 else 120)
                Handler(Looper.getMainLooper()).postDelayed({
                    try { tg.release() } catch (_: Exception) {}
                }, 400L)
            } catch (_: Exception) {
            }
        }

        try {
            val queueMode = if (interrupt) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            tts?.speak(text, queueMode, null, UUID.randomUUID().toString())
        } catch (_: Exception) {
            abandonDuckFocus()
        }
    }

    private fun requestDuckFocus() {
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .build()
                activeFocusReq = req
                am.requestAudioFocus(req)
            }
        } catch (_: Exception) {
        }
    }

    private fun abandonDuckFocus() {
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                activeFocusReq?.let { am.abandonAudioFocusRequest(it) }
            }
            activeFocusReq = null
        } catch (_: Exception) {
        }
    }

    override fun handleOnDestroy() {
        RunForegroundService.onFixListener = null
        RunForegroundService.onErrorListener = null
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
        }
        abandonDuckFocus()
        super.handleOnDestroy()
    }
}
