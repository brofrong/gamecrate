package ru.brofrong.gamecrate

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class ToggleArgs {
    var on: Boolean = false
}

@InvokeArg
class StatusArgs {
    var text: String? = null
    var queued: Boolean = false
    var playing: Boolean = false
}

@InvokeArg
class ReadyArgs {
    lateinit var title: String
    lateinit var body: String
}

/** Зовёт только Rust (`src/mobile.rs`): страницам сайта плагин не виден. */
@TauriPlugin
class ScreenPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun gameScreen(invoke: Invoke) = toggle(invoke) { main, on -> main.setGameScreen(on) }

    @Command
    fun keepAwake(invoke: Invoke) = toggle(invoke) { main, on -> main.setKeepAwake(on) }

    @Command
    fun serverStatus(invoke: Invoke) {
        val status = invoke.parseArgs(StatusArgs::class.java)
        onMain(invoke) { it.serverWait.onStatus(status.text, status.queued, status.playing) }
    }

    @Command
    fun serverReady(invoke: Invoke) {
        val ready = invoke.parseArgs(ReadyArgs::class.java)
        onMain(invoke) { it.serverWait.onReady(ready.title, ready.body) }
    }

    /** Без `runOnUiThread`: Rust ждёт ответа в главном потоке. */
    @Command
    fun launchLink(invoke: Invoke) {
        val result = JSObject()
        result.put("url", (activity as MainActivity).launchLink)
        invoke.resolve(result)
    }

    private fun toggle(invoke: Invoke, apply: (MainActivity, Boolean) -> Unit) {
        val on = invoke.parseArgs(ToggleArgs::class.java).on
        onMain(invoke) { apply(it, on) }
    }

    private fun onMain(invoke: Invoke, action: (MainActivity) -> Unit) = activity.runOnUiThread {
        action(activity as MainActivity)
        invoke.resolve()
    }
}
