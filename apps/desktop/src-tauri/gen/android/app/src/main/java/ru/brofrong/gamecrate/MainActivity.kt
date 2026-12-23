package ru.brofrong.gamecrate

import android.content.Intent
import android.content.pm.ActivityInfo
import android.os.Build
import android.os.Bundle
import android.view.InputDevice
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
    private var webView: WebView? = null
    private var inGame = false
    val serverWait = ServerWait(this)

    /** Ссылка `gamecrate://`, которой запустили приложение. */
    var launchLink: String? = null
        private set

    /**
     * В игре «назад» — слишком лёгкий жест у края экрана, чтобы из неё выводить: о нём узнаёт
     * страница, а сама навигация не идёт.
     */
    private val gameBack = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            webView?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('gamecrate:back'))",
                null,
            )
        }
    }

    /**
     * «Назад» с первой страницы закрыло бы окно, а с ним пропало бы место в очереди. Добавлен
     * раньше обработчика Tauri (назад по истории), поэтому срабатывает последним.
     */
    private val minimize = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            moveTaskToBack(true)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        onBackPressedDispatcher.addCallback(this, minimize)
        val dark = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(dark, dark)
        takeLaunchLink(savedInstanceState)
        super.onCreate(savedInstanceState)
        val content = findViewById<View>(android.R.id.content)
        content.setBackgroundColor(BACKGROUND)
        // Окно с Android 15 всегда рисуется под системными полосами, а сайт об отступах не знает.
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val edges = if (inGame) Insets.NONE else insets.getInsets(SAFE_AREA)
            view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
            WindowInsetsCompat.CONSUMED
        }
    }

    /**
     * Плагин deep-link отдаёт ссылку запуска событием, когда окно уже грузит первую страницу, и
     * та её перебивает. Поэтому забираем ссылку раньше него, а Rust открывает её первой.
     * «Недавние» запускают приложение тем же intent — старая ссылка второй раз не нужна.
     */
    private fun takeLaunchLink(savedInstanceState: Bundle?) {
        if (intent.action != Intent.ACTION_VIEW) return
        val fromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (savedInstanceState == null && !fromHistory) launchLink = intent.dataString
        intent = Intent(this, MainActivity::class.java)
    }

    /**
     * Выгруженное приложение Android запускает прежним intent, а ссылку отдаёт сюда — иногда
     * раньше, чем её начал слушать плагин.
     */
    override fun onNewIntent(intent: Intent) {
        if (intent.action == Intent.ACTION_VIEW) launchLink = intent.dataString
        super.onNewIntent(intent)
    }

    override fun onWebViewCreate(webView: WebView) {
        this.webView = webView
        serverWait.webView = webView
    }

    override fun onStart() {
        super.onStart()
        serverWait.onStart()
    }

    override fun onStop() {
        super.onStop()
        serverWait.onStop()
    }

    override fun onDestroy() {
        serverWait.onDestroy()
        super.onDestroy()
    }

    fun setGameScreen(on: Boolean) {
        if (inGame == on) return
        inGame = on
        requestedOrientation =
            if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        bars.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (on) {
            bars.hide(WindowInsetsCompat.Type.systemBars())
            // Последний добавленный обработчик главнее «назад по истории» из Tauri.
            onBackPressedDispatcher.addCallback(this, gameBack)
        } else {
            bars.show(WindowInsetsCompat.Type.systemBars())
            gameBack.remove()
        }
        ViewCompat.requestApplyInsets(findViewById(android.R.id.content))
    }

    fun setKeepAwake(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /**
     * Кнопку B, которую не обработала страница, Android превращает в «назад». С геймпада «назад»
     * не нужен нигде.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val fromPad = event.isFromSource(InputDevice.SOURCE_GAMEPAD) ||
            event.isFromSource(InputDevice.SOURCE_JOYSTICK)
        if (event.keyCode == KeyEvent.KEYCODE_BACK && fromPad) return true
        return super.dispatchKeyEvent(event)
    }

    private companion object {
        val BACKGROUND = android.graphics.Color.rgb(5, 6, 15)
        val SAFE_AREA = WindowInsetsCompat.Type.systemBars() or
            WindowInsetsCompat.Type.displayCutout() or
            WindowInsetsCompat.Type.ime()
    }
}
