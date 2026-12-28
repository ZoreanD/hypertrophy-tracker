package com.zorean.hypertrophy

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.util.ArrayDeque

class RunForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "zorean_run_live"
        const val NOTIFICATION_ID = 4101
        const val ACTION_START = "com.zorean.hypertrophy.RUN_START"
        const val ACTION_UPDATE = "com.zorean.hypertrophy.RUN_UPDATE"
        const val ACTION_STOP = "com.zorean.hypertrophy.RUN_STOP"
        const val EXTRA_TITLE = "title"
        const val EXTRA_SUBTITLE = "subtitle"
        private const val MAX_BUFFER = 20_000
        private const val MAX_ACCURACY_METERS = 65f

        private val bufferLock = Any()
        private val bufferedFixes = ArrayDeque<JSObject>()

        @Volatile
        var onFixListener: ((JSObject) -> Unit)? = null

        @Volatile
        var onErrorListener: ((String) -> Unit)? = null

        fun drainFixes(): List<JSObject> {
            synchronized(bufferLock) {
                val out = bufferedFixes.toList()
                bufferedFixes.clear()
                return out
            }
        }

        fun clearFixes() {
            synchronized(bufferLock) {
                bufferedFixes.clear()
            }
        }
    }

    private lateinit var fusedClient: FusedLocationProviderClient
    private var locationCallback: LocationCallback? = null
    private var currentTitle = "Run Active"
    private var currentSubtitle = "Tracking GPS…"

    override fun onCreate() {
        super.onCreate()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
        ensureChannel()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopLocationUpdates()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                intent.getStringExtra(EXTRA_TITLE)?.let { currentTitle = it }
                intent.getStringExtra(EXTRA_SUBTITLE)?.let { currentSubtitle = it }
                try {
                    val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
                    nm.notify(NOTIFICATION_ID, buildNotification(currentTitle, currentSubtitle))
                } catch (_: Exception) {
                }
                return START_STICKY
            }
            else -> {
                intent?.getStringExtra(EXTRA_TITLE)?.let { currentTitle = it }
                intent?.getStringExtra(EXTRA_SUBTITLE)?.let { currentSubtitle = it }
                clearFixes()
                val hasFine = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.ACCESS_FINE_LOCATION,
                ) == PackageManager.PERMISSION_GRANTED
                val hasCoarse = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.ACCESS_COARSE_LOCATION,
                ) == PackageManager.PERMISSION_GRANTED
                if (!hasFine && !hasCoarse) {
                    onErrorListener?.invoke("Location permission is required for GPS tracking.")
                    stopSelf()
                    return START_NOT_STICKY
                }
                val notification = buildNotification(currentTitle, currentSubtitle)
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        startForeground(
                            NOTIFICATION_ID,
                            notification,
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION,
                        )
                    } else {
                        startForeground(NOTIFICATION_ID, notification)
                    }
                } catch (e: Exception) {
                    onErrorListener?.invoke(e.message ?: "Unable to start GPS service.")
                    stopSelf()
                    return START_NOT_STICKY
                }
                startLocationUpdates()
                return START_STICKY
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun startLocationUpdates() {
        if (locationCallback != null) return

        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000L)
            .setMinUpdateIntervalMillis(500L)
            .setMinUpdateDistanceMeters(2f)
            .build()

        val cb = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                for (loc in result.locations) {
                    handleLocation(loc)
                }
            }
        }
        locationCallback = cb
        try {
            fusedClient.requestLocationUpdates(req, cb, Looper.getMainLooper())
        } catch (e: SecurityException) {
            onErrorListener?.invoke("Location permission denied.")
        } catch (e: Exception) {
            onErrorListener?.invoke(e.message ?: "GPS error")
        }
    }

    private fun handleLocation(loc: Location) {
        if (loc.hasAccuracy() && loc.accuracy > MAX_ACCURACY_METERS) return
        val obj = JSObject().apply {
            put("lat", loc.latitude)
            put("lon", loc.longitude)
            if (loc.hasAltitude()) put("ele", loc.altitude) else put("ele", null)
            if (loc.hasAccuracy()) put("accuracy", loc.accuracy.toDouble()) else put("accuracy", null)
            if (loc.hasSpeed()) put("speed", loc.speed.toDouble()) else put("speed", null)
            put("timeMs", if (loc.time > 0) loc.time else System.currentTimeMillis())
        }
        synchronized(bufferLock) {
            if (bufferedFixes.size >= MAX_BUFFER) {
                bufferedFixes.removeFirst()
            }
            bufferedFixes.addLast(obj)
        }
        onFixListener?.invoke(obj)
    }

    private fun stopLocationUpdates() {
        locationCallback?.let {
            try {
                fusedClient.removeLocationUpdates(it)
            } catch (_: Exception) {
            }
        }
        locationCallback = null
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "Live Run Tracking",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "Ongoing GPS run status and pace"
                    setShowBadge(false)
                }
                nm.createNotificationChannel(ch)
            }
        }
    }

    private fun buildNotification(title: String, subtitle: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_zorean)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_WORKOUT)
            .setContentIntent(pi)
            .build()
    }

    override fun onDestroy() {
        stopLocationUpdates()
        super.onDestroy()
    }
}
