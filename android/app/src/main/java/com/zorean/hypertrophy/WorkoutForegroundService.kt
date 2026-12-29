package com.zorean.hypertrophy

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat

class WorkoutForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "zorean_workout_live"
        const val NOTIFICATION_ID = 4102
        const val ACTION_START = "com.zorean.hypertrophy.WORKOUT_START"
        const val ACTION_UPDATE = "com.zorean.hypertrophy.WORKOUT_UPDATE"
        const val ACTION_STOP = "com.zorean.hypertrophy.WORKOUT_STOP"
        const val EXTRA_FOCUS = "focus"
        const val EXTRA_STARTED_AT = "startedAtMs"
        const val EXTRA_REST_END = "restEndTimeMs"
    }

    private var focus: String = "Workout"
    private var startedAtMs: Long = System.currentTimeMillis()
    private var restEndTimeMs: Long = 0L
    private val handler = Handler(Looper.getMainLooper())
    private var restCompleteRunnable: Runnable? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                cancelInServiceRestTimer()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                intent.getStringExtra(EXTRA_FOCUS)?.let { if (it.isNotBlank()) focus = it }
                if (intent.hasExtra(EXTRA_STARTED_AT)) {
                    startedAtMs = intent.getLongExtra(EXTRA_STARTED_AT, startedAtMs)
                }
                if (intent.hasExtra(EXTRA_REST_END)) {
                    restEndTimeMs = intent.getLongExtra(EXTRA_REST_END, 0L)
                }
                scheduleInServiceRestTimer()
                try {
                    val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
                    nm.notify(NOTIFICATION_ID, buildNotification())
                } catch (_: Exception) {
                }
                return START_STICKY
            }
            else -> {
                intent?.getStringExtra(EXTRA_FOCUS)?.let { if (it.isNotBlank()) focus = it }
                startedAtMs = intent?.getLongExtra(EXTRA_STARTED_AT, System.currentTimeMillis())
                    ?: System.currentTimeMillis()
                restEndTimeMs = intent?.getLongExtra(EXTRA_REST_END, 0L) ?: 0L
                scheduleInServiceRestTimer()
                val notification = buildNotification()
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                        startForeground(
                            NOTIFICATION_ID,
                            notification,
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
                        )
                    } else {
                        startForeground(NOTIFICATION_ID, notification)
                    }
                } catch (_: Exception) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                return START_STICKY
            }
        }
    }

    override fun onDestroy() {
        cancelInServiceRestTimer()
        super.onDestroy()
    }

    private fun cancelInServiceRestTimer() {
        restCompleteRunnable?.let { handler.removeCallbacks(it) }
        restCompleteRunnable = null
    }

    private fun scheduleInServiceRestTimer() {
        cancelInServiceRestTimer()
        val targetEnd = restEndTimeMs
        val delayMs = targetEnd - System.currentTimeMillis()
        if (delayMs > 0L) {
            val runnable = Runnable {
                restCompleteRunnable = null
                restEndTimeMs = 0L
                try {
                    val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
                    nm.notify(NOTIFICATION_ID, buildNotification())
                } catch (_: Exception) {
                }
                RestAlarmReceiver.deliverRestComplete(
                    this@WorkoutForegroundService,
                    "Rest Complete",
                    "Time for your next set on $focus!",
                    targetEnd,
                )
            }
            restCompleteRunnable = runnable
            handler.postDelayed(runnable, delayMs)
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "Active Workout & Rest Timer",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "Ongoing workout clock and live rest countdown"
                    setShowBadge(false)
                }
                nm.createNotificationChannel(ch)
            }
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            1,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val now = System.currentTimeMillis()
        val isResting = restEndTimeMs > now

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_zorean)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setUsesChronometer(true)
            .setCategory(NotificationCompat.CATEGORY_WORKOUT)
            .setContentIntent(pi)

        if (isResting) {
            builder
                .setContentTitle("Rest Timer · $focus")
                .setContentText("Resting — tap to return")
                .setWhen(restEndTimeMs)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                builder.setChronometerCountDown(true)
            }
        } else {
            builder
                .setContentTitle("Workout · $focus")
                .setContentText("Session active — tap to return")
                .setWhen(startedAtMs)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                builder.setChronometerCountDown(false)
            }
        }

        return builder.build()
    }
}
