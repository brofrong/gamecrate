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

/** Зовёт только Rust (`src/mobile.rs`): страницам сайта плагин не виден. */
@TauriPlugin
class ScreenPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun gameScreen(invoke: Invoke) = toggle(invoke) { main, on -> main.setGameScreen(on) }

    @Command
    fun keepAwake(invoke: Invoke) = toggle(invoke) { main, on -> main.setKeepAwake(on) }

    /** Без `runOnUiThread`: Rust ждёт ответа в главном потоке. */
    @Command
    fun launchLink(invoke: Invoke) {
        val result = JSObject()
        result.put("url", (activity as MainActivity).launchLink)
        invoke.resolve(result)
    }

    private fun toggle(invoke: Invoke, apply: (MainActivity, Boolean) -> Unit) {
        val on = invoke.parseArgs(ToggleArgs::class.java).on
        activity.runOnUiThread {
            apply(activity as MainActivity, on)
            invoke.resolve()
        }
    }
}
